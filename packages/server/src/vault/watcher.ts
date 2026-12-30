import { createHash } from "node:crypto";
import {
  existsSync,
  lstatSync,
  watch,
  type Dirent,
  type FSWatcher,
} from "node:fs";
import fsp from "node:fs/promises";
import path from "node:path";
import { StringDecoder } from "node:string_decoder";
import type {
  Artifact,
  IgnoreRule,
  LiveArtifactsPayload,
  Project,
  WatchRoot,
} from "@myon/shared";
import { ManifestStore } from "../store/manifest.js";
import { htmlMetadata, readProjectDirectory } from "./protocol.js";
import {
  detectVersionFromPath,
  extractHtmlTitle,
  findUpwardReferences,
  htmlSeriesStem,
  sanitizeSegment,
} from "./importer.js";

export const HEAD_READ_BYTES = 64 * 1024;
const FULL_UPWARD_REF_MAX_BYTES = 2 * 1024 * 1024;
const MAX_HTML_SIZE_BYTES = 15 * 1024 * 1024;
const SCAN_CONCURRENCY = 16;
const MAX_CACHE_ENTRIES = 5000;

const LOCAL_ASSET_RE = /(?:href|src)=["'](?!https?:|\/\/|\/src\/)[^"']+\.(?:css|js)["']/i;

const PRUNE_DIRS = new Set([
  "node_modules",
  ".git",
  ".hg",
  ".svn",
  "dist",
  "build",
  "out",
  ".next",
  ".nuxt",
  ".svelte-kit",
  ".astro",
  ".output",
  ".vercel",
  "target",
  "coverage",
  "htmlcov",
  ".cache",
  ".turbo",
  ".vite",
  ".parcel-cache",
  ".venv",
  "venv",
  "__pycache__",
  "vendor",
  "playwright-report",
  "test-results",
  "storybook-static",
  "MyonVault",
  ".Trash",
  "Library",
  ".system_generated",
  "browser_sandbox",
  "browser_evidence",
  "extensions",
  "CachedData",
  "Cache",
  "Code Cache",
  "GPUCache",
  "shell-snapshots",
  "sessions",
  "todos",
  "debug",
  "statsig",
  "plugins",
]);

const ALLOWED_HIDDEN_DIRS = new Set([
  ".myon",
  ".codex",
  ".claude",
  ".cursor",
  ".agents",
  ".gemini",
  ".opencode",
  ".windsurf",
]);

const CONTAINER_ROOT_BASES = new Set([
  "dev",
  "projects",
  "workspace",
  "code",
  "documents",
  "downloads",
  "desktop",
]);

const REPORT_OR_DOC_HINTS =
  /(?:coverage|report|javadoc|rustdoc|typedoc|jsdoc|sphinx|doxygen|allure|jest|vitest|istanbul|storybook|__snapshots__)/i;

const AUTO_PALETTE = [
  { color: "#2a54c9", tintLight: "#f2f5fc", tintDark: "#191e2b", glow: "rgba(42, 84, 201, 0.10)" },
  { color: "#168052", tintLight: "#f1f8f4", tintDark: "#17231e", glow: "rgba(22, 128, 82, 0.10)" },
  { color: "#6b48c4", tintLight: "#f5f3fc", tintDark: "#1f1b2b", glow: "rgba(107, 72, 196, 0.10)" },
  { color: "#b66316", tintLight: "#fbf6f0", tintDark: "#241e17", glow: "rgba(182, 99, 22, 0.10)" },
  { color: "#1c717a", tintLight: "#f1f7f8", tintDark: "#172225", glow: "rgba(28, 113, 122, 0.10)" },
  { color: "#43516b", tintLight: "#f3f5f8", tintDark: "#1b1f27", glow: "rgba(67, 81, 107, 0.10)" },
  { color: "#b83b5e", tintLight: "#fcf2f5", tintDark: "#27191f", glow: "rgba(184, 59, 94, 0.10)" },
];

const AUTO_ICONS = [
  "layers",
  "sparkles",
  "compass",
  "cube",
  "layout",
  "terminal",
  "book",
  "bolt",
  "globe",
  "chart",
  "palette",
  "flask",
];

