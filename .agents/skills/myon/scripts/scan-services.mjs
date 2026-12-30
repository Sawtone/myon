#!/usr/bin/env node
/**
 * Myon Skill Helper — Smart Local Services & Live Port Scanner
 *
 * Combines two signals:
 *   1. Currently listening local TCP ports via `lsof`, `ss` or `netstat` (LIVE_UNMANAGED)
 *   2. Offline project workspaces under target dirs inspecting package.json / vite.config /
 *      justfile / .env / pyproject.toml (PROJECT_DEV)
 *
 * Cross-checks ~/MyonVault/manifest.json so already-registered services are skipped cleanly.
 *
 * Usage:
 *   node scan-services.mjs [dir1] [dir2 ...] [--vault ~/MyonVault] [--json]
 */

import { execFileSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync, readlinkSync, statSync } from "node:fs";
import os from "node:os";
import path from "node:path";

const IGNORE_PROC_PATTERNS = [
  /^ControlCenter/i,
  /^controlce/i,
  /^rapportd$/i,
  /^AirPlay/i,
  /^mDNSResponder/i,
  /^sharingd$/i,
  /^ARDAgent$/i,
  /^loginwindow$/i,
  /^identityservicesd$/i,
  /^WiFiAgent$/i,
  /^bluetoothd$/i,
  /^WeChat/i,
  /^企业微信/,
  /^Code Helper/i,
  /^Cursor Helper/i,
  /^Obsidian/i,
  /^Antigravity/i,
  /^language_server/i,
  /^esbuild$/i,
  /^adb$/i,
  /^(?:System|svchost|services|lsass|wininit|spoolsv|SearchHost|MsMpEng|smss|csrss|winlogon|lsm|dwm|WmiPrvSE|SearchIndexer|SecurityHealthService)(?:\.exe)?$/i,
];

function isDesktopNoise(proc, port) {
  if (port >= 49152) return true; // Ephemeral / IDE IPC port range
  return IGNORE_PROC_PATTERNS.some((re) => re.test(proc));
}

function parseArgs(argv) {
  const dirs = [];
  let vaultDir = process.env.MYON_VAULT_DIR || path.join(os.homedir(), "MyonVault");
  let json = false;
  let scanShell = false;
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--json") json = true;
    else if (a === "--scan-shell") scanShell = true;
    else if (a === "--vault" && argv[i + 1]) vaultDir = argv[++i];
    else if (!a.startsWith("-")) dirs.push(a.replace(/^~/, os.homedir()));
  }
  if (!dirs.length) {
    const devDir = path.join(os.homedir(), "dev");
    dirs.push(existsSync(devDir) ? devDir : process.cwd());
  }
  return { dirs: dirs.map((d) => path.resolve(d)), vaultDir: path.resolve(vaultDir), json, scanShell };
}

function loadManaged(vaultDir) {
  const mp = path.join(vaultDir, "manifest.json");
  const managedPorts = new Set([4820]);
  const managedCwds = new Set();
  if (!existsSync(mp)) return { managedPorts, managedCwds };
  try {
    const m = JSON.parse(readFileSync(mp, "utf-8"));
    for (const s of m.services || []) {
      managedPorts.add(s.port);
      if (s.cwd) managedCwds.add(path.resolve(s.cwd));
    }
  } catch {
    // Ignore
  }
  return { managedPorts, managedCwds };
}

function run(file, args, timeout = 3000) {
  return execFileSync(file, args, {
    encoding: "utf-8",
    stdio: ["ignore", "pipe", "ignore"],
    windowsHide: true,
    maxBuffer: 8 * 1024 * 1024,
    timeout,
  });
}

function runLsof(args, timeout) {
  try {
    return run("lsof", args, timeout);
  } catch (err) {
    // A partial batch can contain valid results despite an exit status of 1.
    return err.stdout?.toString() || "";
  }
}

