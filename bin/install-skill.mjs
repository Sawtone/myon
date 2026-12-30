import {
  cpSync,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readlinkSync,
  renameSync,
  rmSync,
  writeFileSync,
  realpathSync,
  symlinkSync,
} from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

export const DEFAULT_SKILL_TARGETS = [
  { name: "Antigravity", detect: [".gemini/config", ".gemini/antigravity"], target: ".gemini/config" },
  { name: "Gemini CLI", detect: [".gemini/settings.json", ".gemini/skills"], target: ".gemini" },
  { name: "Claude Code", detect: [".claude"], target: ".claude" },
  { name: "Codex", detect: [".codex"], target: ".codex" },
  { name: "Cursor", detect: [".cursor"], target: ".cursor" },
  { name: "Windsurf", detect: [".codeium/windsurf"], target: ".codeium/windsurf" },
  { name: "OpenCode", detect: [".config/opencode"], target: ".config/opencode" },
  { name: "OpenCode", detect: [".opencode"], target: ".opencode" },
  { name: "GitHub Copilot", detect: [".copilot"], target: ".copilot" },
  { name: "Cline", detect: [".cline"], target: ".cline" },
  { name: "Roo Code", detect: [".roo"], target: ".roo" },
  { name: "Trae", detect: [".trae"], target: ".trae" },
  { name: "Agent Skills", detect: [".agents"], target: ".agents" },
];

function normalizePathForCompare(rawPath, platform = process.platform) {
  let normalized = rawPath;
  if (platform === "win32" && normalized.startsWith("\\\\?\\")) {
    normalized = normalized.slice(4);
  }
  normalized = path.resolve(normalized);
  return platform === "win32" ? normalized.toLowerCase() : normalized;
}

function isSameTargetPath(a, b, platform = process.platform) {
  return normalizePathForCompare(a, platform) === normalizePathForCompare(b, platform);
}

function isSymlinkPermissionError(err) {
  const code = err && typeof err === "object" ? err.code : undefined;
  return code === "EPERM" || code === "EACCES";
}

function isFallbackEligibleError(err) {
  const code = err && typeof err === "object" ? err.code : undefined;
  return (
    code === "EPERM" ||
    code === "EACCES" ||
    code === "ENOTSUP" ||
    code === "ENOSYS" ||
    code === "EXDEV" ||
    code === "EINVAL"
  );
}

const COPY_MARKER = ".myon-managed-copy";

export function isEphemeralNpxPath(sourcePath) {
  const normalized = String(sourcePath ?? "").replace(/\\/g, "/");
  return normalized.includes("/_npx/");
}

const defaultFsOps = {
  cpSync,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readlinkSync,
  renameSync,
  rmSync,
  writeFileSync,
  symlinkSync,
};

/**
 * Install the Myon skill directory at `dest` pointing to `source`.
 * Strategy:
 *   1. Preserve existing custom directories or symlinks pointing elsewhere.
 *   2. Prefer directory symlink (`symlinkSync(source, dest, "dir")`).
 *   3. On Windows EPERM/EACCES, retry with `"junction"` (requires no admin/dev mode).
 *   4. If junction/symlink still fails, fall back to recursive `cpSync`.
 */