interface CachedHtmlParse {
  mtimeMs: number;
  size: number;
  meta: ReturnType<typeof htmlMetadata>;
  rawTitle: string;
  skippedNoise: boolean;
  hasLocalAssets: boolean;
  upwardRefs: string[];
}

interface SiblingStats {
  siblingAssets: number;
  siblingHtmls: number;
}

interface DiscoveredMyonConfig {
  kind: "myon-config";
  dir: string;
}

interface DiscoveredHtmlFile {
  kind: "html";
  root: WatchRoot;
  resolved: string;
  fileName: string;
  parentDir: string;
  convention: number;
}

type DiscoveredItem = DiscoveredMyonConfig | DiscoveredHtmlFile;

interface InspectedHtmlResult {
  parsed: CachedHtmlParse;
  size: number;
  mtimeIso: string;
  repoRoot: string;
}

class HtmlParseCache {
  readonly entries = new Map<string, CachedHtmlParse>();
  hits = 0;
  misses = 0;

  get(file: string, mtimeMs: number, size: number): CachedHtmlParse | undefined {
    const cached = this.entries.get(file);
    if (!cached || cached.mtimeMs !== mtimeMs || cached.size !== size) {
      this.misses++;
      return;
    }
    this.hits++;
    this.set(file, cached);
    return cached;
  }

  set(file: string, entry: CachedHtmlParse): void {
    this.entries.delete(file);
    this.entries.set(file, entry);
    if (this.entries.size > MAX_CACHE_ENTRIES) {
      this.entries.delete(this.entries.keys().next().value!);
    }
  }

  prune(seen: Set<string>): void {
    for (const key of this.entries.keys()) {
      if (!seen.has(key)) this.entries.delete(key);
    }
  }
}

function decodeHeadBuffer(buf: Buffer, bytesRead: number, maybeTruncated: boolean): string {
  if (bytesRead <= 0) return "";
  if (maybeTruncated) {
    // Drop any incomplete trailing multi-byte UTF-8 sequence when sliced at HEAD_READ_BYTES
    return new StringDecoder("utf8").write(buf.subarray(0, bytesRead));
  }
  return buf.toString("utf8", 0, bytesRead);
}

export async function readHeadAsync(filePath: string, sizeBytes?: number): Promise<string> {
  const maxBytes = sizeBytes === undefined ? HEAD_READ_BYTES : Math.min(sizeBytes, HEAD_READ_BYTES);
  if (maxBytes <= 0) return "";
  const handle = await fsp.open(filePath, "r");
  try {
    const buf = Buffer.allocUnsafe(maxBytes);
    let offset = 0;
    while (offset < maxBytes) {
      const { bytesRead } = await handle.read(buf, offset, maxBytes - offset, offset);
      if (bytesRead <= 0) break;
      offset += bytesRead;
    }
    const maybeTruncated = sizeBytes === undefined ? offset === HEAD_READ_BYTES : sizeBytes > HEAD_READ_BYTES;
    return decodeHeadBuffer(buf, offset, maybeTruncated);
  } finally {
    await handle.close();
  }
}

function createConcurrencyLimiter(limit: number) {
  let active = 0;
  const queue: Array<() => void> = [];

  const release = () => {
    const wake = queue.shift();
    if (wake) {
      wake();
    } else {
      active--;
    }
  };

  return async function run<T>(fn: () => Promise<T>): Promise<T> {
    if (active < limit) {
      active++;
    } else {
      await new Promise<void>((resolve) => queue.push(resolve));
    }
    try {
      return await fn();
    } finally {
      release();
    }
  };
}

type Limiter = ReturnType<typeof createConcurrencyLimiter>;

export function stableLiveId(filePath: string): string {
  const hash = createHash("sha1").update(path.resolve(filePath)).digest("hex").slice(0, 12);
  return `live-${hash}`;
}

export function computeSeriesKey(
  projectId: string,
  folder: string,
  fileName: string,
  isBundle: boolean,
  track?: string
): string {
  if (track) return projectId + "::" + track;
  if (isBundle) {
    return `${projectId}::${folder}::${fileName.toLowerCase()}`;
  }
  return `${projectId}::${folder}::${htmlSeriesStem(fileName)}`;
}

