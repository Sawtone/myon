#!/usr/bin/env node
/**
 * Myon Skill Helper — Batch Import Approved HTML Snapshots & Local Services
 *
 * Accepts a JSON plan via file path (`--plan plan.json`) or stdin:
 * {
 *   "artifacts": [
 *     { "sourcePath": "...", "projectId": "acme-web", "projectName": "Acme Web", "folder": "output", "title": "...", "version": "v1.4.5", "stage": "iterating", "defaultHash": "", "tags": [], "description": "" }
 *   ],
 *   "services": [
 *     { "projectId": "guides", "projectName": "UI Kit Docs", "name": "...", "port": 4351, "path": "/zh-cn/", "stack": "Astro", "cwd": "...", "steps": [{ "title": "启动", "cmd": "pnpm dev" }] }
 *   ]
 * }
 *
 * Usage:
 *   node push-to-myon.mjs --plan plan.json [--url http://127.0.0.1:4820] [--dry-run]
 */

import { readFileSync } from "node:fs";

function parseArgs(argv) {
  let url = process.env.MYON_URL || "http://127.0.0.1:4820";
  let planFile = null;
  let dryRun = false;
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--url" && argv[i + 1]) url = argv[++i].replace(/\/+$/, "");
    else if (a === "--plan" && argv[i + 1]) planFile = argv[++i];
    else if (a === "--dry-run") dryRun = true;
  }
  return { url, planFile, dryRun };
}

async function apiJson(url, init) {
  const res = await fetch(url, {
    headers: { "Content-Type": "application/json" },
    ...init,
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || `HTTP ${res.status}`);
  return data;
}

const { url, planFile, dryRun } = parseArgs(process.argv.slice(2));
const raw = planFile ? readFileSync(planFile, "utf-8") : readFileSync(0, "utf-8");
const plan = JSON.parse(raw);

const artifacts = plan.artifacts || [];
const services = plan.services || [];

if (dryRun) {
  console.log(`[dry-run] 目标 Myon 服务: ${url}`);
  console.log(`[dry-run] 计划导入 ${artifacts.length} 个 HTML 快照，注册 ${services.length} 个本地服务：`);
  for (const a of artifacts) {
    console.log(`  + HTML: [${a.projectId}/${a.folder}] ${a.title} (${a.version || "auto"}) <- ${a.sourcePath}`);
  }
  for (const s of services) {
    console.log(`  + SVC : [${s.projectId}] ${s.name} :${s.port} (${s.cwd})`);
  }
  process.exit(0);
}

// Verify Myon daemon is reachable
let state;
try {
  state = await apiJson(`${url}/api/state`);
} catch (err) {
  console.error(`无法连接 Myon 服务 (${url})：${err.message}`);
  console.error(`请先启动 Myon：npm start 或 ./bin/myon.mjs`);
  process.exit(1);
}

const projectIds = new Set((state.projects || []).map((p) => p.id));

async function ensureProject(projectId, projectName, repo = "") {
  if (projectIds.has(projectId)) return projectId;
  const created = await apiJson(`${url}/api/projects`, {
    method: "POST",
    body: JSON.stringify({ name: projectName || projectId, repo }),
  });
  projectIds.add(created.project.id);
  console.log(`✓ 已自动创建项目：${created.project.name} (${created.project.id})`);
  return created.project.id;
}

let okArt = 0;
for (const a of artifacts) {
  try {
    const pid = await ensureProject(a.projectId, a.projectName);
    const res = await apiJson(`${url}/api/artifacts/import-path`, {
      method: "POST",
      body: JSON.stringify({
        sourcePath: a.sourcePath,
        projectId: pid,
        folder: a.folder || "snapshots",
        title: a.title || "",
        version: a.version || "",
        stage: a.stage || "iterating",
        defaultHash: a.defaultHash || "",
        tags: a.tags || [],
        description: a.description || "",
      }),
    });
    okArt++;
    console.log(`✓ HTML 入库：${res.artifact.title} (${res.artifact.version}) -> ${res.artifact.localUrl}`);
  } catch (err) {
    console.error(`✗ HTML 导入失败 (${a.sourcePath}): ${err.message}`);
  }
}

let okSvc = 0;
for (const s of services) {
  try {
    const pid = await ensureProject(s.projectId, s.projectName, s.cwd);
    const res = await apiJson(`${url}/api/services`, {
      method: "POST",
      body: JSON.stringify({
        projectId: pid,
        name: s.name,
        port: Number(s.port),
        path: s.path || "/",
        stack: s.stack || "本地服务",
        cwd: s.cwd,
        steps: s.steps?.length ? s.steps : [{ title: "启动命令", cmd: s.cmd || "pnpm dev" }],
        notes: s.notes || "",
      }),
    });
    okSvc++;
    console.log(`✓ 服务纳管：${res.service.name} (:${res.service.port})`);
  } catch (err) {
    console.error(`✗ 服务纳管失败 (${s.name}): ${err.message}`);
  }
}

console.log(`\n完成：成功入库 ${okArt}/${artifacts.length} 份 HTML，纳管 ${okSvc}/${services.length} 个本地服务。`);
