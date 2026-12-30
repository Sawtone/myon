#!/usr/bin/env node
import { existsSync, mkdirSync, readFileSync, renameSync, statSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";

async function register() {
  const args = process.argv.slice(2);
  const index = args.indexOf("--project");
  if (index === -1 || !args[index + 1]) throw new Error("需要 --project <dir>");
  const projectRoot = path.resolve(args[index + 1].replace(/^~(?=\/|$)/, os.homedir()));
  if (!statSync(projectRoot).isDirectory()) throw new Error("项目路径必须是目录");
  const server = process.env.MYON_URL || "http://127.0.0.1:4820";
  try {
    const response = await fetch(server + "/api/registry/register", {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ projectRoot }), signal: AbortSignal.timeout(4000),
    });
    if (response.ok && (await response.json()).ok) {
      console.log("Myon 已登记", projectRoot);
      return;
    }
  } catch {
    // Myon can pick up the registration on its next start.
  }
  const dir = path.join(os.homedir(), ".myon");
  const file = path.join(dir, "registry.json");
  mkdirSync(dir, { recursive: true });
  const registry = existsSync(file) ? JSON.parse(readFileSync(file, "utf8")) : { projects: [] };
  const roots = Array.isArray(registry) ? registry : registry.projects;
  if (!Array.isArray(roots) || !roots.every((root) => typeof root === "string" && path.isAbsolute(root))) {
    throw new Error("无法识别已有注册表，已保留原文件");
  }
  const projects = [...new Set([...roots.map((root) => path.resolve(root)), projectRoot])];
  const tmp = file + "." + process.pid + ".tmp";
  writeFileSync(tmp, JSON.stringify({ projects }, null, 2));
  renameSync(tmp, file);
  console.log("已写入 Myon 离线注册表", projectRoot);
}

register().catch((error) => console.warn("[myon]", error.message));