export function isIgnoredByRules(filePath: string, rules: IgnoreRule[]): boolean {
  const resolved = path.resolve(filePath);
  for (const r of rules) {
    if (r.kind === "file" && resolved === r.path) return true;
    if (r.kind === "dir" && (resolved === r.path || resolved.startsWith(r.path + path.sep))) return true;
  }
  return false;
}

export function shouldTriggerWatchRefresh(
  eventType: string,
  rawFilename: string | Buffer | null | undefined
): boolean {
  if (!rawFilename) return eventType === "rename";
  const normalized = String(rawFilename).replaceAll("\\", "/").replace(/^\/+|\/+$/g, "");
  if (!normalized) return eventType === "rename";

  const segments = normalized.split("/").filter(Boolean);
  if (segments.length === 0) return false;

  if (segments.some((seg) => PRUNE_DIRS.has(seg))) return false;
  if (segments.some((seg) => seg.startsWith(".") && !ALLOWED_HIDDEN_DIRS.has(seg))) return false;

  const last = segments[segments.length - 1].toLowerCase();
  const myonIdx = segments.indexOf(".myon");
  if (myonIdx >= 0) {
    if (myonIdx === segments.length - 1) return true;
    if (myonIdx === segments.length - 2 && ["routes.json", "project.json", "html"].includes(last)) return true;
    if (segments[myonIdx + 1] !== "html") return false;
  }

  if (/\.html?$/.test(last)) return true;
  return eventType === "rename" && (!last.includes(".") || last === "routes.json" || last === "project.json");
}

