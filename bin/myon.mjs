#!/usr/bin/env node
import { spawn } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(__dirname, "..");
const serverEntry = path.join(root, "packages/server/dist/index.js");

function readPackageVersion() {
  const pkgPath = path.join(root, "package.json");
  try {
    const pkg = JSON.parse(readFileSync(pkgPath, "utf8"));
    return typeof pkg.version === "string" && pkg.version ? pkg.version : "0.0.0";
  } catch {
    return "0.0.0";
  }
}

function formatHelp() {
  return [
    "Myon — Local-first UI exploration workbench & dev service control tower",
    "",
    "Usage:",
    "  myon [options]",
    "  myon install-skill [--copy]",
    "",
    "Commands:",
    "  install-skill               Install the built-in AI Agent Skill into local agent directories",
    "",
    "Options:",
    "  -p, --port <number>         Main server port (1-65535, default: MYON_PORT or 4820)",
    "      --preview-port <number> Isolated preview server port (1-65535, default: port + 1)",
    "      --vault <dir>           Override Vault directory (MYON_VAULT_DIR)",
    "      --open                  Open Myon in the default browser on startup (default)",
    "      --no-open               Do not open a browser automatically (MYON_AUTO_OPEN=0)",
    "      --auto-port             Automatically shift to the next free port pair on conflict",
    "  -v, --version               Show Myon version and exit",
    "  -h, --help                  Show this help message and exit",
    "",
    "Environment Variables:",
    "  MYON_PORT                   Default main server port (default: 4820; 0 for ephemeral)",
    "  MYON_PREVIEW_PORT           Default isolated preview server port (default: port + 1)",
    "  MYON_VAULT_DIR              Default Vault directory (default: ~/MyonVault)",
    "  MYON_AUTO_OPEN              Set to 0 to disable auto-opening the browser",
    "  MYON_AUTO_PORT              Set to 1 to automatically resolve port conflicts",
    "",
    "Examples:",
    "  myon",
    "  myon install-skill",
    "  myon --port 4900 --no-open",
    "  myon --auto-port",
    "  myon --vault ~/Projects/MyonVault --preview-port 4950",
    "",
  ].join("\n");
}

function formatInstallSkillHelp() {
  return [
    "Install the built-in Myon AI Agent Skill into detected local agent directories",
    "(Claude Code, Codex, Cursor, Antigravity, OpenCode, ~/.agents).",
    "",
    "Usage:",
    "  myon install-skill [options]",
    "",
    "Options:",
    "      --copy                  Install as a managed copy instead of a symlink",
    "                              (automatically enabled when run from an npx cache)",
    "  -h, --help                  Show this help message and exit",
    "",
  ].join("\n");
}

function parseStrictPort(raw, label, allowZero = false) {
  const trimmed = String(raw ?? "").trim();
  if (!/^\d+$/.test(trimmed)) {
    throw new Error(
      `Invalid ${label} value "${raw}". Expected an integer port between ${allowZero ? 0 : 1} and 65535.`
    );
  }
  const port = Number(trimmed);
  const min = allowZero ? 0 : 1;
  if (!Number.isInteger(port) || port < min || port > 65535) {
    throw new Error(
      `Invalid ${label} value "${raw}". Port must be between ${min} and 65535.`
    );
  }
  return port;
}

function expandHomePath(rawPath) {
  if (rawPath === "~") return os.homedir();
  if (rawPath.startsWith("~/") || rawPath.startsWith("~\\")) {
    return path.join(os.homedir(), rawPath.slice(2));
  }
  return rawPath;
}

if (process.argv[2] === "install-skill") {
  let subParsed;
  try {
    subParsed = parseArgs({
      args: process.argv.slice(3),
      options: {
        copy: { type: "boolean" },
        help: { type: "boolean", short: "h" },
      },
      allowPositionals: false,
      strict: true,
    });
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    console.error(`Error: ${message}`);
    console.error('Run "myon install-skill --help" for usage information.');
    process.exit(1);
  }

  if (subParsed.values.help) {
    process.stdout.write(formatInstallSkillHelp());
    process.exit(0);
  }

  const { installSkills } = await import("./install-skill.mjs");
  const outcome = installSkills({
    preferCopy: subParsed.values.copy ? true : undefined,
  });
  process.exit(outcome.error || outcome.results.some((r) => r.status === "failed") ? 1 : 0);
}