function scanLsof(add) {
  const out = runLsof(["-nP", "-iTCP", "-sTCP:LISTEN", "-F", "pcn"]);
  let pid = 0;
  let proc = "";
  for (const line of out.split("\n")) {
    if (line[0] === "p") pid = Number.parseInt(line.slice(1), 10) || 0;
    else if (line[0] === "c") proc = line.slice(1);
    else if (line[0] === "n" && pid > 0) {
      const m = line.match(/:(\d+)$/);
      if (m) add(Number(m[1]), pid, proc);
    }
  }
}

function scanLinux(add) {
  const out = run("ss", ["-tlnpH"]);
  for (const line of out.split("\n")) {
    const m = line.trim().match(/^(?:tcp\s+)?LISTEN\s+\d+\s+\d+\s+\S+:(\d+)\s+\S+\s+(.*)$/);
    if (!m) continue;
    const owner = m[2].match(/\("((?:\\.|[^"\\])*)",pid=(\d+)[,)]/);
    if (owner) add(Number(m[1]), Number(owner[2]), owner[1].replace(/\\(.)/g, "$1"));
  }
}

function scanWindows(add) {
  const out = run("netstat", ["-ano", "-p", "TCP"]);
  for (const line of out.split("\n")) {
    // A wildcard peer with port zero also works for localized LISTENING states.
    const m = line.trim().match(/^TCP\s+\S+:(\d+)\s+(?:0\.0\.0\.0|\[::\]):0\s+(.+?)\s+(\d+)$/i);
    if (!m || /^(?:BOUND|CLOSED|ESTABLISHED|.*_WAIT\d*|CLOSING|LAST_ACK|SYN_\w+)$/i.test(m[2])) continue;
    const pid = Number(m[3]);
    if (pid > 4 && pid <= 0xffffffff) add(Number(m[1]), pid, "unknown");
  }
}

function resolveWindowsProcesses(entries) {
  const fields = "ProcessId,Name,CommandLine";
  const query = [
    "[Console]::OutputEncoding = [System.Text.UTF8Encoding]::new($false)",
    "Get-CimInstance -ClassName Win32_Process -Property " + fields +
      " | Select-Object " + fields + " | ConvertTo-Json -Compress",
  ].join("; ");
  try {
    const out = run("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command", query], 4000);
    const json = JSON.parse(out.trim());
    const byPid = new Map();
    for (const row of Array.isArray(json) ? json : [json]) {
      if (row?.ProcessId) byPid.set(Number(row.ProcessId), row);
    }
    for (const entry of entries) {
      const row = byPid.get(entry.pid);
      if (typeof row?.Name === "string" && row.Name.trim()) entry.processName = row.Name.trim();
      entry.command = typeof row?.CommandLine === "string" && row.CommandLine.trim() || entry.processName;
    }
  } catch {
    // Keep netstat results when PowerShell or CIM is unavailable.
  }
  return entries.filter((entry) => !isDesktopNoise(entry.processName, entry.port));
}

function scanLivePorts(managedPorts) {
  const byPort = new Map();
  function add(port, pid, proc) {
    if (pid <= 0 || port < 1024 || managedPorts.has(port) || isDesktopNoise(proc, port) || byPort.has(port)) return;
    byPort.set(port, { port, pid, processName: proc, cwd: "", command: proc });
  }

  let useProc = false;
  try {
    if (process.platform === "win32") {
      scanWindows(add);
    } else if (process.platform === "linux") {
      try {
        scanLinux(add);
        useProc = true;
      } catch {
        scanLsof(add);
      }
    } else {
      scanLsof(add);
    }
  } catch {
    return [];
  }

  const entries = [...byPort.values()].sort((a, b) => a.port - b.port);
  if (!entries.length) return entries;
  if (process.platform === "win32") return resolveWindowsProcesses(entries);

  const pids = new Set(entries.map((e) => e.pid));
  const cwdMap = new Map();
  if (useProc) {
    for (const pid of pids) {
      try {
        cwdMap.set(pid, readlinkSync("/proc/" + pid + "/cwd").replace(/ \(deleted\)$/, ""));
      } catch {
        // The process may have exited or belong to another user.
      }
    }
  } else {
    try {
      const out = runLsof(["-a", "-d", "cwd", "-Fn", "-p", [...pids].join(",")], 2500);
      let pid = 0;
      for (const line of out.split("\n")) {
        if (line[0] === "p") pid = Number.parseInt(line.slice(1), 10) || 0;
        else if (line[0] === "n" && pid > 0) {
          const val = line.slice(1);
          if (val.startsWith("/") && !val.includes("info error:")) cwdMap.set(pid, val);
        }
      }
    } catch {
      // Best-effort
    }
  }
  for (const e of entries) e.cwd = cwdMap.get(e.pid) || "";
  return entries;
}

