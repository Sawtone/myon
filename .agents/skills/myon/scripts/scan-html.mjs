#!/usr/bin/env node
/**
 * Myon Skill Helper — Smart Local HTML Discovery & Triage Classifier
 *
 * Scans one or more directories for HTML files, prunes build/vendor noise,
 * inspects structure & metadata, and classifies each file into:
 *   - recommend : High-value HTML prototypes, UI explorations, manuals, or versioned bundles
 *   - review    : Older iterations, small drafts, or ambiguous static pages
 *   - skip      : Vite/SPA dev shells, coverage/test reports, generated docs, or already imported
 *
 * Usage:
 *   node scan-html.mjs [dir1] [dir2 ...] [--max-depth 6] [--vault ~/MyonVault] [--json]
 */

import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import os from "node:os";
import path from "node:path";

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

// Hidden folders explicitly allowed when walking inside repos or $HOME
const ALLOWED_HIDDEN_DIRS = new Set([
  ".codex",
  ".claude",
  ".cursor",
  ".agents",
  ".gemini",
  ".opencode",
  ".windsurf",
  ".well-known",
]);

const PROTOTYPE_DIR_HINTS =
  /(?:playground|experiment|prototype|output|outputs|version|versions|mockup|wireframe|demo|demos|design|spec|specs|draft|artifact|manual|guide)/i;

const REPORT_OR_DOC_HINTS =
  /(?:coverage|report|javadoc|rustdoc|typedoc|jsdoc|sphinx|doxygen|allure|jest|vitest|istanbul|storybook|__snapshots__)/i;

function buildDefaultTargets(includeTmp, includeBrain) {
  const home = os.homedir();
  const candidates = [
    { dir: path.join(home, "dev"), maxDepth: 6 },
    { dir: path.join(home, "Documents", "Codex"), maxDepth: 6 },
    { dir: path.join(home, ".codex"), maxDepth: 5 },
    { dir: path.join(home, ".claude"), maxDepth: 5 },
    { dir: path.join(home, ".cursor"), maxDepth: 4 },
    { dir: path.join(home, "Downloads"), maxDepth: 2 },
    { dir: path.join(home, "Desktop"), maxDepth: 2 },
  ];
  if (includeBrain) {
    candidates.push({ dir: path.join(home, ".gemini", "antigravity", "brain"), maxDepth: 4 });
  }
  if (includeTmp) {
    candidates.push({ dir: "/tmp", maxDepth: 2 });
  }
  return candidates.filter((c) => existsSync(c.dir));
}

function parseArgs(argv) {
  const dirs = [];
  let maxDepth = 6;
  let vaultDir = process.env.MYON_VAULT_DIR || path.join(os.homedir(), "MyonVault");
  let json = false;
  let useAll = false;
  let includeTmp = false;
  let includeBrain = false;

  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--json") json = true;
    else if (a === "--all") useAll = true;
    else if (a === "--include-tmp") includeTmp = true;
    else if (a === "--include-brain") includeBrain = true;
    else if (a === "--max-depth" && argv[i + 1]) maxDepth = Number.parseInt(argv[++i], 10) || 6;
    else if (a === "--vault" && argv[i + 1]) vaultDir = argv[++i];
    else if (!a.startsWith("-")) dirs.push(a.replace(/^~/, os.homedir()));
  }

  let targets;
  if (useAll || !dirs.length) {
    targets = buildDefaultTargets(includeTmp, includeBrain);
    for (const d of dirs) {
      const resolved = path.resolve(d);
      if (!targets.some((t) => t.dir === resolved)) targets.push({ dir: resolved, maxDepth });
    }
  } else {
    targets = dirs.map((d) => ({ dir: path.resolve(d), maxDepth }));
  }

  return { targets, vaultDir: path.resolve(vaultDir), json };
}