export function installSkillLink(source, dest, options = {}) {
  const platform = options.platform ?? process.platform;
  const fsOps = { ...defaultFsOps, ...(options.fsOps ?? {}) };
  const preferCopy = options.preferCopy ?? false;
  const dir = path.dirname(dest);

  if (isSameTargetPath(source, dest, platform)) {
    return { status: "up-to-date", method: "self", dest };
  }

  fsOps.mkdirSync(dir, { recursive: true });

  // Stage a complete copy so upgrades also remove obsolete files and never
  // copy through links that might have appeared in the installed tree.
  function installCopy(upgrade = false) {
    const stage = fsOps.mkdtempSync(path.join(dir, ".myon-install-"));
    const next = path.join(stage, "next");
    const backup = path.join(stage, "previous");
    let keepBackup = false;
    try {
      fsOps.cpSync(source, next, { recursive: true });
      fsOps.writeFileSync(path.join(next, COPY_MARKER), "", { flag: "wx" });
      if (upgrade) fsOps.renameSync(dest, backup);
      try {
        fsOps.renameSync(next, dest);
      } catch (error) {
        if (upgrade) {
          keepBackup = true;
          fsOps.renameSync(backup, dest);
          keepBackup = false;
        }
        throw error;
      }
      return { status: "installed", method: "copy", dest };
    } finally {
      if (!keepBackup) fsOps.rmSync(stage, { recursive: true, force: true });
    }
  }

  const existing = fsOps.lstatSync(dest, { throwIfNoEntry: false });
  if (existing) {
    if (existing.isSymbolicLink()) {
      try {
        const linkTarget = path.resolve(dir, fsOps.readlinkSync(dest));
        if (isSameTargetPath(linkTarget, source, platform)) {
          return { status: "up-to-date", method: "symlink", dest };
        }
      } catch {
        // Broken or unreadable symlink — treat as custom and preserve
      }
    }
    if (existing.isDirectory() && fsOps.lstatSync(path.join(dest, COPY_MARKER), { throwIfNoEntry: false })?.isFile()) {
      return installCopy(true);
    }
    return { status: "preserved", method: "existing", dest };
  }

  if (preferCopy) {
    return installCopy(false);
  }

  try {
    fsOps.symlinkSync(source, dest, "dir");
    return { status: "installed", method: "symlink", dest };
  } catch (dirErr) {
    if (platform === "win32" && isSymlinkPermissionError(dirErr)) {
      try {
        fsOps.symlinkSync(source, dest, "junction");
        return { status: "installed", method: "junction", dest };
      } catch (junctionErr) {
        if (!isFallbackEligibleError(junctionErr)) {
          throw junctionErr;
        }
        return installCopy();
      }
    }

    if (isFallbackEligibleError(dirErr)) {
      return installCopy();
    }

    throw dirErr;
  }
}

export function installSkills(options = {}) {
  const source =
    options.source ?? fileURLToPath(new URL("../.agents/skills/myon", import.meta.url));
  const homeDir = options.homeDir ?? os.homedir();
  const targets = options.targets ?? DEFAULT_SKILL_TARGETS;
  const platform = options.platform ?? process.platform;
  const fsOps = { ...defaultFsOps, ...(options.fsOps ?? {}) };
  const logger = options.logger ?? console;
  const preferCopy = options.preferCopy ?? isEphemeralNpxPath(source);

  if (!fsOps.existsSync(source)) {
    logger.error(`Myon Skill source directory not found: ${source}`);
    return { found: false, results: [], error: "SOURCE_NOT_FOUND" };
  }

  let found = false;
  const results = [];
  const seenDests = new Set();

  for (const rawTarget of targets) {
    const entry = typeof rawTarget === "string"
      ? { name: rawTarget, detect: [rawTarget.split("/")[0]], target: rawTarget }
      : rawTarget;

    const detected = entry.detect.some((rel) => fsOps.existsSync(path.join(homeDir, ...rel.split("/"))));
    if (!detected) continue;

    const dest = path.join(homeDir, ...entry.target.split("/"), "skills", "myon");
    const destKey = normalizePathForCompare(dest, platform);
    if (seenDests.has(destKey)) continue;
    seenDests.add(destKey);

    found = true;

    try {
      const result = installSkillLink(source, dest, { platform, fsOps, preferCopy });
      results.push({ ...result, agent: entry.name });
      const displayDest = dest.startsWith(homeDir) ? `~${dest.slice(homeDir.length)}` : dest;
      const label = entry.name.padEnd(15);

      if (result.status === "preserved") {
        logger.warn(`  • ${label} ${displayDest} (preserved existing custom skill)`);
      } else if (result.status === "up-to-date") {
        logger.log(`  ✓ ${label} ${displayDest} (up to date)`);
      } else if (result.method === "symlink") {
        logger.log(`  ✓ ${label} ${displayDest} (symlink)`);
      } else if (result.method === "junction") {
        logger.log(`  ✓ ${label} ${displayDest} (junction)`);
      } else if (result.method === "copy") {
        logger.log(`  ✓ ${label} ${displayDest} (managed copy)`);
      }
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      logger.error(`  ✗ ${entry.name} (${dest}): ${message}`);
      results.push({ status: "failed", agent: entry.name, dest, error: message });
    }
  }

  if (!found) {
    logger.log(`No local AI agent directory detected. Built-in Skill path: ${source}`);
    logger.log("Tip: you can also install via `npx skills add sawtone/myon`.");
  }

  return { found, results };
}

function isMainModule() {
  const entry = process.argv[1];
  if (!entry) return false;
  try {
    return realpathSync(fileURLToPath(import.meta.url)) === realpathSync(path.resolve(entry));
  } catch {
    return path.resolve(fileURLToPath(import.meta.url)) === path.resolve(entry);
  }
}

if (isMainModule()) {
  const outcome = installSkills();
  if (outcome.error || outcome.results.some((r) => r.status === "failed")) {
    process.exit(1);
  }
}