let parsed;
try {
  parsed = parseArgs({
    args: process.argv.slice(2),
    options: {
      port: { type: "string", short: "p" },
      "preview-port": { type: "string" },
      vault: { type: "string" },
      open: { type: "boolean" },
      "no-open": { type: "boolean" },
      "auto-port": { type: "boolean" },
      version: { type: "boolean", short: "v" },
      help: { type: "boolean", short: "h" },
    },
    allowPositionals: false,
    strict: true,
    tokens: true,
  });
} catch (err) {
  const message = err instanceof Error ? err.message : String(err);
  console.error(`Error: ${message}`);
  console.error('Run "myon --help" for usage information.');
  process.exit(1);
}

const { values, tokens } = parsed;

if (values.help) {
  process.stdout.write(formatHelp());
  process.exit(0);
}

if (values.version) {
  console.log(`myon v${readPackageVersion()}`);
  process.exit(0);
}

const env = { ...process.env };

try {
  let effectivePort;
  if (values.port !== undefined) {
    effectivePort = parseStrictPort(values.port, "--port", false);
    env.MYON_PORT = String(effectivePort);
  } else if (process.env.MYON_PORT !== undefined && process.env.MYON_PORT.trim() !== "") {
    effectivePort = parseStrictPort(process.env.MYON_PORT, "MYON_PORT", true);
    env.MYON_PORT = String(effectivePort);
  } else {
    effectivePort = 4820;
    env.MYON_PORT = "4820";
  }

  let effectivePreviewPort;
  if (values["preview-port"] !== undefined) {
    effectivePreviewPort = parseStrictPort(values["preview-port"], "--preview-port", false);
    env.MYON_PREVIEW_PORT = String(effectivePreviewPort);
  } else if (
    process.env.MYON_PREVIEW_PORT !== undefined &&
    process.env.MYON_PREVIEW_PORT.trim() !== ""
  ) {
    effectivePreviewPort = parseStrictPort(process.env.MYON_PREVIEW_PORT, "MYON_PREVIEW_PORT", true);
    env.MYON_PREVIEW_PORT = String(effectivePreviewPort);
  }

  if (values["auto-port"]) env.MYON_AUTO_PORT = "1";
  if (
    env.MYON_AUTO_PORT !== "1" &&
    effectivePort > 0 &&
    effectivePreviewPort !== undefined &&
    effectivePreviewPort > 0 &&
    effectivePort === effectivePreviewPort
  ) {
    throw new Error(
      `--port and --preview-port must be different (both resolved to ${effectivePort}).`
    );
  }

  if (effectivePort === 65535 && effectivePreviewPort === undefined) {
    throw new Error(
      "Cannot derive default --preview-port from --port 65535. Specify --preview-port <number> or use a lower port."
    );
  }

  if (values.vault !== undefined) {
    const trimmedVault = values.vault.trim();
    if (!trimmedVault) {
      throw new Error("Invalid --vault value. Expected a non-empty directory path.");
    }
    env.MYON_VAULT_DIR = path.resolve(expandHomePath(trimmedVault));
  }

  // Respect last flag if both --open and --no-open are supplied; default to "1" unless MYON_AUTO_OPEN is already set
  let autoOpen = process.env.MYON_AUTO_OPEN ?? "1";
  for (const token of tokens) {
    if (token.kind === "option" && token.name === "open") {
      autoOpen = "1";
    } else if (token.kind === "option" && token.name === "no-open") {
      autoOpen = "0";
    }
  }
  env.MYON_AUTO_OPEN = autoOpen;
} catch (err) {
  const message = err instanceof Error ? err.message : String(err);
  console.error(`Error: ${message}`);
  console.error('Run "myon --help" for usage information.');
  process.exit(1);
}

if (!existsSync(serverEntry)) {
  console.error("Myon has not been built yet. Run `npm run build` first.");
  process.exit(1);
}

const child = spawn(process.execPath, [serverEntry], {
  stdio: "inherit",
  env,
});

let forwardedSignal = null;

function forwardSignal(signal) {
  forwardedSignal = signal;
  if (!child.killed && child.exitCode === null) {
    try {
      child.kill(signal);
    } catch {
      // Child already exited
    }
  }
}

process.on("SIGINT", () => forwardSignal("SIGINT"));
process.on("SIGTERM", () => forwardSignal("SIGTERM"));

child.on("error", (err) => {
  console.error(`Failed to start Myon server: ${err.message}`);
  process.exit(1);
});

child.on("exit", (code, signal) => {
  if (code !== null) {
    process.exit(code);
  }
  if (signal && forwardedSignal) {
    process.exit(0);
  }
  process.exit(1);
});
