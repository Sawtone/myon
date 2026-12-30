import { existsSync, mkdirSync, readFileSync, renameSync, unlinkSync, writeFileSync } from "node:fs";
import { createHash } from "node:crypto";
import os from "node:os";
import path from "node:path";
import {
  getDefaultTerminalForPlatform,
  type ArtifactOverride,
  type CustomColorSlot,
  type IgnoreRule,
  type LocalePref,
  type MyonManifest,
  type MyonPrefs,
  type Project,
  type ServiceConfig,
  type TrackColor,
  type WatchRoot,
} from "@myon/shared";

const SCHEMA_VERSION = 2;

function writeJsonAtomic(file: string, value: unknown): void {
  const tmp = `${file}.${process.pid}.tmp`;
  try {
    writeFileSync(tmp, JSON.stringify(value, null, 2), "utf8");
    renameSync(tmp, file);
  } catch (error) {
    try { unlinkSync(tmp); } catch { /* Preserve the original write error. */ }
    throw error;
  }
}

export function getDefaultVaultDir(): string {
  if (process.env.MYON_VAULT_DIR) {
    return path.resolve(process.env.MYON_VAULT_DIR);
  }
  return path.join(os.homedir(), "MyonVault");
}

export function createDefaultWatchRoots(): WatchRoot[] {
  // Allow explicit override for clean isolated testing (comma-separated paths)
  if (process.env.MYON_WATCH_ROOTS !== undefined) {
    return process.env.MYON_WATCH_ROOTS.split(",")
      .map((s) => s.trim())
      .filter(Boolean)
      .map((raw, i) => {
        const resolved = path.resolve(raw.replace(/^~/, os.homedir()));
        return {
          id: `root-env-${i}`,
          path: resolved,
          label: path.basename(resolved),
          maxDepth: 6,
          enabled: true,
        };
      });
  }

  return [];
}

function createInitialProjects(): Project[] {
  const now = new Date().toISOString();
  return [
    {
      id: "acme-web",
      name: "Acme Web",
      color: "#2a54c9",
      tintLight: "#f2f5fc",
      tintDark: "#191e2b",
      glow: "rgba(42, 84, 201, 0.10)",
      repo: path.join(os.homedir(), "projects", "acme-web"),
      description: "Example web application workspace with interactive HTML prototypes.",
      folders: ["prototypes", "experiments"],
      createdAt: now,
    },
    {
      id: "ui-kit",
      name: "UI Kit",
      color: "#168052",
      tintLight: "#f1f8f4",
      tintDark: "#17231e",
      glow: "rgba(22, 128, 82, 0.10)",
      repo: path.join(os.homedir(), "projects", "ui-kit"),
      description: "Reusable component library and interactive documentation site.",
      folders: ["demos"],
      createdAt: now,
    },
  ];
}

function createInitialServices(): ServiceConfig[] {
  return [
    {
      id: "svc-acme-web-dev",
      projectId: "acme-web",
      name: "Acme Web Dev Server",
      port: 5173,
      host: "127.0.0.1",
      path: "/",
      extraPaths: ["/"],
      stack: "Vite · React",
      cwd: path.join(os.homedir(), "projects", "acme-web"),
      steps: [{ title: "Start Vite dev server", cmd: "npm run dev -- --host 127.0.0.1 --port 5173" }],
      notes: "Example frontend dev server on port 5173.",
    },
    {
      id: "svc-ui-kit-docs",
      projectId: "ui-kit",
      name: "UI Kit Docs",
      port: 4321,
      host: "127.0.0.1",
      path: "/",
      extraPaths: ["/"],
      stack: "Astro · Docs",
      cwd: path.join(os.homedir(), "projects", "ui-kit"),
      steps: [{ title: "Start documentation server", cmd: "npm run dev -- --host 127.0.0.1 --port 4321" }],
      notes: "Example component documentation site on port 4321.",
    },
  ];
}

export class ManifestStore {
  public readonly vaultDir: string;
  private readonly manifestPath: string;
  private state: MyonManifest;

  constructor(vaultDir = getDefaultVaultDir()) {
    this.vaultDir = path.resolve(vaultDir);
    this.manifestPath = path.join(this.vaultDir, "manifest.json");
    mkdirSync(this.vaultDir, { recursive: true });
    this.state = this.loadOrCreate();
    this.mergeRegistry();
  }

