#!/usr/bin/env node
/**
 * Cross-platform test runner for @myon/server.
 * Recursively discovers all `src/**\/*.test.ts` files (including top-level
 * `src/*.test.ts` that POSIX `/bin/sh` skips with `src/**\/*.test.ts`) and runs
 * them directly through Node + tsx CLI without shell glob expansion.
 */
import { spawnSync } from "node:child_process";
import { existsSync, readdirSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, "..");
const serverDir = path.join(repoRoot, "packages", "server");
const srcDir = path.join(serverDir, "src");

function collectTestFiles(dir, out = []) {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      if (entry.name === "node_modules" || entry.name === "dist") continue;
      collectTestFiles(full, out);
    } else if (entry.isFile() && entry.name.endsWith(".test.ts")) {
      out.push(path.relative(serverDir, full).split(path.sep).join("/"));
    }
  }
  return out;
}

function resolveTsxCli() {
  const requireFromServer = createRequire(path.join(serverDir, "package.json"));
  try {
    return requireFromServer.resolve("tsx/cli");
  } catch {
    const pkgPath = requireFromServer.resolve("tsx/package.json");
    return path.join(path.dirname(pkgPath), "dist", "cli.mjs");
  }
}

// Consume option values before looking for positional test paths. Unknown
// flags are forwarded unchanged to Node/tsx for validation.
export function hasExplicitTargets(args) {
  const { positionals } = parseArgs({
    args,
    strict: false,
    options: {
      ...Object.fromEntries([
        "test-name-pattern", "test-skip-pattern", "test-reporter", "test-reporter-destination",
        "test-timeout", "test-concurrency", "test-shard", "test-coverage-include", "test-coverage-exclude",
        "test-coverage-lines", "test-coverage-functions", "test-coverage-branches", "test-rerun-failures",
        "test-isolation", "import", "loader", "env-file", "tsconfig",
      ].map((name) => [name, { type: "string", multiple: true }])),
      require: { type: "string", short: "r", multiple: true },
    },
  });
  return positionals.some((arg) => /\.[cm]?[jt]s$/.test(arg) || existsSync(path.resolve(serverDir, arg)));
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const extraArgs = process.argv.slice(2);
  const explicit = hasExplicitTargets(extraArgs);
  const discovered = explicit ? [] : collectTestFiles(srcDir).sort((a, b) => a.localeCompare(b, "en"));
  if (!explicit && discovered.length === 0) {
    console.error(`[myon] No server test files found under ${srcDir}`);
    process.exit(1);
  }

  const tsxCli = resolveTsxCli();
  const args = [tsxCli, "--test", ...extraArgs, ...discovered];

  const result = spawnSync(process.execPath, args, {
    cwd: serverDir,
    stdio: "inherit",
  });

  if (result.error) {
    console.error(`[myon] Failed to launch server tests: ${result.error.message}`);
    process.exit(1);
  }

  if (result.signal) {
    process.kill(process.pid, result.signal);
  }

  process.exit(result.status ?? 1);
}