function inferPortFromText(text) {
  const m =
    text.match(/(?:--port|-p)\s+(\d{4,5})/) ||
    text.match(/\bPORT\s*=\s*(\d{4,5})/) ||
    text.match(/port\s*:\s*(\d{4,5})/) ||
    text.match(/127\.0\.0\.1:(\d{4,5})/) ||
    text.match(/localhost:(\d{4,5})/);
  return m ? Number.parseInt(m[1], 10) : null;
}

function readOptionalConfig(file) {
  try {
    return readFileSync(file, "utf-8");
  } catch {
    return "";
  }
}

function inspectProjectDir(dirPath, managedCwds) {
  if (managedCwds.has(path.resolve(dirPath))) return null;
  const name = path.basename(dirPath);
  const pkgPath = path.join(dirPath, "package.json");
  const justPath = path.join(dirPath, "justfile");
  const pyPath = path.join(dirPath, "pyproject.toml");

  let stack = "";
  let cmd = "";
  let port = null;

  if (existsSync(pkgPath)) {
    try {
      const pkg = JSON.parse(readFileSync(pkgPath, "utf-8"));
      const scripts = pkg.scripts || {};
      const devScript = scripts.dev || scripts.start || scripts.serve;
      if (!devScript) return null;

      const runner = existsSync(path.join(dirPath, "pnpm-lock.yaml"))
        ? "pnpm"
        : existsSync(path.join(dirPath, "bun.lockb"))
        ? "bun"
        : "npm run";
      cmd = scripts.dev ? `${runner} dev` : scripts.start ? `${runner} start` : `${runner} serve`;

      const deps = { ...(pkg.dependencies || {}), ...(pkg.devDependencies || {}) };
      if (deps.astro) { stack = "Astro"; port = 4321; }
      else if (deps.next) { stack = "Next.js"; port = 3000; }
      else if (deps.vite) { stack = "Vite"; port = 5173; }
      else if (deps.hono) { stack = "Hono"; port = 3000; }
      else { stack = "Node.js"; port = 3000; }

      const explicitPort = inferPortFromText(devScript);
      if (explicitPort) port = explicitPort;

      for (const cfg of ["vite.config.ts", "vite.config.js", "astro.config.mjs", ".env.local", ".env"]) {
        const p = path.join(dirPath, cfg);
        if (existsSync(p)) {
          const found = inferPortFromText(readOptionalConfig(p));
          if (found) { port = found; break; }
        }
      }
    } catch {
      return null;
    }
  } else if (existsSync(justPath)) {
    const content = readOptionalConfig(justPath);
    if (/^dev:/m.test(content)) {
      stack = "Just";
      cmd = "just dev";
      port = inferPortFromText(content) || 5173;
    } else return null;
  } else if (existsSync(pyPath)) {
    const content = readOptionalConfig(pyPath);
    if (/fastapi|uvicorn|flask|django/i.test(content)) {
      stack = "Python";
      cmd = /uvicorn|fastapi/i.test(content) ? "uvicorn main:app --reload" : "python3 app.py";
      port = inferPortFromText(content) || 8000;
    } else return null;
  } else {
    return null;
  }

  return {
    name,
    projectId: name.toLowerCase().replace(/[^a-z0-9-_]+/g, "-"),
    cwd: dirPath,
    stack,
    port,
    cmd,
  };
}

