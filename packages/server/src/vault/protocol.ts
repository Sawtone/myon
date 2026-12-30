import { existsSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import type { Artifact, ArtifactStage, Project, ServiceConfig } from "@myon/shared";
import { z } from "zod";
import type { ManifestStore } from "../store/manifest.js";

const stage = z.enum(["explore", "iterating", "final", "archived"]);
const port = z.number().int().positive().max(65535);
const name = z.string().trim().min(1);
export const variants = z.array(z.object({
  id: name, label: name, query: z.string().optional(), hash: z.string().optional(),
}));

const routeSchema = z.object({
  id: name, track: name, title: name, port,
  routePath: z.string().regex(/^\/(?![\/\\])/),
  version: name.optional(),
  note: z.string().optional(),
  description: z.string().optional(),
  stage: stage.default("iterating"),
  sourceFiles: z.array(z.string()).default([]),
  states: variants.optional(),
  updatedAt: z.string().datetime({ offset: true }).optional(),
});

function detectRouteVersion(id: string, explicit?: string): string {
  if (explicit?.trim()) return explicit.trim();
  const semver = id.match(/v?(\d+\.\d+(?:\.\d+){0,2}(?:-v\d+)?)/i);
  if (semver) return `v${semver[1].toLowerCase()}`;
  const iter = id.match(/(?:^|[-_.])v(\d+)(?=[-. _]|$)/i);
  if (iter) return `v${iter[1]}`;
  if (/final/i.test(id)) return "final";
  if (/(?:^|[-_.])lab$/i.test(id)) return "lab";
  return "live";
}

const projectSchema = z.object({
  name: name.optional(), description: z.string().optional(),
  services: z.array(z.object({
    name, port, path: name.default("/"),
    steps: z.array(z.object({ title: z.string(), cmd: name })).min(1),
  })).optional(),
});

export function htmlMetadata(html: string) {
  const head = html.split(/<\/head\s*>|<body\b/i, 1)[0]
    .replace(/<!--[\s\S]*?-->|<script\b[^>]*>[\s\S]*?<\/script>/gi, "");
  const result: { title?: string; track?: string; stage?: ArtifactStage; note?: string } = {};
  for (const [tag] of head.matchAll(/<meta\b(?:[^>"']|"[^"]*"|'[^']*')*>/gi)) {
    const attributes = new Map<string, string>();
    for (const [, key, , value] of tag.matchAll(/\s(name|content)\s*=\s*(["'])(.*?)\2/gis)) {
      attributes.set(key.toLowerCase(), value.trim());
    }
    const value = attributes.get("content");
    if (!value) continue;
    switch (attributes.get("name")?.toLowerCase()) {
      case "myon:title": result.title = value; break;
      case "myon:track": result.track = value; break;
      case "myon:note": result.note = value; break;
      case "myon:stage": result.stage = stage.safeParse(value).data; break;
    }
  }
  return result;
}

export function normalizeDefaultHash(raw: string) {
  const value = raw.trim();
  return value && !/^[?#]/.test(value) ? "#" + value : value;
}

// Route overrides are per entry, even when several tabs share a single routes.json.
export function overrideKey(artifact: Artifact): string {
  return artifact.kind === "route" ? artifact.sourcePath + "#" + artifact.id : artifact.sourcePath;
}

export function readProjectDirectory(store: ManifestStore, dir: string, project: Project): Artifact[] {
  const config = path.join(dir, "project.json");
  if (existsSync(config)) {
    try {
      const defaults = projectSchema.parse(JSON.parse(readFileSync(config, "utf8")));
      syncDefaults(store, project, defaults);
    } catch (error) {
      console.warn("[myon] 无法读取项目配置", config, error);
    }
  }

  const file = path.join(dir, "routes.json");
  if (!existsSync(file)) return [];
  const routes: Artifact[] = [];
  try {
    const { routes: entries } = z.object({ routes: z.array(z.unknown()) }).parse(JSON.parse(readFileSync(file, "utf8")));
    const modified = statSync(file).mtime.toISOString();
    const ids = new Set<string>();
    for (const entry of entries) {
      const parsed = routeSchema.safeParse(entry);
      if (!parsed.success || ids.has(parsed.data.id)) {
        console.warn("[myon] 无效或重复的临时路由", file, parsed.error?.issues);
        continue;
      }
      const r = parsed.data;
      ids.add(r.id);
      const id = "route-" + project.id + ":" + encodeURIComponent(r.id);
      const routeUrl = "http://127.0.0.1:" + r.port + r.routePath;
      const fallbackDesc = r.states?.length ? `实时开发路由 · ${r.states.length} 个状态` : "实时开发路由";
      const artifact: Artifact = {
        id, kind: "route", mode: "live", track: r.track, projectId: project.id,
        seriesKey: project.id + "::" + r.track, folder: r.track,
        routePath: r.routePath, routePort: r.port, routeUrl, routeSourceFiles: r.sourceFiles,
        states: r.states, title: r.title, fileName: r.id, entryRelPath: r.routePath,
        version: detectRouteVersion(r.id, r.version), stage: r.stage, bundleType: "single",
        fileCount: r.sourceFiles.length, sizeBytes: 0, upwardRefs: [], defaultHash: "",
        starred: false, tags: [], description: (r.note ?? r.description ?? "").trim() || fallbackDesc, sourcePath: file, sourceDir: dir,
        vaultPath: "", vaultRelDir: "", localUrl: routeUrl, updatedAt: r.updatedAt ?? modified,
      };
      const override = store.getManifest().artifactOverrides[overrideKey(artifact)];
      if (override) {
        Object.assign(artifact, override);
        artifact.seriesKey = artifact.projectId + "::" + artifact.track;
        artifact.folder = override.folder || artifact.track!;
      }
      if (artifact.defaultHash) {
        artifact.defaultHash = normalizeDefaultHash(artifact.defaultHash);
        const url = new URL(routeUrl);
        if (artifact.defaultHash.startsWith("?")) url.search = artifact.defaultHash;
        else url.hash = artifact.defaultHash;
        artifact.localUrl = url.href;
      }
      routes.push(artifact);
    }
  } catch (error) {
    console.warn("[myon] 无法读取临时路由", file, error);
  }
  return routes;
}

function syncDefaults(store: ManifestStore, project: Project, defaults: z.infer<typeof projectSchema>) {
  const manifest = store.getManifest();
  const saved = manifest.projects.find((p) => p.id === project.id);
  for (const key of ["name", "description"] as const) {
    if (defaults[key] === undefined || project.manualFields?.includes(key)) continue;
    if (!saved || saved.autoDiscovered || saved.manualFields || !saved[key]) project[key] = defaults[key];
  }
  const prefix = "recipe-" + project.id + ":";
  const recipes: ServiceConfig[] = [];
  const retained = manifest.services.filter((s) =>
    !s.id.startsWith(prefix) || manifest.overriddenRecipes?.includes(s.id)
  );
  for (const recipe of defaults.services ?? []) {
    const id = prefix + recipe.port;
    if (manifest.overriddenRecipes?.includes(id) ||
        retained.some((s) => s.projectId === project.id && s.port === recipe.port) ||
        recipes.some((s) => s.id === id)) continue;
    recipes.push({
      ...recipe, id, projectId: project.id, host: "127.0.0.1", cwd: project.repo,
      extraPaths: [recipe.path], stack: "本地服务", notes: "",
    });
  }
  const previous = manifest.services.filter((s) => !retained.includes(s));
  if (saved && saved.name === project.name && saved.description === project.description &&
      JSON.stringify(previous) === JSON.stringify(recipes)) return;
  store.update((draft) => {
    if (saved) Object.assign(saved, { name: project.name, description: project.description });
    else draft.projects.push({ ...project, folders: [] });
    draft.services = [...retained, ...recipes];
  });
}