  private readonly registryPath = process.env.MYON_REGISTRY_PATH ?? path.join(os.homedir(), ".myon", "registry.json");

  private readRegistry(): string[] {
    if (!this.registryPath || !existsSync(this.registryPath)) return [];
    const json = JSON.parse(readFileSync(this.registryPath, "utf8"));
    const roots = Array.isArray(json) ? json : json.projects;
    if (!Array.isArray(roots) || !roots.every((root) => typeof root === "string" && path.isAbsolute(root))) {
      throw new Error("项目注册表应包含绝对路径列表");
    }
    return [...new Set(roots.map((root: string) => path.resolve(root)))];
  }

  mergeRegistry(): void {
    try {
      const roots = this.readRegistry();
      const manual = this.state.watchRoots.filter((r) => !r.registered);
      const registered = roots.filter((dir) => !manual.some((r) => r.path === dir)).map((dir) =>
        this.state.watchRoots.find((r) => r.path === dir) ?? {
          id: "registry-" + createHash("sha1").update(dir).digest("hex").slice(0, 12),
          path: dir, label: path.basename(dir), maxDepth: 6, enabled: true, registered: true,
        }
      );
      this.state.watchRoots = [...manual, ...registered];
    } catch (error) {
      console.warn("[myon] 无法读取项目注册表", error);
    }
  }

  setRegistered(dir: string, registered: boolean): void {
    if (!this.registryPath) return;
    const roots = new Set(this.readRegistry());
    if (registered) roots.add(dir);
    else if (!roots.delete(dir)) return;
    mkdirSync(path.dirname(this.registryPath), { recursive: true });
    writeJsonAtomic(this.registryPath, { projects: [...roots] });
    this.mergeRegistry();
  }

  private loadOrCreate(): MyonManifest {
    if (existsSync(this.manifestPath)) {
      const content = readFileSync(this.manifestPath, "utf8");
      try {
        const parsed = JSON.parse(content) as Partial<MyonManifest>;
        if (parsed && Array.isArray(parsed.projects)) {
          const rawLocale = parsed.prefs?.locale;
          const locale: LocalePref =
            rawLocale === "zh-CN" || rawLocale === "en" || rawLocale === "auto" ? rawLocale : "auto";
          const migrated: MyonManifest = {
            schemaVersion: SCHEMA_VERSION,
            prefs: {
              theme: parsed.prefs?.theme ?? "light",
              terminal: parsed.prefs?.terminal ?? getDefaultTerminalForPlatform(process.platform),
              launchMode: parsed.prefs?.launchMode ?? "assist",
              vaultDir: this.vaultDir,
              locale,
            },
            watchRoots: Array.isArray(parsed.watchRoots) ? parsed.watchRoots : createDefaultWatchRoots(),
            ignoreRules: Array.isArray(parsed.ignoreRules) ? parsed.ignoreRules : [],
            artifactOverrides: parsed.artifactOverrides ?? {},
            seriesColors: parsed.seriesColors ?? {},
            customColors: Array.isArray(parsed.customColors) ? parsed.customColors : [],
            projects: parsed.projects,
            artifacts: (parsed.artifacts ?? []).map((a) => ({
              ...a,
              kind: a.kind ?? "html",
              mode: a.mode ?? "frozen",
              seriesKey: a.seriesKey ?? `${a.projectId}::${a.folder}::${a.title}`,
              sourceDir: a.sourceDir ?? path.dirname(a.sourcePath || a.vaultPath || ""),
            })),
            services: parsed.services ?? [],
            overriddenRecipes: parsed.overriddenRecipes ?? [],
          };
          return migrated;
        }
        throw new Error("manifest.json must contain a projects array");
      } catch (err) {
        console.warn("[myon] Failed to parse manifest.json, backing up and recreating:", err);
        renameSync(this.manifestPath, `${this.manifestPath}.corrupt.${Date.now()}`);
      }
    }

    const fresh: MyonManifest = {
      schemaVersion: SCHEMA_VERSION,
      prefs: {
        theme: "light",
        terminal: getDefaultTerminalForPlatform(process.platform),
        launchMode: "assist",
        vaultDir: this.vaultDir,
        locale: "auto",
      },
      watchRoots: createDefaultWatchRoots(),
      ignoreRules: [],
      artifactOverrides: {},
      seriesColors: {},
      customColors: [],
      projects: process.env.MYON_SEED_DEMO === "1" ? createInitialProjects() : [],
      artifacts: [],
      services: process.env.MYON_SEED_DEMO === "1" ? createInitialServices() : [],
    };
    this.save(fresh);
    return fresh;
  }