function scanShellShortcuts() {
  if (process.platform === "win32") return [];
  const found = [];
  const rcFiles = [
    path.join(os.homedir(), ".zshrc"),
    path.join(os.homedir(), ".bashrc"),
    path.join(os.homedir(), ".config/fish/config.fish"),
  ];
  for (const rc of rcFiles) {
    if (!existsSync(rc)) continue;
    try {
      const lines = readFileSync(rc, "utf-8").split("\n");
      for (const raw of lines) {
        const line = raw.trim();
        if (!line || line.startsWith("#")) continue;
        if (/(?:alias|function)\s+/i.test(line) && /(?:dev|serve|start|uvicorn|http\.server|localhost|127\.0\.0\.1|--port|-p\s+\d)/i.test(line)) {
          found.push({ source: path.basename(rc), line });
        }
      }
    } catch {
      // Ignore unreadable shell rc
    }
  }
  return found;
}

const { dirs, vaultDir, json, scanShell } = parseArgs(process.argv.slice(2));
const { managedPorts, managedCwds } = loadManaged(vaultDir);
const liveUnmanaged = scanLivePorts(managedPorts);

const offlineProjects = [];
const seenProjDirs = new Set();

function scanProjectsAtDepth(dirPath, depth) {
  if (depth > 2 || !existsSync(dirPath) || !statSync(dirPath).isDirectory()) return;
  const resolved = path.resolve(dirPath);
  if (seenProjDirs.has(resolved)) return;
  seenProjDirs.add(resolved);

  const found = inspectProjectDir(resolved, managedCwds);
  if (found) {
    offlineProjects.push(found);
    // Stop recursing inside a detected project root unless it's a workspace container like ~/dev/myWork
    if (depth > 0) return;
  }

  let entries;
  try {
    entries = readdirSync(resolved, { withFileTypes: true });
  } catch {
    return;
  }
  for (const entry of entries) {
    if (!entry.isDirectory() || entry.name.startsWith(".") || entry.name === "node_modules" || entry.name === "packages") {
      continue;
    }
    scanProjectsAtDepth(path.join(resolved, entry.name), depth + 1);
  }
}

for (const root of dirs) {
  scanProjectsAtDepth(root, 0);
}

const shellShortcuts = scanShell ? scanShellShortcuts() : [];

if (json) {
  console.log(JSON.stringify({ liveUnmanaged, offlineProjects, shellShortcuts }, null, 2));
} else {
  console.log(`\n# Myon 本地服务扫描报告`);
  console.log(`正在运行但未纳管: ${liveUnmanaged.length} 个 · 离线可纳管项目: ${offlineProjects.length} 个\n`);

  if (liveUnmanaged.length) {
    console.log(`## 正在运行（未纳管）`);
    for (const u of liveUnmanaged) {
      console.log(`- :${u.port}  ${u.processName} (PID ${u.pid})  ${u.cwd || ""}`);
    }
    console.log("");
  }

  if (offlineProjects.length) {
    console.log(`## 发现的本地开发项目`);
    for (const p of offlineProjects) {
      console.log(`- ${p.name} (:${p.port} · ${p.stack})`);
      console.log(`  目录: ${p.cwd}`);
      console.log(`  启动: ${p.cmd}`);
    }
    console.log("");
  }

  if (shellShortcuts.length) {
    console.log(`## Shell 快捷启动别名 (${shellShortcuts.length})`);
    for (const s of shellShortcuts) {
      console.log(`- [${s.source}] ${s.line}`);
    }
    console.log("");
  }
}