function loadExistingImports(vaultDir) {
  const manifestPath = path.join(vaultDir, "manifest.json");
  const importedSources = new Set();
  const projects = [];
  if (!existsSync(manifestPath)) return { importedSources, projects };
  try {
    const m = JSON.parse(readFileSync(manifestPath, "utf-8"));
    for (const a of m.artifacts || []) {
      if (a.sourcePath) importedSources.add(path.resolve(a.sourcePath));
    }
    for (const p of m.projects || []) projects.push(p);
  } catch {
    // Ignore unreadable manifest
  }
  return { importedSources, projects };
}

function findRepoRoot(filePath, scanRoot) {
  let cur = path.dirname(filePath);
  const rootLimit = path.dirname(scanRoot);
  while (cur && cur !== rootLimit && cur !== path.dirname(cur)) {
    if (existsSync(path.join(cur, ".git")) || existsSync(path.join(cur, "package.json"))) {
      return cur;
    }
    cur = path.dirname(cur);
  }
  // If scanRoot itself looks like a single project directory (not ~/dev or ~/Documents), use scanRoot
  const rootBase = path.basename(scanRoot).toLowerCase();
  if (!["dev", "projects", "workspace", "code", "documents", "downloads", "desktop"].includes(rootBase)) {
    return scanRoot;
  }
  const rel = path.relative(scanRoot, filePath);
  const first = rel.split(path.sep)[0];
  return first && first !== path.basename(filePath) ? path.join(scanRoot, first) : scanRoot;
}

function extractTitle(html, fallback) {
  const m = html.match(/<title[^>]*>([\s\S]*?)<\/title>/i);
  return m && m[1].trim() ? m[1].replace(/\s+/g, " ").trim() : fallback.replace(/\.html?$/i, "");
}

function detectVersion(filePath) {
  const base = path.basename(filePath);
  const parent = path.basename(path.dirname(filePath));
  for (const s of [base, parent]) {
    const m = s.match(/v?(\d+\.\d+(?:\.\d+){0,2})/i);
    if (m) return `v${m[1]}`;
    if (/final/i.test(s)) return "final";
  }
  return "v1.0";
}

