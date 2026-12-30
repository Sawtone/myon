import {
  copyFileSync,
  existsSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmdirSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import path from "node:path";
import type {
  Artifact,
  ImportPathRequest,
  InspectPathResult,
  Project,
} from "@myon/shared";

const IGNORED_NAMES = new Set(["node_modules", ".git", ".DS_Store", ".next", "dist", "target", "__pycache__"]);

export class ImportInputError extends Error {}

export function sanitizeSegment(raw: string, fallback = "default"): string {
  const cleaned = raw
    .trim()
    .replace(/[/\\:*?"<>|]+/g, "-")
    .replace(/\.\.+/g, "-")
    .replace(/^\.+|\.+$/g, "");
  return cleaned || fallback;
}

export function extractHtmlTitle(html: string, fallbackName: string): string {
  const m = html.match(/<title[^>]*>([\s\S]*?)<\/title>/i);
  if (m && m[1].trim()) {
    return m[1].replace(/\s+/g, " ").trim();
  }
  return fallbackName.replace(/\.html?$/i, "");
}

const DRAFT_SUFFIX = /(?:^|[-_.])(lab|\d+)$/i;

export function htmlSeriesStem(fileName: string): string {
  return fileName
    .replace(/\.html?$/i, "")
    .replace(/[-_.]?(?:v\d+|\d+\.\d+|final|polish|clean|color|gemini|draft|bak|old).*$/i, "")
    .replace(DRAFT_SUFFIX, "")
    .toLowerCase()
    .trim() || "_series_";
}

export function detectVersionFromPath(sourcePath: string): string {
  const base = path.basename(sourcePath).replace(/\.html?$/i, "");
  const parent = path.basename(path.dirname(sourcePath));
  const candidates = [base, parent];
  for (const c of candidates) {
    const m = c.match(/v?(\d+\.\d+(?:\.\d+){0,2}(?:-v\d+)?)/i);
    if (m) return `v${m[1].toLowerCase()}`;
    const iteration = c.match(/(?:^|[-_.])v(\d+)(?=[-. _]|$)/i);
    if (iteration) return `v${iteration[1]}`;
    if (/final/i.test(c)) return "final";
    const suffix = c.match(DRAFT_SUFFIX);
    if (suffix) return suffix[1].toLowerCase() === "lab" ? "lab" : `v${suffix[1]}`;
  }
  return "v1.0";
}

export function findUpwardReferences(html: string): string[] {
  const found = new Set<string>();
  const re = /(?:src|href)\s*=\s*["'](\.\.\/[^"'#?]+)(?:[?#][^"']*)?["']/gi;
  let m: RegExpExecArray | null;
  while ((m = re.exec(html)) !== null) {
    found.add(m[1]);
  }
  return [...found];
}

function collectFilesRecursive(dir: string, relBase = ""): { abs: string; rel: string; size: number }[] {
  const out: { abs: string; rel: string; size: number }[] = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (IGNORED_NAMES.has(entry.name)) continue;
    const abs = path.join(dir, entry.name);
    const rel = relBase ? `${relBase}/${entry.name}` : entry.name;
    if (entry.isDirectory()) {
      out.push(...collectFilesRecursive(abs, rel));
    } else if (entry.isFile()) {
      out.push({ abs, rel, size: statSync(abs).size });
    }
  }
  return out;
}

export function inspectExternalPath(rawPath: string, projects: Project[]): InspectPathResult {
  const resolved = path.resolve(rawPath.replace(/^file:\/\//, "").split("#")[0].split("?")[0]);
  if (!existsSync(resolved)) {
    throw new ImportInputError(`路径不存在：${resolved}`);
  }

  const st = statSync(resolved);
  const isDirectory = st.isDirectory();
  let entryAbs = resolved;
  let entryFile = path.basename(resolved);
  let fileCount = 1;

  if (isDirectory) {
    const files = collectFilesRecursive(resolved);
    fileCount = files.length;
    const htmls = files.filter((f) => /\.html?$/i.test(f.rel));
    if (!htmls.length) {
      throw new ImportInputError("所选目录中未找到 .html 文件");
    }
    const preferred =
      htmls.find((f) => f.rel.toLowerCase() === "index.html") ||
      htmls.find((f) => path.basename(f.rel).toLowerCase() === "index.html") ||
      htmls[0];
    entryAbs = preferred.abs;
    entryFile = preferred.rel;
  } else if (!/\.html?$/i.test(resolved)) {
    throw new ImportInputError("请选择 .html 文件或包含 HTML 的目录");
  }

  const html = readFileSync(entryAbs, "utf-8");
  const detectedTitle = extractHtmlTitle(html, path.basename(entryFile));
  const detectedVersion = detectVersionFromPath(resolved);
  const upwardRefs = findUpwardReferences(html);

  const lower = resolved.replaceAll("\\", "/").toLowerCase();
  const matchedProject =
    projects.find((p) => {
      if (!p.repo) return false;
      const repo = p.repo.replaceAll("\\", "/").replace(/\/+$/, "").toLowerCase();
      return lower === repo || lower.startsWith(repo + "/");
    }) ||
    projects.find((p) => [p.id, p.name].some((name) => name && lower.includes(`/${name.toLowerCase()}/`)));

  const parentFolder = sanitizeSegment(path.basename(path.dirname(resolved)), "imports");

  return {
    sourcePath: resolved,
    isDirectory,
    entryFile,
    fileCount,
    bundleType: isDirectory && fileCount > 1 ? "bundle" : "single",
    detectedTitle,
    detectedVersion,
    matchedProjectId: matchedProject?.id ?? null,
    suggestedFolder: matchedProject?.folders?.[0] || parentFolder,
    upwardRefs,
  };
}

// Each manifest entry owns its directory, including when an HTML version
// has the same name as a frozen route snapshot.
export function allocateVersion(vaultDir: string, project: string, folder: string, requested: string) {
  const parent = path.join(vaultDir, project, folder);
  mkdirSync(parent, { recursive: true });
  let version = requested;
  for (;;) {
    try {
      mkdirSync(path.join(parent, version));
      return version;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
      version = bumpVersionString(version);
    }
  }
}

export function importExternalPath(
  vaultDir: string,
  req: ImportPathRequest,
  projects: Project[]
): Artifact {
  const inspected = inspectExternalPath(req.sourcePath, projects);
  const projSeg = sanitizeSegment(req.projectId, "general");
  const folderSeg = sanitizeSegment(req.folder, "snapshots");
  const verSeg = allocateVersion(vaultDir, projSeg, folderSeg, sanitizeSegment(req.version || inspected.detectedVersion, "v1.0"));

  const vaultRelDir = `${projSeg}/${folderSeg}/${verSeg}`;
  const targetDir = path.join(vaultDir, vaultRelDir);

  let totalBytes = 0;
  let fileCount = 0;

  if (inspected.isDirectory) {
    const files = collectFilesRecursive(inspected.sourcePath);
    for (const f of files) {
      const dest = path.join(targetDir, f.rel);
      mkdirSync(path.dirname(dest), { recursive: true });
      copyFileSync(f.abs, dest);
      totalBytes += f.size;
      fileCount += 1;
    }
  } else {
    const dest = path.join(targetDir, inspected.entryFile);
    copyFileSync(inspected.sourcePath, dest);
    totalBytes = statSync(dest).size;
    fileCount = 1;
  }

  // Auto-collect upward relative dependencies (e.g. ../../version-switcher.js)
  // so the copied snapshot works 100% offline inside ~/MyonVault!
  const entryDest = path.join(targetDir, inspected.entryFile);
  const entrySourceDir = inspected.isDirectory
    ? path.dirname(path.join(inspected.sourcePath, inspected.entryFile))
    : path.dirname(inspected.sourcePath);

  if (inspected.upwardRefs.length > 0 && existsSync(entryDest)) {
    let html = readFileSync(entryDest, "utf-8");
    const depsDir = path.join(targetDir, "_myon_deps");
    for (const relRef of inspected.upwardRefs) {
      const resolvedDep = path.resolve(entrySourceDir, relRef);
      if (existsSync(resolvedDep) && statSync(resolvedDep).isFile()) {
        mkdirSync(depsDir, { recursive: true });
        const depName = sanitizeSegment(relRef.replace(/\.\.\//g, "").replace(/\//g, "_"), path.basename(resolvedDep));
        const depDest = path.join(depsDir, depName);
        copyFileSync(resolvedDep, depDest);
        totalBytes += statSync(depDest).size;
        fileCount += 1;
        const depth = path.dirname(inspected.entryFile) === "." ? "" : "../".repeat(inspected.entryFile.split("/").length - 1);
        const rewritten = `${depth}_myon_deps/${depName}`;
        html = html.split(relRef).join(rewritten);
      }
    }
    writeFileSync(entryDest, html, "utf-8");
  }

  const hash = (req.defaultHash || "").trim();
  const normalizedHash = hash ? (hash.startsWith("#") || hash.startsWith("?") ? hash : `#${hash}`) : "";
  const encodedUrlPath = [...vaultRelDir.split("/"), ...inspected.entryFile.split("/")]
    .map(encodeURIComponent)
    .join("/");

  const bundleType = fileCount > 1 ? "bundle" : "single";
  const fileName = path.basename(inspected.entryFile);

  return {
    id: `art-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
    kind: "html",
    mode: "frozen",
    seriesKey: `${req.projectId}::${folderSeg}::${bundleType === "bundle" ? fileName.toLowerCase() : htmlSeriesStem(fileName)}`,
    projectId: req.projectId,
    folder: folderSeg,
    title: req.title.trim() || inspected.detectedTitle,
    fileName,
    entryRelPath: inspected.entryFile,
    version: verSeg,
    stage: req.stage || "iterating",
    bundleType,
    fileCount,
    sizeBytes: totalBytes,
    upwardRefs: inspected.upwardRefs,
    defaultHash: normalizedHash,
    starred: false,
    tags: (req.tags || []).map((t) => t.trim()).filter(Boolean),
    description: (req.description || "").trim() || "已固化不可变快照至本地托管目录。",
    sourcePath: inspected.sourcePath,
    sourceDir: inspected.isDirectory ? inspected.sourcePath : path.dirname(inspected.sourcePath),
    vaultRelDir,
    vaultPath: entryDest,
    localUrl: `/vault/${encodedUrlPath}${normalizedHash}`,
    updatedAt: new Date().toISOString(),
  };
}

export interface UploadedFilePayload {
  relPath: string;
  contentBase64: string;
}

export interface UploadedBufferPayload {
  relPath: string;
  data: Buffer;
}

export const MAX_UPLOAD_FILES = 500;
export const MAX_UPLOAD_FILE_BYTES = 20 * 1024 * 1024;
export const MAX_UPLOAD_TOTAL_BYTES = 50 * 1024 * 1024;

export class UploadLimitError extends Error {
  readonly status = 413;
}

export function checkUploadCount(count: number): void {
  if (!count) throw new ImportInputError("未收到任何文件");
  if (count > MAX_UPLOAD_FILES) throw new UploadLimitError("单次上传不能超过 500 个文件");
}

export function checkUploadLimits<T>(files: readonly T[], sizeOf: (file: T) => number): void {
  checkUploadCount(files.length);
  let total = 0;
  for (const file of files) {
    const bytes = sizeOf(file);
    if (bytes > MAX_UPLOAD_FILE_BYTES) throw new UploadLimitError("单个文件不能超过 20 MB");
    total += bytes;
    if (total > MAX_UPLOAD_TOTAL_BYTES) throw new UploadLimitError("上传文件总大小不能超过 50 MB");
  }
}

interface UploadOptions<T> {
  projectId: string;
  folder: string;
  title: string;
  version: string;
  stage: Artifact["stage"];
  defaultHash?: string;
  tags?: string[];
  description?: string;
  files: T[];
  // Register synchronously so a failed manifest save also rolls back the version.
  register?: (artifact: Artifact) => void;
}

export function importUploadedFiles(vaultDir: string, opts: UploadOptions<UploadedFilePayload>): Artifact {
  checkUploadLimits(opts.files, (file) => Buffer.byteLength(file.contentBase64, "base64"));
  return importUploadedBuffers(vaultDir, {
    ...opts,
    files: opts.files.map(({ relPath, contentBase64 }) => ({ relPath, data: Buffer.from(contentBase64, "base64") })),
  });
}

function normalizeUploadPath(raw: string): string {
  const rel = raw.trim().replace(/\\/g, "/");
  const parts = rel.split("/");
  // Check the original path before stripping a shared top directory, including on POSIX hosts.
  if (path.win32.isAbsolute(rel) || /^[a-z]:/i.test(rel) || rel.includes("\0") ||
      parts.some((part) => !part.trim() || part.trim() === "..")) {
    throw new ImportInputError("上传文件路径无效");
  }
  return rel;
}

export function importUploadedBuffers(vaultDir: string, opts: UploadOptions<UploadedBufferPayload>): Artifact {
  checkUploadLimits(opts.files, (file) => file.data.length);
  const candidates = opts.files
    .map(({ data, relPath }) => ({ data, relPath: normalizeUploadPath(relPath) }))
    .filter(({ relPath }) => !relPath.split("/").some((part) => IGNORED_NAMES.has(part.trim())));
  const first = candidates[0]?.relPath ?? "";
  const prefix = first.slice(0, first.indexOf("/") + 1);
  const stripPrefix = candidates.every(({ relPath }) => relPath.startsWith(prefix)) ? prefix : "";
  const files = candidates.map(({ data, relPath }) => ({
    data,
    relPath: relPath.slice(stripPrefix.length).split("/").map((s) => sanitizeSegment(s, "file")).join("/"),
  }));

  const htmls = files.filter((file) => /\.html?$/i.test(file.relPath));
  if (!htmls.length) throw new ImportInputError("上传的文件中未包含 .html 文件");
  const entry = htmls.find((file) => file.relPath.toLowerCase() === "index.html") ||
    htmls.find((file) => path.basename(file.relPath).toLowerCase() === "index.html") || htmls[0];
  const entryRel = entry.relPath;
  const htmlText = entry.data.toString("utf8");
  const upwardRefs = findUpwardReferences(htmlText);

  const projSeg = sanitizeSegment(opts.projectId, "general");
  const folderSeg = sanitizeSegment(opts.folder, "snapshots");
  const projectDir = path.join(vaultDir, projSeg);
  const folderDir = path.join(projectDir, folderSeg);
  const missing = [vaultDir, projectDir, folderDir].filter((dir) => {
    const stat = lstatSync(dir, { throwIfNoEntry: false });
    if (dir !== vaultDir && stat?.isSymbolicLink()) throw new ImportInputError("上传目录不能是符号链接");
    return !stat;
  });

  let targetDir: string | undefined;
  try {
    const verSeg = allocateVersion(vaultDir, projSeg, folderSeg, sanitizeSegment(opts.version || "v1.0", "v1.0"));
    const vaultRelDir = `${projSeg}/${folderSeg}/${verSeg}`;
    targetDir = path.join(vaultDir, vaultRelDir);
    for (const file of files) {
      const dest = path.resolve(targetDir, file.relPath);
      if (!dest.startsWith(path.resolve(targetDir) + path.sep)) throw new ImportInputError("上传文件路径越界");
      mkdirSync(path.dirname(dest), { recursive: true });
      writeFileSync(dest, file.data, { flag: "wx" });
    }

    const entryDest = path.join(targetDir, entryRel);
    const hash = (opts.defaultHash || "").trim();
    const normalizedHash = hash ? (hash.startsWith("#") || hash.startsWith("?") ? hash : `#${hash}`) : "";
    const encodedUrlPath = [...vaultRelDir.split("/"), ...entryRel.split("/")].map(encodeURIComponent).join("/");

    const fileName = path.basename(entryRel);
    const bundleType = files.length > 1 ? "bundle" : "single";

    const artifact: Artifact = {
      id: `art-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
      kind: "html",
      mode: "frozen",
      seriesKey: `${opts.projectId}::${folderSeg}::${bundleType === "bundle" ? fileName.toLowerCase() : htmlSeriesStem(fileName)}`,
      projectId: opts.projectId,
      folder: folderSeg,
      title: opts.title.trim() || extractHtmlTitle(htmlText, fileName),
      fileName,
      entryRelPath: entryRel,
      version: verSeg,
      stage: opts.stage || "iterating",
      bundleType,
      fileCount: files.length,
      sizeBytes: files.reduce((total, file) => total + file.data.length, 0),
      upwardRefs,
      defaultHash: normalizedHash,
      starred: false,
      tags: (opts.tags || []).map((t) => t.trim()).filter(Boolean),
      description: (opts.description || "").trim() || "已固化不可变快照至本地托管目录。",
      sourcePath: stripPrefix ? `上传目录：${stripPrefix.slice(0, -1)}` : `上传文件：${entryRel}`,
      sourceDir: targetDir,
      vaultRelDir,
      vaultPath: entryDest,
      localUrl: `/vault/${encodedUrlPath}${normalizedHash}`,
      updatedAt: new Date().toISOString(),
    };
    opts.register?.(artifact);
    return artifact;
  } catch (error) {
    try {
      if (targetDir) rmSync(targetDir, { recursive: true, force: true });
    } catch { /* Preserve the original failure. */ }
    // Never recursively delete a parent that may now contain another upload.
    for (const dir of missing.reverse()) {
      try {
        rmdirSync(dir);
      } catch { /* Best effort: another upload may already be using this directory. */ }
    }
    throw error;
  }
}

export function bumpVersionString(ver: string): string {
  const m = ver.match(/^(.*?)(\d+)$/);
  if (m) return `${m[1]}${BigInt(m[2]) + 1n}`;
  return `${ver}.1`;
}

export function removeVaultSnapshotDir(vaultDir: string, vaultRelDir: string): void {
  const resolved = path.resolve(vaultDir, vaultRelDir);
  if (resolved.startsWith(path.resolve(vaultDir) + path.sep) && existsSync(resolved)) {
    rmSync(resolved, { recursive: true, force: true });
  }
}