  private save(next: MyonManifest): void {
    mkdirSync(this.vaultDir, { recursive: true });
    writeJsonAtomic(this.manifestPath, next);
  }

  private batchDraft?: MyonManifest;

  getManifest(): MyonManifest {
    return this.batchDraft ?? this.state;
  }

  // Project config readers look up existing records before invoking update().
  // Give all synchronous reads and writes in one scan the same isolated draft.
  batch<T>(fn: () => T): T {
    if (this.batchDraft) return fn();
    let result: T;
    this.update((draft) => {
      this.batchDraft = draft;
      try {
        result = fn();
      } finally {
        this.batchDraft = undefined;
      }
    });
    return result!;
  }

  update(mutator: (draft: MyonManifest) => void): MyonManifest {
    if (this.batchDraft) {
      mutator(this.batchDraft);
      return this.batchDraft;
    }
    const draft = structuredClone(this.state);
    mutator(draft);
    if (JSON.stringify(draft) === JSON.stringify(this.state)) return this.state;
    this.save(draft);
    this.state = draft;
    return this.state;
  }

  updatePrefs(partial: Partial<MyonPrefs>): MyonPrefs {
    this.update((draft) => {
      draft.prefs = { ...draft.prefs, ...partial, vaultDir: this.vaultDir };
    });
    return this.state.prefs;
  }

  setArtifactOverride(sourcePath: string, patch: Partial<ArtifactOverride>): ArtifactOverride {
    const key = path.resolve(sourcePath);
    let next: ArtifactOverride = {};
    this.update((draft) => {
      next = { ...(draft.artifactOverrides[key] || {}), ...patch };
      draft.artifactOverrides[key] = next;
    });
    return next;
  }

  setSeriesColor(seriesKey: string, color: TrackColor | null): Record<string, TrackColor> {
    this.update((draft) => {
      draft.seriesColors ??= {};
      if (color) draft.seriesColors[seriesKey] = color;
      else delete draft.seriesColors[seriesKey];
    });
    return { ...(this.state.seriesColors ?? {}) };
  }

  addCustomColor(hex: string): { slot: CustomColorSlot; customColors: CustomColorSlot[] } {
    const normalized = hex.trim().toLowerCase();
    let created: CustomColorSlot | undefined;
    this.update((draft) => {
      draft.customColors ??= [];
      const existing = draft.customColors.find((c) => c.hex.toLowerCase() === normalized);
      if (existing) {
        created = existing;
        return;
      }
      created = { id: `custom-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 5)}`, hex: normalized };
      draft.customColors.push(created);
    });
    return { slot: created!, customColors: [...(this.state.customColors ?? [])] };
  }

  deleteCustomColor(id: string): { customColors: CustomColorSlot[]; seriesColors: Record<string, TrackColor> } {
    this.update((draft) => {
      draft.customColors = (draft.customColors ?? []).filter((c) => c.id !== id);
      if (draft.seriesColors) {
        for (const [key, val] of Object.entries(draft.seriesColors)) {
          if (val === id) delete draft.seriesColors[key];
        }
      }
    });
    return {
      customColors: [...(this.state.customColors ?? [])],
      seriesColors: { ...(this.state.seriesColors ?? {}) },
    };
  }

  addIgnoreRule(kind: "file" | "dir", rawPath: string): IgnoreRule {
    const resolved = path.resolve(rawPath);
    const existing = this.state.ignoreRules.find((r) => r.kind === kind && r.path === resolved);
    if (existing) return existing;
    const rule: IgnoreRule = {
      id: `ign-${Date.now()}-${Math.random().toString(36).slice(2, 5)}`,
      kind,
      path: resolved,
      createdAt: new Date().toISOString(),
    };
    this.update((draft) => {
      draft.ignoreRules.unshift(rule);
    });
    return rule;
  }

  removeIgnoreRule(id: string): boolean {
    let removed = false;
    this.update((draft) => {
      const idx = draft.ignoreRules.findIndex((r) => r.id === id);
      if (idx >= 0) {
        draft.ignoreRules.splice(idx, 1);
        removed = true;
      }
    });
    return removed;
  }
}