function inspectCandidate(filePath, scanRoot, existing) {
  const st = statSync(filePath);
  const dir = path.dirname(filePath);
  const base = path.basename(filePath);
  const html = readFileSync(filePath, "utf-8");

  // Sibling static assets check
  let siblingAssets = 0;
  let siblingHtmls = 0;
  try {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      if (!entry.isFile()) continue;
      if (/\.(css|js|mjs|json|svg)$/i.test(entry.name)) siblingAssets++;
      if (/\.html?$/i.test(entry.name)) siblingHtmls++;
    }
  } catch {
    // Ignore
  }

  const isSpaDevShell =
    /<script[^>]+type=["']module["'][^>]+src=["'][^"']*\/src\/(?:main|index|app)\.(?:tsx?|jsx?|mjs)["']/i.test(html) ||
    (/<div\s+id=["'](?:root|app|__next)["']\s*>\s*<\/div>/i.test(html) && st.size < 2048 && !/<style/i.test(html));

  const hasInlineCraft = /<style[\s>]/i.test(html) || /<script(?![^>]*src=["']\/src\/)/i.test(html);
  const hasLocalAssets = /(?:href|src)=["'](?!https?:|\/\/|\/src\/)[^"']+\.(?:css|js)["']/i.test(html);
  const upwardRefs = [...new Set([...html.matchAll(/(?:src|href)=["'](\.\.\/[^"'#?]+)/gi)].map((m) => m[1]))];
  const isBundle = hasLocalAssets && siblingAssets > 0 && siblingHtmls === 1;
  const importTarget = isBundle ? dir : filePath;

  const alreadyImported =
    existing.importedSources.has(path.resolve(filePath)) ||
    existing.importedSources.has(path.resolve(dir));

  const title = extractTitle(html, base);
  const version = detectVersion(filePath);
  const repoRoot = findRepoRoot(filePath, scanRoot);
  const repoName = path.basename(repoRoot);
  const matchedProj = existing.projects.find(
    (p) =>
      (p.repo && filePath.toLowerCase().startsWith(p.repo.toLowerCase())) ||
      p.id.toLowerCase() === repoName.toLowerCase() ||
      p.name.toLowerCase() === repoName.toLowerCase()
  );

  // Triage classification
  let tier = "review";
  let reason = "独立静态 HTML，建议确认是否需要收录";

  if (alreadyImported) {
    tier = "skip";
    reason = "已在 Myon 馆藏中，无需重复导入";
  } else if (isSpaDevShell) {
    tier = "skip";
    reason = "前端框架开发壳（如 Vite/React 入口），应作为本地服务管理而非 HTML 快照";
  } else if (REPORT_OR_DOC_HINTS.test(filePath) || /istanbul|nyc|coverage report|playwright/i.test(title)) {
    tier = "skip";
    reason = "测试覆盖率或自动生成的文档报告";
  } else if (st.size < 500 && !hasLocalAssets) {
    tier = "skip";
    reason = "极小占位文件（< 500 B）";
  } else if (
    /final/i.test(base) ||
    PROTOTYPE_DIR_HINTS.test(filePath) ||
    (isBundle && st.size >= 1000) ||
    (hasInlineCraft && st.size >= 6000)
  ) {
    const isOldDraft = /(?:^|[-_.])(old|bak|backup|tmp|temp|v1|v2|v3)(?:[-_.]|$)/i.test(base) && !/final/i.test(base);
    if (isOldDraft) {
      tier = "review";
      reason = "疑似较早历史迭代稿，可按需选择仅收终版或一并保留演进线";
    } else {
      tier = "recommend";
      reason = isBundle
        ? `多文件静态原型目录包（含 ${siblingAssets} 个同级资源${upwardRefs.length ? `，含 ${upwardRefs.length} 处越级依赖可自动修复` : ""}）`
        : /final/i.test(base)
        ? "标注为定稿（Final）的自包含 HTML 原型"
        : `高完成度独立 HTML 原型/手册（${Math.round(st.size / 1024)} KB）`;
    }
  }

  // Ignore backup directories automatically into review
  if (/(?:^|\/)backup\d*(?:\/|$)/i.test(filePath) && tier === "recommend") {
    tier = "review";
    reason = "位于 backup 备份目录中，建议仅在需要回溯时收录";
  }

  const relFromRepo = path.relative(repoRoot, dir);
  const suggestedFolder =
    relFromRepo && !relFromRepo.startsWith("..") ? relFromRepo.split(path.sep)[0] : "snapshots";

  return {
    tier,
    reason,
    title,
    filePath,
    dir,
    importTarget,
    importKind: isBundle ? "bundle" : "single",
    version,
    sizeKB: Math.max(1, Math.round(st.size / 1024)),
    mtime: st.mtime.toISOString(),
    siblingAssets,
    upwardRefs,
    projectId: matchedProj?.id || repoName.toLowerCase().replace(/[^a-z0-9-_]+/g, "-"),
    projectName: matchedProj?.name || repoName,
    suggestedFolder,
    alreadyImported,
  };
}

function walk(dir, scanRoot, depth, maxDepth, results, existing) {
  if (depth > maxDepth) return;
  let entries;
  try {
    entries = readdirSync(dir, { withFileTypes: true });
  } catch {
    return;
  }
  for (const entry of entries) {
    if (entry.name.startsWith(".") && !ALLOWED_HIDDEN_DIRS.has(entry.name)) continue;
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      if (PRUNE_DIRS.has(entry.name)) continue;
      walk(full, scanRoot, depth + 1, maxDepth, results, existing);
    } else if (entry.isFile() && /\.html?$/i.test(entry.name)) {
      try {
        results.push(inspectCandidate(full, scanRoot, existing));
      } catch {
        // Skip unreadable files
      }
    }
  }
}

const { targets, vaultDir, json } = parseArgs(process.argv.slice(2));
const existing = loadExistingImports(vaultDir);
const items = [];
const seenPaths = new Set();

for (const { dir: d, maxDepth } of targets) {
  if (!existsSync(d)) continue;
  const collected = [];
  if (statSync(d).isFile() && /\.html?$/i.test(d)) {
    collected.push(inspectCandidate(d, path.dirname(d), existing));
  } else {
    walk(d, d, 0, maxDepth, collected, existing);
  }
  for (const it of collected) {
    if (!seenPaths.has(it.filePath)) {
      seenPaths.add(it.filePath);
      items.push(it);
    }
  }
}
const dirs = targets.map((t) => t.dir);

// Smart Sibling Version Folding:
// If the same directory contains 3+ versioned HTML snapshots (e.g. 1.0..1.4.6 or v4..v7-final),
// keep the newest / final representative(s) in `recommend` and fold older siblings into `review`.
const byDir = new Map();
for (const it of items) {
  if (it.tier !== "recommend" || it.importKind === "bundle") continue;
  const stem = path
    .basename(it.filePath)
    .replace(/\.html?$/i, "")
    .replace(/[-_.]?(?:v?\d+(?:\.\d+)*|final|polish|clean|color|gemini).*$/i, "") || "_series_";
  const key = `${it.dir}::${stem}`;
  if (!byDir.has(key)) byDir.set(key, []);
  byDir.get(key).push(it);
}

for (const group of byDir.values()) {
  if (group.length < 2) continue;
  group.sort((a, b) => {
    const af = /final/i.test(path.basename(a.filePath)) ? 1 : 0;
    const bf = /final/i.test(path.basename(b.filePath)) ? 1 : 0;
    if (bf !== af) return bf - af;
    return b.mtime.localeCompare(a.mtime);
  });
  for (let i = 1; i < group.length; i++) {
    group[i].tier = "review";
    group[i].reason = `同目录已有更新/定稿版（${path.basename(group[0].filePath)}），可按需保留为历史演进快照`;
  }
}

// Sort: recommend -> review -> skip, then newest first
const order = { recommend: 0, review: 1, skip: 2 };
items.sort((a, b) => order[a.tier] - order[b.tier] || b.mtime.localeCompare(a.mtime));

const summary = {
  scannedRoots: dirs,
  total: items.length,
  recommend: items.filter((i) => i.tier === "recommend").length,
  review: items.filter((i) => i.tier === "review").length,
  skip: items.filter((i) => i.tier === "skip").length,
};

if (json) {
  console.log(JSON.stringify({ summary, items }, null, 2));
} else {
  console.log(`\n# Myon HTML 扫描分诊报告`);
  console.log(`扫描目录: ${dirs.join(", ")}`);
  console.log(
    `共发现 ${summary.total} 个 HTML：建议收录 ${summary.recommend} · 待确认 ${summary.review} · 建议忽略 ${summary.skip}\n`
  );

  const printSection = (label, list) => {
    if (!list.length) return;
    console.log(`## ${label} (${list.length})`);
    for (const it of list) {
      const kind = it.importKind === "bundle" ? `目录包` : `单文件`;
      console.log(`- [${it.projectName}/${it.suggestedFolder}] ${it.title} (${it.version}, ${kind}, ${it.sizeKB}KB)`);
      console.log(`  路径: ${it.importTarget}`);
      console.log(`  理由: ${it.reason}`);
    }
    console.log("");
  };

  printSection("建议收录 (RECOMMEND)", items.filter((i) => i.tier === "recommend"));
  printSection("待你确认 (REVIEW)", items.filter((i) => i.tier === "review"));
  printSection("已自动过滤 (SKIP)", items.filter((i) => i.tier === "skip").slice(0, 15));
  if (summary.skip > 15) console.log(`... 另有 ${summary.skip - 15} 个忽略项（加 --json 查看完整列表）\n`);
}