function isSpaOrNoiseHtml(filePath: string, sizeBytes: number, html: string, title: string): boolean {
  if (REPORT_OR_DOC_HINTS.test(filePath) || /istanbul|nyc|coverage report|playwright/i.test(title)) {
    return true;
  }
  const isSpaShell =
    /<script[^>]+type=["']module["'][^>]+src=["'][^"']*\/src\/(?:main|index|app)\.(?:tsx?|jsx?|mjs)["']/i.test(html) ||
    (/<div\s+id=["'](?:root|app|__next)["']\s*>\s*<\/div>/i.test(html) && sizeBytes < 2048 && !/<style/i.test(html));
  if (isSpaShell) return true;

  const hasLocalAssets = LOCAL_ASSET_RE.test(html);
  if (sizeBytes < 500 && !hasLocalAssets) return true;
  return false;
}

function fallbackRepoRoot(parentDir: string, watchRootPath: string): string {
  const rootBase = path.basename(watchRootPath).toLowerCase();
  if (!CONTAINER_ROOT_BASES.has(rootBase)) {
    return watchRootPath;
  }
  if (parentDir === watchRootPath) return watchRootPath;
  const rel = path.relative(watchRootPath, parentDir);
  if (!rel || rel.startsWith("..")) return watchRootPath;
  const first = rel.split(path.sep)[0];
  return first ? path.join(watchRootPath, first) : watchRootPath;
}

async function existsAsync(filePath: string, ioLimit: Limiter): Promise<boolean> {
  return ioLimit(async () => {
    try {
      await fsp.access(filePath);
      return true;
    } catch {
      return false;
    }
  });
}

function checkRepoMarkerAsync(
  dir: string,
  markerCache: Map<string, Promise<boolean>>,
  ioLimit: Limiter
): Promise<boolean> {
  let pending = markerCache.get(dir);
  if (!pending) {
    pending = (async () => {
      if (await existsAsync(path.join(dir, ".git"), ioLimit)) return true;
      return existsAsync(path.join(dir, "package.json"), ioLimit);
    })();
    markerCache.set(dir, pending);
  }
  return pending;
}

function findRepoRootAsync(
  parentDir: string,
  watchRootPath: string,
  repoRootCache: Map<string, Promise<string>>,
  markerCache: Map<string, Promise<boolean>>,
  ioLimit: Limiter
): Promise<string> {
  const cacheKey = `${watchRootPath}\0${parentDir}`;
  let pending = repoRootCache.get(cacheKey);
  if (!pending) {
    pending = (async () => {
      let cur = parentDir;
      const stop = path.dirname(watchRootPath);
      while (cur && cur !== stop && cur !== path.dirname(cur)) {
        if (await checkRepoMarkerAsync(cur, markerCache, ioLimit)) {
          return cur;
        }
        cur = path.dirname(cur);
      }
      return fallbackRepoRoot(parentDir, watchRootPath);
    })();
    repoRootCache.set(cacheKey, pending);
  }
  return pending;
}

function countSiblingStats(entries: Dirent[]): SiblingStats {
  let siblingAssets = 0;
  let siblingHtmls = 0;
  for (const sib of entries) {
    if (!sib.isFile()) continue;
    if (/\.(css|js|mjs|svg|json)$/i.test(sib.name)) siblingAssets++;
    if (/\.html?$/i.test(sib.name)) siblingHtmls++;
  }
  return { siblingAssets, siblingHtmls };
}

function hashIndex(key: string, mod: number): number {
  let h = 0;
  for (let i = 0; i < key.length; i++) h = (h * 31 + key.charCodeAt(i)) >>> 0;
  return h % mod;
}

function parseHtmlHeadFields(
  resolved: string,
  fileName: string,
  size: number,
  convention: number,
  head: string
): {
  meta: ReturnType<typeof htmlMetadata>;
  rawTitle: string;
  skippedNoise: boolean;
  hasLocalAssets: boolean;
} {
  let meta: ReturnType<typeof htmlMetadata> = {};
  try {
    meta = htmlMetadata(head);
  } catch {
    meta = {};
  }
  let rawTitle: string;
  try {
    rawTitle = meta.title || extractHtmlTitle(head, fileName);
  } catch {
    rawTitle = fileName.replace(/\.html?$/i, "");
  }
  const skippedNoise =
    convention < 0 && Object.keys(meta).length === 0 && isSpaOrNoiseHtml(resolved, size, head, rawTitle);
  const hasLocalAssets = skippedNoise ? false : LOCAL_ASSET_RE.test(head);
  return { meta, rawTitle, skippedNoise, hasLocalAssets };
}

async function parseHtmlFileAsync(
  cache: HtmlParseCache,
  resolved: string,
  fileName: string,
  convention: number,
  mtimeMs: number,
  size: number,
  ioLimit: Limiter
): Promise<CachedHtmlParse> {
  const cached = cache.get(resolved, mtimeMs, size);
  if (cached) return cached;

  const full = size <= FULL_UPWARD_REF_MAX_BYTES ? await ioLimit(() => fsp.readFile(resolved)) : undefined;
  const head = full
    ? decodeHeadBuffer(full, Math.min(full.length, HEAD_READ_BYTES), full.length > HEAD_READ_BYTES)
    : await ioLimit(() => readHeadAsync(resolved, size));
  const { meta, rawTitle, skippedNoise, hasLocalAssets } = parseHtmlHeadFields(
    resolved,
    fileName,
    size,
    convention,
    head
  );

  const html = full && full.length > HEAD_READ_BYTES && !skippedNoise ? full.toString("utf8") : head;
  const upwardRefs = skippedNoise ? [] : findUpwardReferences(html);

  const entry: CachedHtmlParse = {
    mtimeMs,
    size,
    meta,
    rawTitle,
    skippedNoise,
    hasLocalAssets,
    upwardRefs,
  };
  cache.set(resolved, entry);
  return entry;
}

function assembleScanResult(
  store: ManifestStore,
  items: DiscoveredItem[],
  inspectedByPath: Map<string, InspectedHtmlResult>,
  siblingStatsCache: Map<string, SiblingStats>
): { artifacts: Artifact[]; projects: Project[] } {
  const manifest = store.getManifest();
  const baseProjects = manifest.projects.map((p) => ({ ...p, folders: [...p.folders] }));
  const projById = new Map<string, Project>(baseProjects.map((p) => [p.id, p]));
  const liveArtifacts: Artifact[] = [];
  const seenConfigs = new Set<string>();

  const ensureProject = (repoRoot: string): Project => {
    const lowerRoot = repoRoot.toLowerCase();
    const repoName = path.basename(repoRoot);
    const lowerRepoName = repoName.toLowerCase();
    const byRepo = baseProjects.find((p) => (p.sourceRoot || p.repo)?.toLowerCase() === lowerRoot);
    if (byRepo) return byRepo;
    const slug = sanitizeSegment(lowerRepoName.replace(/\s+/g, "-"), "workspace");
    const byServiceOnly = baseProjects.find((p) => {
      if (!p.serviceOnly) return false;
      const pRepo = (p.sourceRoot || p.repo)?.toLowerCase();
      return (
        p.id === slug ||
        p.name.trim().toLowerCase() === lowerRepoName ||
        (Boolean(pRepo) && pRepo.startsWith(lowerRoot + path.sep))
      );
    });
    if (byServiceOnly) {
      const pRepo = (byServiceOnly.sourceRoot || byServiceOnly.repo)?.toLowerCase();
      if (!pRepo || pRepo.startsWith(lowerRoot + path.sep)) {
        byServiceOnly.repo = repoRoot;
      }
      return byServiceOnly;
    }
    const byName = projById.get(slug);
    if (byName && !byName.repo && !byName.sourceRoot) return byName;
    const id = byName ? slug + "-" + stableLiveId(repoRoot).slice(-6) : slug;

    const pal = AUTO_PALETTE[hashIndex(id, AUTO_PALETTE.length)];
    const icon = AUTO_ICONS[hashIndex(id + ":icon", AUTO_ICONS.length)];
    const created: Project = {
      id,
      name: repoName,
      icon,
      ...pal,
      repo: repoRoot,
      description: "",
      folders: [],
      createdAt: new Date().toISOString(),
      autoDiscovered: true,
    };
    baseProjects.push(created);
    projById.set(id, created);
    return created;
  };

  for (const item of items) {
    if (item.kind === "myon-config") {
      if (seenConfigs.has(item.dir)) continue;
      seenConfigs.add(item.dir);
      const project = ensureProject(path.dirname(item.dir));
      const routes = readProjectDirectory(store, item.dir, project);
      for (const route of routes) {
        if (!project.folders.includes(route.folder)) project.folders.push(route.folder);
        liveArtifacts.push(route);
      }
      continue;
    }

    const inspected = inspectedByPath.get(item.resolved);
    if (!inspected || inspected.parsed.skippedNoise) continue;

    const { parsed, size, mtimeIso, repoRoot } = inspected;
    const { siblingAssets, siblingHtmls } = siblingStatsCache.get(item.parentDir) ?? {
      siblingAssets: 0,
      siblingHtmls: 0,
    };
    const isBundle = parsed.hasLocalAssets && siblingAssets > 0 && siblingHtmls === 1;
    const autoProj = ensureProject(repoRoot);

    const relFromRepo = path.relative(repoRoot, item.parentDir);
    const autoFolder =
      relFromRepo && !relFromRepo.startsWith("..")
        ? sanitizeSegment(relFromRepo.split(path.sep)[0], "root")
        : "root";

    const override = manifest.artifactOverrides[item.resolved] || {};
    const projectId = override.projectId && projById.has(override.projectId) ? override.projectId : autoProj.id;
    const targetProj = projById.get(projectId) || autoProj;
    const track = override.track ?? parsed.meta.track;
    const folder = override.folder || track || (item.convention >= 0 ? "html" : autoFolder);
    if (!targetProj.folders.includes(folder)) targetProj.folders.push(folder);

    const rawVer = detectVersionFromPath(item.resolved);
    const version = override.version || rawVer;
    const isFinal = /final/i.test(item.fileName);
    const stage = override.stage || parsed.meta.stage || (isFinal ? "final" : "iterating");
    const hash = override.defaultHash || "";
    const normHash = hash ? (hash.startsWith("#") || hash.startsWith("?") ? hash : `#${hash}`) : "";

    const relFromWatchRoot = path
      .relative(item.root.path, item.resolved)
      .split(path.sep)
      .map(encodeURIComponent)
      .join("/");
    const localUrl = `/live/${encodeURIComponent(item.root.id)}/${relFromWatchRoot}${normHash}`;

    liveArtifacts.push({
      id: stableLiveId(item.resolved),
      kind: "html",
      track,
      mode: "live",
      seriesKey: computeSeriesKey(projectId, folder, item.fileName, isBundle, track),
      watchRootId: item.root.id,
      projectId,
      folder,
      title: override.title || parsed.rawTitle,
      fileName: item.fileName,
      entryRelPath: item.fileName,
      version,
      stage,
      bundleType: isBundle ? "bundle" : "single",
      fileCount: isBundle ? siblingAssets + 1 : 1,
      sizeBytes: size,
      upwardRefs: [...parsed.upwardRefs],
      defaultHash: normHash,
      starred: Boolean(override.starred),
      tags: override.tags || (isBundle ? ["目录包"] : []),
      description:
        override.description ??
        parsed.meta.note ??
        (isBundle
          ? `实时链接 · 含 ${siblingAssets} 个同级资源，改动自动生效`
          : `实时链接 · 位于 ${item.root.label}`),
      sourcePath: item.resolved,
      sourceDir: item.parentDir,
      vaultRelDir: "",
      vaultPath: item.resolved,
      localUrl,
      updatedAt: mtimeIso,
    });
  }

  // Merge frozen snapshots from manifest + live-linked discovered artifacts
  const frozenArtifacts = manifest.artifacts.map((a) => ({
    ...a,
    mode: "frozen" as const,
    seriesKey: a.track
      ? a.projectId + "::" + a.track
      : a.seriesKey || computeSeriesKey(a.projectId, a.folder, a.fileName, a.bundleType === "bundle"),
    sourceDir: a.sourceDir || path.dirname(a.sourcePath || a.vaultPath),
  }));

  const merged = [...frozenArtifacts, ...liveArtifacts].sort((a, b) =>
    b.updatedAt.localeCompare(a.updatedAt)
  );

  // Only keep projects that are manually configured OR actually contain discovered artifacts/services
  const activeProjectIds = new Set([
    ...manifest.projects.map((p) => p.id),
    ...merged.map((a) => a.projectId),
    ...manifest.services.map((s) => s.projectId),
  ]);
  const projects = baseProjects.filter((p) => activeProjectIds.has(p.id));

  return { artifacts: merged, projects };
}

export async function scanWatchRootsAsync(
  store: ManifestStore
): Promise<{ artifacts: Artifact[]; projects: Project[] }> {
  const assemble = await inspectWatchRoots(store, new HtmlParseCache());
  return assemble();
}

async function inspectWatchRoots(store: ManifestStore, cache: HtmlParseCache) {
  const manifest = store.getManifest();
  const resolvedVaultDir = path.resolve(store.vaultDir);
  const ioLimit = createConcurrencyLimiter(SCAN_CONCURRENCY);
  const siblingStatsCache = new Map<string, SiblingStats>();
  const repoRootCache = new Map<string, Promise<string>>();
  const markerCache = new Map<string, Promise<boolean>>();
  const myonHtmlMarker = path.sep + ".myon" + path.sep + "html" + path.sep;

  const walkDirAsync = async (root: WatchRoot, dir: string, depth: number): Promise<DiscoveredItem[]> => {
    const resolvedDir = path.resolve(dir);
    if (depth > root.maxDepth || resolvedDir === resolvedVaultDir) return [];
    if (isIgnoredByRules(dir, manifest.ignoreRules)) return [];

    const ownItems: DiscoveredItem[] = [];
    if (path.basename(dir) === ".myon") {
      ownItems.push({ kind: "myon-config", dir });
    }

    let entries: Dirent[];
    try {
      entries = await ioLimit(() => fsp.readdir(dir, { withFileTypes: true }));
    } catch {
      return ownItems;
    }

    if (!siblingStatsCache.has(resolvedDir)) {
      siblingStatsCache.set(resolvedDir, countSiblingStats(entries));
    }

    // Preserve deterministic DFS traversal order while running subdirectory reads concurrently
    const slots: Array<DiscoveredItem | Promise<DiscoveredItem[]>> = [];
    for (const entry of entries) {
      if (entry.name.startsWith(".") && !ALLOWED_HIDDEN_DIRS.has(entry.name)) continue;
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        if (PRUNE_DIRS.has(entry.name)) continue;
        if (path.basename(dir) === ".myon" && entry.name !== "html") continue;
        slots.push(walkDirAsync(root, full, depth + 1));
      } else if (entry.isFile() && /\.html?$/i.test(entry.name)) {
        const resolved = path.resolve(full);
        if (isIgnoredByRules(resolved, manifest.ignoreRules)) continue;
        slots.push({
          kind: "html",
          root,
          resolved,
          fileName: entry.name,
          parentDir: path.dirname(resolved),
          convention: resolved.indexOf(myonHtmlMarker),
        });
      }
    }

    for (const slot of slots) {
      if (slot instanceof Promise) {
        const subItems = await slot;
        for (const sub of subItems) ownItems.push(sub);
      } else {
        ownItems.push(slot);
      }
    }
    return ownItems;
  };

  // Phase 1: walk enabled watch roots asynchronously while preserving root order
  const rootItemLists = await Promise.all(
    manifest.watchRoots.map(async (root) => {
      if (!root.enabled) return [] as DiscoveredItem[];
      if (!(await existsAsync(root.path, ioLimit))) return [] as DiscoveredItem[];
      return walkDirAsync(root, root.path, 0);
    })
  );

  // Deduplicate HTML files in DFS order
  const items: DiscoveredItem[] = [];
  const htmlCandidates: DiscoveredHtmlFile[] = [];
  const seenFiles = new Set<string>();
  for (const list of rootItemLists) {
    for (const item of list) {
      if (item.kind === "html") {
        if (seenFiles.has(item.resolved)) continue;
        seenFiles.add(item.resolved);
        htmlCandidates.push(item);
      }
      items.push(item);
    }
  }

  // Phase 2: inspect discovered HTML files with bounded I/O concurrency
  const inspectedByPath = new Map<string, InspectedHtmlResult>();
  await Promise.all(
    htmlCandidates.map(async (cand) => {
      try {
        const st = await ioLimit(() => fsp.stat(cand.resolved));
        if (st.size > MAX_HTML_SIZE_BYTES) {
          cache.entries.delete(cand.resolved);
          return;
        }
        const parsed = await parseHtmlFileAsync(
          cache,
          cand.resolved,
          cand.fileName,
          cand.convention,
          st.mtimeMs,
          st.size,
          ioLimit
        );
        if (parsed.skippedNoise) return;
        const repoRoot =
          cand.convention >= 0
            ? cand.resolved.slice(0, cand.convention)
            : await findRepoRootAsync(cand.parentDir, cand.root.path, repoRootCache, markerCache, ioLimit);
        inspectedByPath.set(cand.resolved, {
          parsed,
          size: st.size,
          mtimeIso: st.mtime.toISOString(),
          repoRoot,
        });
      } catch {
        // Skip unreadable files
      }
    })
  );

  // Reading project configs can persist defaults. Defer that work until the
  // caller has checked that this scan is still current.
  return () => {
    cache.prune(seenFiles);
    const assemble = () => assembleScanResult(store, items, inspectedByPath, siblingStatsCache);
    return items.some((item) => item.kind === "myon-config") ? store.batch(assemble) : assemble();
  };
}

let warnedWatchFallback = false;

export class VaultWatcher {
  private watchers = new Set<FSWatcher>();
  private debounceTimer: NodeJS.Timeout | null = null;
  private latest: LiveArtifactsPayload = { artifacts: [], projects: [], timestamp: Date.now() };
  private lastHash = "";
  private listeners = new Set<(payload: LiveArtifactsPayload) => void>();
  private activeRefresh: Promise<LiveArtifactsPayload> | null = null;
  private pendingRefresh = false;
  private pendingForceEmit = false;
  private scanEpoch = 0;
  private readonly htmlParseCache = new HtmlParseCache();

  constructor(private readonly store: ManifestStore) {}

  getLatest(): LiveArtifactsPayload {
    return this.latest;
  }

  subscribe(fn: (payload: LiveArtifactsPayload) => void): () => void {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }

  private commitScanResult(
    artifacts: Artifact[],
    projects: Project[],
    forceEmit: boolean
  ): LiveArtifactsPayload {
    const manifest = this.store.getManifest();
    const seriesColors = manifest.seriesColors ?? {};
    const customColors = manifest.customColors ?? [];
    const payload: LiveArtifactsPayload = {
      artifacts,
      projects,
      watchRoots: manifest.watchRoots,
      seriesColors,
      customColors,
      timestamp: Date.now(),
    };
    const hash = JSON.stringify([
      artifacts,
      projects.map(({ createdAt, ...p }) => p),
      manifest.services,
      seriesColors,
      customColors,
    ]);
    this.latest = payload;
    if (forceEmit || hash !== this.lastHash) {
      this.lastHash = hash;
      for (const fn of this.listeners) fn(payload);
    }
    return payload;
  }

  getScanCacheStats() {
    const { entries, hits, misses } = this.htmlParseCache;
    return { size: entries.size, hits, misses };
  }

  async refreshAsync(forceEmit = false): Promise<LiveArtifactsPayload> {
    if (this.activeRefresh) {
      this.pendingRefresh = true;
      if (forceEmit) this.pendingForceEmit = true;
      return this.activeRefresh.then(() => {
        if (this.activeRefresh) return this.activeRefresh;
        return this.latest;
      });
    }

    const run = async (): Promise<LiveArtifactsPayload> => {
      let nextForceEmit = forceEmit;
      let result = this.latest;
      try {
        while (true) {
          this.pendingRefresh = false;
          this.pendingForceEmit = false;
          const myEpoch = ++this.scanEpoch;
          const assemble = await inspectWatchRoots(this.store, this.htmlParseCache);
          if (this.scanEpoch === myEpoch) {
            const { artifacts, projects } = assemble();
            result = this.commitScanResult(artifacts, projects, nextForceEmit);
          } else {
            result = this.latest;
          }
          if (!this.pendingRefresh) break;
          nextForceEmit = this.pendingForceEmit;
        }
        return result;
      } finally {
        this.activeRefresh = null;
      }
    };

    this.activeRefresh = run();
    return this.activeRefresh;
  }

  private scheduleRefresh(): void {
    if (this.debounceTimer) clearTimeout(this.debounceTimer);
    this.debounceTimer = setTimeout(() => {
      this.debounceTimer = null;
      void this.refreshAsync(false).catch(() => {
        // Guard against unhandled rejection from background watch refreshes
      });
    }, 550);
  }

  async restartWatchers(): Promise<void> {
    this.stop();
    this.store.mergeRegistry();
    const roots = this.store.getManifest().watchRoots.filter((r) => r.enabled && existsSync(r.path));
    for (const root of roots) this.watchDirectory(root.path, true);
    await this.refreshAsync(true);
  }

  private watchDirectory(root: string, recursive: boolean, relative = ""): void {
    try {
      const dir = relative ? path.join(root, relative) : root;
      const watcher = watch(dir, { recursive }, (event, filename) => {
        if (!this.watchers.has(watcher)) return;
        // Non-recursive watchers report names relative to their own directory.
        const fromRoot = relative && filename ? relative + "/" + filename : filename;
        if (shouldTriggerWatchRefresh(event, fromRoot)) this.scheduleRefresh();
      });
      this.watchers.add(watcher);
      watcher.on("error", (err) => {
        // Ignore late errors after stop/restart and never retry a failed fallback.
        if (!this.watchers.has(watcher)) return;
        this.closeWatcher(watcher);
        if (recursive) this.watchFallback(root, err);
      });
    } catch (err) {
      if (recursive) this.watchFallback(root, err);
    }
  }

  private watchFallback(root: string, err: unknown): void {
    const code = (err as NodeJS.ErrnoException)?.code;
    if (code !== "ERR_FEATURE_UNAVAILABLE_ON_PLATFORM" && code !== "ENOSPC" && code !== "EMFILE") return;
    if (!warnedWatchFallback) {
      warnedWatchFallback = true;
      console.warn(
        `[Myon] 递归监听不可用（${code}），将尝试仅监听根目录、.myon 和 .myon/html。` +
        "如有遗漏请手动刷新，Linux 可检查 fs.inotify.max_user_watches 和文件描述符上限。"
      );
    }

    this.watchDirectory(root, false);
    for (const relative of [".myon", ".myon/html"]) {
      try {
        if (!lstatSync(path.join(root, relative)).isDirectory()) break;
      } catch {
        break; // Missing or inaccessible parent, so there is no child to watch.
      }
      this.watchDirectory(root, false, relative);
    }
  }

  private closeWatcher(watcher: FSWatcher): void {
    this.watchers.delete(watcher);
    try {
      watcher.close();
    } catch {}
  }

  stop(): void {
    this.scanEpoch++;
    if (this.debounceTimer) {
      clearTimeout(this.debounceTimer);
      this.debounceTimer = null;
    }
    this.pendingRefresh = false;
    this.pendingForceEmit = false;
    for (const watcher of this.watchers) this.closeWatcher(watcher);
  }
}
