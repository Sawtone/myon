import { existsSync, statSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { Hono, type Context, type MiddlewareHandler } from "hono";
import { bodyLimit } from "hono/body-limit";
import { z } from "zod";
import type { Artifact, MyonManifest, MyonSnapshotState, Project, ServiceConfig, TelemetryPollingMode } from "@myon/shared";
import { ManifestStore } from "../store/manifest.js";
import {
  bumpVersionString,
  checkUploadCount,
  checkUploadLimits,
  importExternalPath,
  importUploadedBuffers,
  importUploadedFiles,
  inspectExternalPath,
  MAX_UPLOAD_TOTAL_BYTES,
  removeVaultSnapshotDir,
  sanitizeSegment,
  type UploadedBufferPayload,
  ImportInputError,
  UploadLimitError,
} from "../vault/importer.js";
import { PortMonitor } from "../os/ports.js";
import { freezeRoute } from "../vault/freezer.js";
import { normalizeDefaultHash, overrideKey } from "../vault/protocol.js";
import { VaultWatcher } from "../vault/watcher.js";
import { stopProcessGracefully } from "../os/process.js";
import { launchServiceInTerminal } from "../os/terminal.js";
import { openExternalUrl, pickNativePath, revealInFinder } from "../os/picker.js";
import { isSafeHttpUrl } from "../security.js";

function expandHome(raw: string): string {
  if (raw === "~") return os.homedir();
  return /^~[/\\]/.test(raw) ? path.join(os.homedir(), raw.slice(2)) : raw;
}

const PROJECT_PALETTE = [
  { color: "#2a54c9", tintLight: "#f2f5fc", tintDark: "#191e2b", glow: "rgba(42, 84, 201, 0.10)" },
  { color: "#168052", tintLight: "#f1f8f4", tintDark: "#17231e", glow: "rgba(22, 128, 82, 0.10)" },
  { color: "#6b48c4", tintLight: "#f5f3fc", tintDark: "#1f1b2b", glow: "rgba(107, 72, 196, 0.10)" },
  { color: "#b66316", tintLight: "#fbf6f0", tintDark: "#241e17", glow: "rgba(182, 99, 22, 0.10)" },
  { color: "#1c717a", tintLight: "#f1f7f8", tintDark: "#172225", glow: "rgba(28, 113, 122, 0.10)" },
  { color: "#43516b", tintLight: "#f3f5f8", tintDark: "#1b1f27", glow: "rgba(67, 81, 107, 0.10)" },
  { color: "#b83b5e", tintLight: "#fcf2f5", tintDark: "#27191f", glow: "rgba(184, 59, 94, 0.10)" },
];

const PROJECT_ICONS = [
  "layers", "sparkles", "compass", "cube", "layout", "terminal",
  "book", "bolt", "globe", "chart", "palette", "flask",
];

export interface ApiRouterOptions {
  previewOrigin?: string;
  onTelemetryModeChange?: (mode: TelemetryPollingMode) => void;
  getSseClientCount?: () => number;
}

export function createApiRouter(
  store: ManifestStore,
  monitor: PortMonitor,
  watcher: VaultWatcher,
  serverPort: number,
  opts?: ApiRouterOptions
): Hono {
  const api = new Hono();

  function ensureProject(draft: MyonManifest, id: string): Project {
    const saved = draft.projects.find((p) => p.id === id);
    if (saved) return saved;
    const discovered = watcher.getLatest().projects.find((p) => p.id === id);
    if (!discovered) throw new ImportInputError("项目不存在");
    const project = { ...discovered, folders: [] };
    draft.projects.push(project);
    return project;
  }

  function registerArtifact(artifact: Artifact) {
    store.update((draft) => {
      const project = ensureProject(draft, artifact.projectId);
      if (!project.folders.includes(artifact.folder)) project.folders.push(artifact.folder);
      draft.artifacts.unshift(artifact);
    });
  }

  function markRecipeEdited(draft: MyonManifest, id: string) {
    if (!id.startsWith("recipe-")) return;
    const edited = draft.overriddenRecipes ??= [];
    if (!edited.includes(id)) edited.push(id);
  }

  // ---- Health & Full State ----
  api.get("/health", (c) => c.json({ ok: true, port: serverPort, vaultDir: store.vaultDir }));

  api.get("/state", async (c) => {
    const latestVault = watcher.getLatest();
    const needsInitialScan = !latestVault.timestamp || latestVault.watchRoots === undefined;
    const [telemetry, vaultSnap] = await Promise.all([
      monitor.refreshNow(false),
      needsInitialScan ? watcher.refreshAsync(false) : Promise.resolve(latestVault),
    ]);
    const m = store.getManifest();
    const state: MyonSnapshotState = {
      prefs: m.prefs,
      watchRoots: m.watchRoots,
      ignoreRules: m.ignoreRules,
      seriesColors: m.seriesColors ?? {},
      customColors: m.customColors ?? [],
      projects: vaultSnap.projects,
      artifacts: vaultSnap.artifacts,
      services: telemetry.services,
      unmanagedPorts: telemetry.unmanagedPorts,
      serverPort,
      previewOrigin: opts?.previewOrigin ?? "",
      platform: process.platform,
    };
    return c.json(state);
  });

  api.post("/telemetry/mode", async (c) => {
    const { mode } = z
      .object({ mode: z.enum(["idle", "normal", "active"]) })
      .parse(await c.req.json());
    if (opts?.onTelemetryModeChange) {
      opts.onTelemetryModeChange(mode);
    } else {
      monitor.setPollingMode(mode);
    }
    return c.json({
      ok: true,
      mode,
      pollingMode: monitor.getPollingMode(),
      clients: opts?.getSseClientCount?.() ?? 0,
    });
  });

  // ---- Watch Roots (Auto-Follow Live Directories) ----
  api.post("/registry/register", async (c) => {
    const { projectRoot } = z.object({ projectRoot: z.string().trim().min(1) }).parse(await c.req.json());
    const dir = path.resolve(expandHome(projectRoot));
    if (!existsSync(dir) || !statSync(dir).isDirectory()) return c.json({ error: "项目目录不存在" }, 400);
    store.setRegistered(dir, true);
    await watcher.restartWatchers();
    await monitor.refreshNow(true);
    return c.json({ ok: true, projectRoot: dir });
  });

  api.post("/watch-roots", async (c) => {
    const body = z
      .object({
        path: z.string().min(1),
        label: z.string().optional(),
        maxDepth: z.number().int().min(1).max(10).optional().default(6),
      })
      .parse(await c.req.json());

    const resolved = path.resolve(expandHome(body.path));
    if (!existsSync(resolved) || !statSync(resolved).isDirectory()) return c.json({ error: `目录不存在：${resolved}` }, 400);

    const existing = store.getManifest().watchRoots.find((r) => r.path === resolved);
    if (existing) {
      store.update((d) => {
        const t = d.watchRoots.find((r) => r.id === existing.id);
        if (t) t.enabled = true;
      });
      await watcher.restartWatchers();
      return c.json({ watchRoot: { ...existing, enabled: true } });
    }

    const root = {
      id: `root-${Date.now().toString(36)}`,
      path: resolved,
      label: body.label?.trim() || path.basename(resolved),
      maxDepth: body.maxDepth,
      enabled: true,
    };
    store.update((d) => {
      d.watchRoots.push(root);
    });
    await watcher.restartWatchers();
    return c.json({ watchRoot: root }, 201);
  });

  api.patch("/watch-roots/:id", async (c) => {
    const id = c.req.param("id");
    const body = z
      .object({ enabled: z.boolean().optional(), maxDepth: z.number().int().min(1).max(10).optional() })
      .parse(await c.req.json());
    let found = false;
    store.update((d) => {
      const r = d.watchRoots.find((x) => x.id === id);
      if (r) {
        found = true;
        if (body.enabled !== undefined) r.enabled = body.enabled;
        if (body.maxDepth !== undefined) r.maxDepth = body.maxDepth;
      }
    });
    if (!found) return c.json({ error: "监听目录不存在" }, 404);
    await watcher.restartWatchers();
    return c.json({ ok: true });
  });

  api.delete("/watch-roots/:id", async (c) => {
    const id = c.req.param("id");
    const root = store.getManifest().watchRoots.find((r) => r.id === id);
    if (root?.registered) {
      try {
        store.setRegistered(root.path, false);
      } catch {
        return c.json({ error: "无法更新项目注册表，请检查 ~/.myon/registry.json 后重试" }, 409);
      }
    }
    store.update((d) => {
      d.watchRoots = d.watchRoots.filter((x) => x.id !== id);
    });
    await watcher.restartWatchers();
    return c.json({ ok: true });
  });

  api.post("/watch-roots/rescan", async (c) => {
    const snap = await watcher.refreshAsync(true);
    return c.json(snap);
  });

  // ---- Negative Curation: Ignore Rules ----
  api.post("/ignores", async (c) => {
    const body = z
      .object({ kind: z.enum(["file", "dir"]), path: z.string().min(1) })
      .parse(await c.req.json());
    const rule = store.addIgnoreRule(body.kind, body.path);
    await watcher.refreshAsync(true);
    return c.json({ rule }, 201);
  });

  api.delete("/ignores/:id", async (c) => {
    const id = c.req.param("id");
    const ok = store.removeIgnoreRule(id);
    if (!ok) return c.json({ error: "规则不存在" }, 404);
    await watcher.refreshAsync(true);
    return c.json({ ok: true });
  });

  // ---- Preferences ----
  const prefsSchema = z.object({
    theme: z.enum(["light", "dark"]).optional(),
    terminal: z.enum([
      "iTerm2", "Ghostty", "Warp", "Terminal", "System", "Kitty", "Alacritty", "WezTerm",
      "GNOME Terminal", "Konsole", "Windows Terminal", "PowerShell", "CMD",
    ]).optional(),
    launchMode: z.enum(["assist", "auto"]).optional(),
    locale: z.enum(["auto", "zh-CN", "en"]).optional(),
  });

  api.patch("/prefs", async (c) => {
    const body = prefsSchema.parse(await c.req.json());
    const prefs = store.updatePrefs(body);
    return c.json({ prefs });
  });

  // ---- Series-level Lightweight Color Groups & Custom Color Slots ----
  api.patch("/series/color", async (c) => {
    const body = z
      .object({
        seriesKey: z.string().trim().min(1),
        color: z.string().trim().min(1).max(64).nullable(),
      })
      .parse(await c.req.json());
    const seriesColors = store.setSeriesColor(body.seriesKey, body.color);
    await watcher.refreshAsync(true);
    return c.json({ seriesColors });
  });

  api.post("/series/colors", async (c) => {
    const { hex } = z
      .object({ hex: z.string().trim().regex(/^#[0-9a-fA-F]{6}$/) })
      .parse(await c.req.json());
    const result = store.addCustomColor(hex);
    await watcher.refreshAsync(true);
    return c.json(result, 201);
  });

  api.delete("/series/colors/:id", async (c) => {
    const id = c.req.param("id");
    const result = store.deleteCustomColor(id);
    await watcher.refreshAsync(true);
    return c.json(result);
  });

  // ---- Projects & Folders ----
  const createProjectSchema = z.object({
    name: z.string().min(1).max(60),
    repo: z.string().optional().default(""),
    description: z.string().optional().default(""),
  });

  api.post("/projects", async (c) => {
    const body = createProjectSchema.parse(await c.req.json());
    const cleanName = body.name.trim();
    const lowerName = cleanName.toLowerCase();
    const idBase = sanitizeSegment(lowerName.replace(/\s+/g, "-"), "project");
    const m = store.getManifest();
    const existingServiceOnly = m.projects.find(
      (p) => p.serviceOnly && (p.name.trim().toLowerCase() === lowerName || p.id === idBase)
    );
    if (existingServiceOnly) {
      let promoted = existingServiceOnly;
      store.update((d) => {
        const target = d.projects.find((p) => p.id === existingServiceOnly.id);
        if (!target) return;
        target.name = cleanName;
        if (body.repo.trim()) target.repo = body.repo.trim();
        if (body.description.trim()) target.description = body.description.trim();
        target.serviceOnly = false;
        const manual = new Set(target.manualFields ?? []);
        manual.add("name");
        if (body.description.trim()) manual.add("description");
        target.manualFields = [...manual];
        promoted = target;
      });
      await watcher.refreshAsync(true);
      return c.json({ project: promoted }, 201);
    }

    const id = [...m.projects, ...watcher.getLatest().projects].some((p) => p.id === idBase) ? `${idBase}-${Date.now().toString(36)}` : idBase;
    const pal = PROJECT_PALETTE[m.projects.length % PROJECT_PALETTE.length];
    const icon = PROJECT_ICONS[m.projects.length % PROJECT_ICONS.length];
    const proj: Project = {
      id,
      name: cleanName,
      icon,
      ...pal,
      repo: body.repo.trim(),
      description: body.description.trim(),
      manualFields: body.description.trim() ? ["name", "description"] : ["name"],
      folders: [],
      createdAt: new Date().toISOString(),
    };
    store.update((d) => {
      d.projects.push(proj);
    });
    await watcher.refreshAsync(true);
    return c.json({ project: proj }, 201);
  });

  api.patch("/projects/:id", async (c) => {
    const id = c.req.param("id");
    const patch = z.object({
      name: z.string().trim().min(1).max(60).optional(),
      description: z.string().trim().optional(),
      repo: z.string().trim().optional(),
      icon: z.string().trim().min(1).max(32).optional(),
      color: z.string().trim().regex(/^#[0-9a-fA-F]{6}$/).optional(),
      tintLight: z.string().trim().min(1).max(40).optional(),
      tintDark: z.string().trim().min(1).max(40).optional(),
      glow: z.string().trim().min(1).max(64).optional(),
    }).parse(await c.req.json());
    if (!watcher.getLatest().projects.some((p) => p.id === id) && !store.getManifest().projects.some((p) => p.id === id)) return c.json({ error: "项目不存在" }, 404);
    const saved = store.update((draft) => {
      const project = ensureProject(draft, id);
      if (patch.repo !== undefined && project.autoDiscovered) project.sourceRoot ??= project.repo;
      const manual = new Set<"name" | "description" | "icon" | "color">(
        project.manualFields ?? (project.autoDiscovered ? [] : ["name", "description"])
      );
      for (const key of ["name", "description", "icon", "color"] as const) {
        if (patch[key] !== undefined) manual.add(key);
      }
      Object.assign(project, patch, { manualFields: [...manual] });
    });
    await watcher.refreshAsync(true);
    await monitor.refreshNow(true);
    return c.json({ project: saved.projects.find((p) => p.id === id) });
  });

  api.post("/projects/:id/folders", async (c) => {
    const projId = c.req.param("id");
    const { name } = z.object({ name: z.string().min(1).max(60) }).parse(await c.req.json());
    const folder = sanitizeSegment(name, "snapshots");
    store.update((draft) => {
      const project = ensureProject(draft, projId);
      if (!project.folders.includes(folder)) project.folders.push(folder);
    });
    return c.json({ ok: true, folder }, 201);
  });

  // ---- Artifacts: Inspect, Import from Local Path, Upload, Update, Sync, Delete ----
  api.post("/artifacts/inspect", async (c) => {
    const { sourcePath } = z.object({ sourcePath: z.string().min(1) }).parse(await c.req.json());
    const result = inspectExternalPath(sourcePath, store.getManifest().projects);
    return c.json(result);
  });

  const importPathSchema = z.object({
    sourcePath: z.string().min(1),
    projectId: z.string().min(1),
    folder: z.string().min(1),
    title: z.string().optional().default(""),
    version: z.string().optional().default(""),
    stage: z.enum(["explore", "iterating", "final", "archived"]).optional().default("iterating"),
    defaultHash: z.string().optional().default(""),
    tags: z.array(z.string()).optional().default([]),
    description: z.string().optional().default(""),
  });

  api.post("/artifacts/import-path", async (c) => {
    const req = importPathSchema.parse(await c.req.json());
    const projects = [...store.getManifest().projects, ...watcher.getLatest().projects];
    if (!projects.some((p) => p.id === req.projectId)) return c.json({ error: "项目不存在" }, 404);
    const artifact = importExternalPath(store.vaultDir, req, projects);
    registerArtifact(artifact);
    await watcher.refreshAsync(true);
    return c.json({ artifact }, 201);
  });

  api.post("/routes/:id/freeze", async (c) => {
    const route = (await watcher.refreshAsync(true)).artifacts.find((a) => a.kind === "route" && a.id === c.req.param("id"));
    if (!route) return c.json({ error: "临时路由已移除" }, 404);
    const telemetry = await monitor.refreshNow();
    const managed = telemetry.services.filter((s) => s.port === route.routePort);
    const listener = telemetry.unmanagedPorts.find((p) => p.port === route.routePort);
    if (managed.some((s) => s.projectId === route.projectId && s.status === "conflict") ||
        (listener?.matchedProjectId && listener.matchedProjectId !== route.projectId)) {
      return c.json({ error: "端口已由其他项目占用" }, 409);
    }
    if (!listener && !managed.some((s) => s.projectId === route.projectId && s.status === "online")) {
      return c.json({ error: "临时路由所在服务未启动，请先启动后再冻结" }, 409);
    }
    const artifact = await freezeRoute(store.vaultDir, route);
    const superseded: Artifact[] = [];
    store.update((draft) => {
      const project = ensureProject(draft, artifact.projectId);
      if (!project.folders.includes(artifact.folder)) project.folders.push(artifact.folder);
      draft.artifacts = draft.artifacts.filter((item) => {
        if (item.kind !== "snapshot" || item.projectId !== artifact.projectId) return true;
        const sameRoute = Boolean(artifact.frozenFromRoute && item.frozenFromRoute === artifact.frozenFromRoute);
        const sameVersion = item.seriesKey === artifact.seriesKey && item.version === artifact.version;
        if (sameRoute || sameVersion) {
          superseded.push(item);
          return false;
        }
        return true;
      });
      draft.artifacts.unshift(artifact);
    });
    for (const old of superseded) {
      if (old.vaultRelDir && old.vaultRelDir !== artifact.vaultRelDir) {
        removeVaultSnapshotDir(store.vaultDir, old.vaultRelDir);
      }
    }
    await watcher.refreshAsync(true);
    return c.json({ artifact }, 201);
  });

  api.post("/artifacts/:id/freeze", async (c) => {
    const id = c.req.param("id");
    const snap = watcher.getLatest();
    const live = snap.artifacts.find((a) => a.id === id);
    if (!live) return c.json({ error: "未找到该实时链接项" }, 404);
    if (live.kind && live.kind !== "html") return c.json({ error: "仅可固化静态 HTML" }, 400);
    const sourceToFreeze = live.bundleType === "bundle" ? live.sourceDir : live.sourcePath;
    const artifact = importExternalPath(
      store.vaultDir,
      {
        sourcePath: sourceToFreeze,
        projectId: live.projectId,
        folder: live.folder,
        title: live.title,
        version: live.version,
        stage: live.stage === "iterating" ? "final" : live.stage,
        defaultHash: live.defaultHash,
        tags: live.tags,
        description: live.description
          .replace(/^实时链接 · /, "已固化快照 · ")
          .replace(/，改动自动生效$/, "（不可变存档）"),
      },
      snap.projects
    );
    artifact.track = live.track;
    artifact.seriesKey = live.seriesKey;
    store.update((d) => {
      const existsProj = d.projects.find((p) => p.id === live.projectId);
      if (!existsProj) {
        const discovered = snap.projects.find((p) => p.id === live.projectId);
        if (discovered) d.projects.push({ ...discovered, autoDiscovered: false });
      }
      const p = d.projects.find((x) => x.id === live.projectId);
      if (p && !p.folders.includes(artifact.folder)) p.folders.push(artifact.folder);
      d.artifacts.unshift(artifact);
    });
    await watcher.refreshAsync(true);
    return c.json({ artifact }, 201);
  });

  const uploadMetadata = importPathSchema.omit({ sourcePath: true }).extend({
    version: z.string().default("v1.0"),
  });
  const uploadSchema = uploadMetadata.extend({
    files: z.array(z.object({ relPath: z.string().min(1), contentBase64: z.string() })).min(1),
  });

  const isMultipartUpload = (c: Context) =>
    c.req.header("Content-Type")?.split(";")[0].trim().toLowerCase() === "multipart/form-data";

  const limitUploadBody: MiddlewareHandler = async (c, next) => {
    // The legacy JSON transport needs room for Base64 in addition to the envelope.
    const payloadBytes = isMultipartUpload(c) ? MAX_UPLOAD_TOTAL_BYTES : Math.ceil(MAX_UPLOAD_TOTAL_BYTES / 3) * 4;
    const maxSize = payloadBytes + 2 * 1024 * 1024;
    const onError = () => c.json({ error: "上传请求体过大" }, 413);
    if (Number(c.req.header("Content-Length")) > maxSize) return onError();
    // Also bound chunked requests without a declared length before parsing.
    return bodyLimit({ maxSize, onError })(c, next);
  };

  async function readUpload(c: Context) {
    if (!isMultipartUpload(c)) {
      const body = await c.req.json();
      if (Array.isArray(body?.files)) checkUploadCount(body.files.length);
      return { ...uploadSchema.parse(body), multipart: false as const };
    }

    const form = await c.req.parseBody({ all: true });
    const parts = Array.isArray(form.files) ? form.files : [form.files];
    checkUploadCount(parts.length);
    const files = z.array(z.instanceof(File)).parse(parts);
    checkUploadLimits(files, (file) => file.size);
    const relPaths = form.relPaths === undefined ? undefined :
      z.array(z.string().min(1)).length(files.length).parse([form.relPaths].flat());
    let tags: unknown = form.tags;
    if (typeof tags === "string") {
      const raw = tags;
      try {
        tags = raw.trimStart().startsWith("[") ? JSON.parse(raw) : raw.split(/[,，]/);
      } catch {
        tags = raw.split(/[,，]/);
      }
    }
    const metadata = uploadMetadata.parse({ ...form, tags });
    const buffers: UploadedBufferPayload[] = [];
    for (const [i, file] of files.entries()) {
      buffers.push({ relPath: relPaths?.[i] ?? file.name, data: Buffer.from(await file.arrayBuffer()) });
    }
    return { ...metadata, files: buffers, multipart: true as const };
  }

  api.post("/artifacts/upload", limitUploadBody, async (c) => {
    try {
      const req = await readUpload(c);
      if (!store.getManifest().projects.some((p) => p.id === req.projectId) &&
          !watcher.getLatest().projects.some((p) => p.id === req.projectId)) {
        return c.json({ error: "项目不存在" }, 400);
      }
      const artifact = req.multipart
        ? importUploadedBuffers(store.vaultDir, { ...req, register: registerArtifact })
        : importUploadedFiles(store.vaultDir, { ...req, register: registerArtifact });
      await watcher.refreshAsync(true);
      return c.json({ artifact }, 201);
    } catch (error) {
      if (error instanceof UploadLimitError) return c.json({ error: error.message }, error.status);
      throw error;
    }
  });

  const patchArtifactSchema = z.object({
    track: z.string().trim().min(1).optional(),
    title: z.string().min(1).optional(),
    version: z.string().min(1).optional(),
    stage: z.enum(["explore", "iterating", "final", "archived"]).optional(),
    defaultHash: z.string().transform(normalizeDefaultHash).optional(),
    description: z.string().optional(),
    tags: z.array(z.string()).optional(),
    starred: z.boolean().optional(),
  });

  api.patch("/artifacts/:id", async (c) => {
    const id = c.req.param("id");
    const body = patchArtifactSchema.parse(await c.req.json());

    const frozen = store.getManifest().artifacts.find((a) => a.id === id);
    if (frozen) {
      const saved = store.update((d) => {
        const art = d.artifacts.find((x) => x.id === id)!;
        if (body.track !== undefined) {
          art.track = body.track;
          art.seriesKey = art.projectId + "::" + body.track;
        }
        if (body.title !== undefined) art.title = body.title.trim();
        if (body.version !== undefined) art.version = body.version.trim();
        if (body.stage !== undefined) art.stage = body.stage;
        if (body.description !== undefined) art.description = body.description.trim();
        if (body.tags !== undefined) art.tags = body.tags.map((t) => t.trim()).filter(Boolean);
        if (body.starred !== undefined) art.starred = body.starred;
        if (body.defaultHash !== undefined) {
          art.defaultHash = body.defaultHash;
          const baseUrl = art.localUrl.split("#")[0].split("?")[0];
          art.localUrl = `${baseUrl}${art.defaultHash}`;
        }
        if (JSON.stringify(art) !== JSON.stringify(frozen)) art.updatedAt = new Date().toISOString();
      });
      await watcher.refreshAsync(true);
      return c.json({ artifact: saved.artifacts.find((a) => a.id === id) });
    }

    // Otherwise persist override for a live-linked artifact (never modifying the source HTML file!)
    const live = watcher.getLatest().artifacts.find((a) => a.id === id);
    if (!live) return c.json({ error: "快照不存在" }, 404);
    if (!Object.keys(body).length) return c.json({ artifact: live });
    store.setArtifactOverride(overrideKey(live), {
      ...(body.track !== undefined ? { track: body.track } : {}),
      ...(body.title !== undefined ? { title: body.title.trim() } : {}),
      ...(body.version !== undefined ? { version: body.version.trim() } : {}),
      ...(body.stage !== undefined ? { stage: body.stage } : {}),
      ...(body.defaultHash !== undefined ? { defaultHash: body.defaultHash } : {}),
      ...(body.description !== undefined ? { description: body.description.trim() } : {}),
      ...(body.tags !== undefined ? { tags: body.tags.map((t) => t.trim()).filter(Boolean) } : {}),
      ...(body.starred !== undefined ? { starred: body.starred } : {}),
    });
    const nextSnap = await watcher.refreshAsync(true);
    const refreshed = nextSnap.artifacts.find((a) => a.id === id) || live;
    return c.json({ artifact: refreshed });
  });

  api.post("/artifacts/:id/sync", async (c) => {
    const id = c.req.param("id");
    const manifest = store.getManifest();
    const existing = manifest.artifacts.find((x) => x.id === id);
    if (!existing) return c.json({ error: "快照不存在" }, 404);
    if (existing.kind === "snapshot") return c.json({ error: "请从在线临时路由重新冻结" }, 400);
    if (!existsSync(existing.sourcePath)) {
      return c.json({ error: `原始路径不存在或不可访问：${existing.sourcePath}` }, 400);
    }

    const nextVer = bumpVersionString(existing.version);
    const created = importExternalPath(
      store.vaultDir,
      {
        sourcePath: existing.sourcePath,
        projectId: existing.projectId,
        folder: existing.folder,
        title: existing.title,
        version: nextVer,
        stage: "iterating",
        defaultHash: existing.defaultHash,
        tags: existing.tags,
        description: existing.description,
      },
      manifest.projects
    );
    created.track = existing.track;
    created.seriesKey = existing.seriesKey;
    store.update((d) => {
      d.artifacts.unshift(created);
    });
    await watcher.refreshAsync(true);
    return c.json({ artifact: created }, 201);
  });

  api.delete("/artifacts/:id", async (c) => {
    const id = c.req.param("id");
    const removeFiles = c.req.query("files") !== "false";
    let removed = null as ReturnType<typeof store.getManifest>["artifacts"][number] | null;
    store.update((d) => {
      const idx = d.artifacts.findIndex((x) => x.id === id);
      if (idx >= 0) {
        [removed] = d.artifacts.splice(idx, 1);
      }
    });
    if (!removed) return c.json({ error: "快照不存在" }, 404);
    if (removeFiles && removed.vaultRelDir) {
      removeVaultSnapshotDir(store.vaultDir, removed.vaultRelDir);
    }
    await watcher.refreshAsync(true);
    return c.json({ ok: true, removed });
  });

  // ---- Services: CRUD & Live Lifecycle Control ----
  const createServiceSchema = z.object({
    projectId: z.string().min(1),
    name: z.string().min(1).max(80),
    port: z.number().int().min(1).max(65535),
    host: z.string().optional().default("127.0.0.1"),
    path: z.string().optional().default("/"),
    stack: z.string().optional().default("本地服务"),
    cwd: z.string().min(1),
    steps: z.array(z.object({ title: z.string(), cmd: z.string() })).min(1),
    notes: z.string().optional().default(""),
  });

  api.post("/services", async (c) => {
    const body = createServiceSchema.parse(await c.req.json());
    const svc: ServiceConfig = {
      id: `svc-${Date.now()}-${Math.random().toString(36).slice(2, 5)}`,
      projectId: body.projectId,
      name: body.name.trim(),
      port: body.port,
      host: body.host.trim() || "127.0.0.1",
      path: body.path.trim(),
      extraPaths: body.path.trim() ? [body.path.trim()] : [],
      stack: body.stack.trim() || "本地服务",
      cwd: body.cwd.trim(),
      steps: body.steps,
      notes: body.notes.trim(),
    };
    store.update((d) => {
      ensureProject(d, svc.projectId);
      d.services.unshift(svc);
    });
    const telemetry = await monitor.refreshNow(true);
    return c.json({ service: telemetry.services.find((s) => s.id === svc.id) || svc }, 201);
  });

  api.patch("/services/:id", async (c) => {
    const id = c.req.param("id");
    const body = z
      .object({
        name: z.string().min(1).optional(),
        port: z.number().int().min(1).max(65535).optional(),
        path: z.string().optional(),
        host: z.string().trim().min(1).optional(),
        stack: z.string().optional(),
        cwd: z.string().trim().min(1).optional(),
        notes: z.string().optional(),
        steps: z.array(z.object({ title: z.string(), cmd: z.string().trim().min(1) })).min(1).optional(),
      })
      .parse(await c.req.json());

    let found = false;
    store.update((d) => {
      const s = d.services.find((x) => x.id === id);
      if (!s) return;
      found = true;
      markRecipeEdited(d, id);
      if (body.path !== undefined) s.extraPaths = [body.path];
      Object.assign(s, body);
    });
    if (!found) return c.json({ error: "服务不存在" }, 404);
    const telemetry = await monitor.refreshNow(true);
    return c.json({ service: telemetry.services.find((s) => s.id === id) });
  });

  api.delete("/services/:id", async (c) => {
    const id = c.req.param("id");
    let removed = false;
    store.update((d) => {
      const idx = d.services.findIndex((x) => x.id === id);
      if (idx >= 0) {
        markRecipeEdited(d, id);
        d.services.splice(idx, 1);
        removed = true;
      }
    });
    if (!removed) return c.json({ error: "服务不存在" }, 404);
    await monitor.refreshNow(true);
    return c.json({ ok: true });
  });

  api.post("/services/:id/launch", async (c) => {
    const id = c.req.param("id");
    const m = store.getManifest();
    const svc = m.services.find((x) => x.id === id);
    if (!svc) return c.json({ error: "服务不存在" }, 404);

    const body = await c.req.json().catch(() => ({}));
    const mode = body.mode === "auto" || body.mode === "assist" ? body.mode : m.prefs.launchMode;
    const terminal = body.terminal || m.prefs.terminal;

    const result = await launchServiceInTerminal(svc, terminal, mode);
    if (result.ok) {
      monitor.boostTemporarily(15_000);
    }
    const refreshTimer = setTimeout(() => void monitor.refreshNow(true), 1200);
    refreshTimer.unref?.();
    return c.json(result);
  });

  api.post("/services/:id/stop", async (c) => {
    const id = c.req.param("id");
    const telemetryBefore = await monitor.refreshNow(false);
    const svc = telemetryBefore.services.find((x) => x.id === id);
    if (!svc) return c.json({ error: "服务不存在" }, 404);
    if (svc.status === "conflict") return c.json({ error: "端口已被其他项目占用" }, 409);
    if (!svc.pid) return c.json({ ok: true, message: "服务未在运行", telemetry: telemetryBefore });

    const res = await stopProcessGracefully(svc.pid, svc.port);
    if (res.stopped) {
      monitor.boostTemporarily(15_000);
    }
    const telemetry = await monitor.refreshNow(true);
    return c.json({ ok: res.stopped, forced: res.forced, signal: res.signal, telemetry });
  });

  api.post("/services/:id/restart", async (c) => {
    const id = c.req.param("id");
    const m = store.getManifest();
    const svcConfig = m.services.find((x) => x.id === id);
    if (!svcConfig) return c.json({ error: "服务不存在" }, 404);

    const telemetry = await monitor.refreshNow(false);
    const live = telemetry.services.find((x) => x.id === id);
    if (live?.status === "conflict") return c.json({ error: "端口已被其他项目占用" }, 409);
    if (live?.pid) {
      await stopProcessGracefully(live.pid, svcConfig.port);
    }
    const launched = await launchServiceInTerminal(svcConfig, m.prefs.terminal, "auto");
    if (launched.ok) {
      monitor.boostTemporarily(15_000);
    }
    const refreshTimer = setTimeout(() => void monitor.refreshNow(true), 1200);
    refreshTimer.unref?.();
    return c.json(launched);
  });

  // ---- Unmanaged Port Radar Actions ----
  api.post("/ports/scan", async (c) => {
    const telemetry = await monitor.refreshNow(true);
    return c.json(telemetry);
  });

  const target = z.object({ pid: z.number().int().min(2), port: z.number().int().positive().max(65535) });

  api.post("/ports/kill-batch", async (c) => {
    const { ports } = z.object({ ports: z.array(target).min(1) }).parse(await c.req.json());
    // Reject the entire selection if any listener changed since the confirmation.
    const { unmanagedPorts } = await monitor.refreshNow();
    const matched = ports.map(({ pid, port }) =>
      unmanagedPorts.find((p) => p.pid === pid && p.port === port && p.safeToBatchKill === true)
    );
    if (matched.some((item) => !item)) {
      return c.json({ error: "包含受保护、已纳管或已变化的端口，未执行清理" }, 409);
    }
    const unique = new Map(matched.map((p) => [p!.pid, p!]));
    const entries = [...unique.values()];
    const results = await Promise.allSettled(
      entries.map((item) => stopProcessGracefully(item.pid, item.port))
    );
    const telemetry = await monitor.refreshNow(true);
    const killed = entries
      .map((item, idx) => {
        const r = results[idx];
        if (r.status === "fulfilled" && r.value.stopped) {
          return { pid: item.pid, port: item.port, processName: item.processName, signal: r.value.signal };
        }
        return null;
      })
      .filter((x): x is NonNullable<typeof x> => Boolean(x));
    const stopped = killed.length;
    if (stopped > 0) {
      monitor.boostTemporarily(15_000);
    }
    return c.json({
      ok: stopped === entries.length,
      stopped,
      failed: entries.length - stopped,
      killed,
      telemetry,
    });
  });

  const PROTECTED_CONFLICT_RE = /postgres|redis|mongod|mysqld|ollama|docker|orbstack/i;

  api.post("/ports/kill", async (c) => {
    const { pid, port } = target.partial({ port: true }).parse(await c.req.json());
    const { services, unmanagedPorts } = await monitor.refreshNow();
    const liveUnmanaged = unmanagedPorts.find((p) => p.pid === pid && (!port || p.port === port));
    const liveConflict = !liveUnmanaged
      ? services.find((s) => s.status === "conflict" && s.pid === pid && (!port || s.port === port))
      : undefined;
    const isProtectedConflict =
      !liveConflict ||
      pid <= 1 ||
      pid === process.pid ||
      PROTECTED_CONFLICT_RE.test(liveConflict.processName) ||
      services.some((s) => s.status === "online" && s.pid === pid);
    const live = liveUnmanaged
      ? liveUnmanaged.category === "infra"
        ? null
        : { port: liveUnmanaged.port, processName: liveUnmanaged.processName }
      : !isProtectedConflict && liveConflict
        ? { port: liveConflict.port, processName: liveConflict.conflictOwner || liveConflict.processName }
        : null;
    if (!live) return c.json({ error: "进程已变化或受到保护" }, 409);
    const res = await stopProcessGracefully(pid, live.port);
    if (res.stopped) {
      monitor.boostTemporarily(15_000);
    }
    const telemetry = await monitor.refreshNow(true);
    return c.json({
      ok: res.stopped,
      forced: res.forced,
      signal: res.signal,
      pid,
      port: live.port,
      processName: live.processName,
      telemetry,
    });
  });

  api.post("/ports/adopt", async (c) => {
    const { port, projectId, projectName } = z
      .object({
        port: z.number().int().min(1).max(65535),
        projectId: z.string().trim().min(1).optional(),
        projectName: z.string().trim().min(1).max(60).optional(),
      })
      .refine((v) => Boolean(v.projectId || v.projectName), { message: "必须指定目标项目" })
      .parse(await c.req.json());

    const telemetry = await monitor.refreshNow(false);
    const unm = telemetry.unmanagedPorts.find((u) => u.port === port);
    if (!unm) return c.json({ error: `未检测到监听端口 :${port}` }, 404);

    let resolvedProjectId = projectId || "";
    let createdProject: Project | undefined;
    if (!resolvedProjectId && projectName) {
      const lower = projectName.toLowerCase();
      const idBase = sanitizeSegment(lower.replace(/\s+/g, "-"), "project");
      const allProjects = [...store.getManifest().projects, ...watcher.getLatest().projects];
      const existing = allProjects.find((p) => p.name.trim().toLowerCase() === lower || p.id === idBase);
      if (existing) {
        resolvedProjectId = existing.id;
      } else {
        const id = allProjects.some((p) => p.id === idBase) ? `${idBase}-${Date.now().toString(36)}` : idBase;
        const idx = store.getManifest().projects.length;
        const pal = PROJECT_PALETTE[idx % PROJECT_PALETTE.length];
        const icon = PROJECT_ICONS[idx % PROJECT_ICONS.length];
        createdProject = {
          id,
          name: projectName,
          icon,
          ...pal,
          repo: unm.cwd && unm.cwd !== "/" ? unm.cwd : "",
          description: "",
          manualFields: ["name"],
          folders: [],
          createdAt: new Date().toISOString(),
          serviceOnly: true,
        };
        resolvedProjectId = id;
      }
    }

    const folderName = unm.cwd && unm.cwd !== "/" ? path.basename(unm.cwd) : unm.processName;
    const svc: ServiceConfig = {
      id: `svc-${Date.now()}-${port}`,
      projectId: resolvedProjectId,
      name: folderName,
      port,
      host: "127.0.0.1",
      path: "/",
      extraPaths: ["/"],
      stack: unm.processName,
      cwd: unm.cwd || process.cwd(),
      steps: [{ title: "原始启动命令", cmd: unm.command || unm.processName }],
      notes: "从本机端口自动发现并纳管。",
    };
    store.update((d) => {
      if (createdProject) {
        d.projects.push(createdProject);
      } else {
        ensureProject(d, svc.projectId);
      }
      d.services.unshift(svc);
    });
    if (createdProject) {
      await watcher.refreshAsync(true);
    }
    const next = await monitor.refreshNow(true);
    return c.json(
      {
        service: next.services.find((s) => s.id === svc.id) || svc,
        ...(createdProject ? { project: createdProject } : {}),
      },
      201
    );
  });

  // ---- OS Utilities (Native Picker, Reveal in Finder, Open External) ----
  api.post("/os/pick", async (c) => {
    const { kind } = z.object({ kind: z.enum(["file", "folder"]) }).parse(await c.req.json());
    const picked = await pickNativePath(kind);
    if (!picked) return c.json({ canceled: true, path: null });
    const inspected = inspectExternalPath(picked, store.getManifest().projects);
    return c.json({ canceled: false, path: picked, inspected });
  });

  api.post("/os/reveal", async (c) => {
    const { targetPath } = z.object({ targetPath: z.string().min(1) }).parse(await c.req.json());
    if (!existsSync(targetPath)) return c.json({ error: "路径不存在" }, 404);
    await revealInFinder(targetPath);
    return c.json({ ok: true });
  });

  api.post("/os/open-url", async (c) => {
    const { url } = z.object({ url: z.string() }).parse(await c.req.json());
    if (!isSafeHttpUrl(url)) {
      return c.json({ error: "仅支持打开 http 或 https 链接" }, 400);
    }
    await openExternalUrl(url);
    return c.json({ ok: true });
  });

  return api;
}
