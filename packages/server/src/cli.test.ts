import test from "node:test";
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import {
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  renameSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import {
  findAvailablePortPair,
  formatPortConflictMessage,
  probePortAvailable,
} from "./index.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, "../../..");
const cliEntry = path.join(repoRoot, "bin/myon.mjs");
const installSkillEntry = path.join(repoRoot, "bin/install-skill.mjs");
const serverSrcEntry = path.join(repoRoot, "packages/server/src/index.ts");

function runCli(args: string[], envOverrides: Record<string, string | undefined> = {}) {
  const env: NodeJS.ProcessEnv = { ...process.env };
  delete env.MYON_PORT;
  delete env.MYON_PREVIEW_PORT;
  delete env.MYON_VAULT_DIR;
  delete env.MYON_AUTO_OPEN;
  delete env.MYON_AUTO_PORT;
  for (const [key, val] of Object.entries(envOverrides)) {
    if (val === undefined) delete env[key];
    else env[key] = val;
  }
  return spawnSync(process.execPath, [cliEntry, ...args], {
    cwd: repoRoot,
    encoding: "utf8",
    env,
  });
}

function occupyPort(port = 0, host = "127.0.0.1"): Promise<{ server: net.Server; port: number }> {
  return new Promise((resolve, reject) => {
    const server = net.createServer();
    server.once("error", reject);
    server.listen({ host, port, exclusive: true }, () => {
      const addr = server.address();
      if (!addr || typeof addr === "string") {
        server.close(() => reject(new Error("Unexpected socket address")));
        return;
      }
      resolve({ server, port: addr.port });
    });
  });
}

function closeNetServer(server: net.Server): Promise<void> {
  return new Promise((resolve) => {
    server.close(() => resolve());
  });
}

async function spawnServerAndWaitForReady(
  envOverrides: Record<string, string>
): Promise<{
  child: ReturnType<typeof spawn>;
  mainUrl: string;
  previewUrl: string;
  stdout: string;
  stderr: string;
}> {
  const child = spawn(process.execPath, [...process.execArgv, serverSrcEntry], {
    cwd: repoRoot,
    env: {
      ...process.env,
      MYON_AUTO_OPEN: "0",
      MYON_REGISTRY_PATH: "",
      MYON_WATCH_ROOTS: "",
      ...envOverrides,
    },
    stdio: ["ignore", "pipe", "pipe"],
  });

  let stdout = "";
  let stderr = "";

  return await new Promise((resolve, reject) => {
    const timeout = setTimeout(() => {
      child.kill("SIGKILL");
      reject(new Error(`Server did not become ready in time.\nstdout:\n${stdout}\nstderr:\n${stderr}`));
    }, 10_000);

    const checkReady = () => {
      const mainMatch = stdout.match(/Myon is ready at (http:\/\/127\.0\.0\.1:\d+)/);
      const previewMatch = stdout.match(/Preview origin: (http:\/\/127\.0\.0\.1:\d+)/);
      if (mainMatch && previewMatch && /Vault directory: .+\n/.test(stdout)) {
        clearTimeout(timeout);
        resolve({
          child,
          mainUrl: mainMatch[1],
          previewUrl: previewMatch[1],
          stdout,
          stderr,
        });
      }
    };

    child.stdout?.on("data", (chunk: Buffer) => {
      stdout += chunk.toString("utf8");
      checkReady();
    });
    child.stderr?.on("data", (chunk: Buffer) => {
      stderr += chunk.toString("utf8");
    });
    child.once("exit", (code) => {
      clearTimeout(timeout);
      reject(new Error(`Server exited early with code ${code}.\nstdout:\n${stdout}\nstderr:\n${stderr}`));
    });
  });
}

function waitForExit(child: ReturnType<typeof spawn>, timeoutMs = 5_000): Promise<{ code: number | null; signal: NodeJS.Signals | null }> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      child.kill("SIGKILL");
      reject(new Error("Child process did not exit within timeout"));
    }, timeoutMs);
    child.once("exit", (code, signal) => {
      clearTimeout(timer);
      resolve({ code, signal });
    });
  });
}

test("CLI --help prints all supported options and exits 0", () => {
  for (const flag of ["--help", "-h"]) {
    const res = runCli([flag]);
    assert.equal(res.status, 0, `${flag} should exit 0, stderr=${res.stderr}`);
    assert.match(res.stdout, /-p,\s+--port/);
    assert.match(res.stdout, /--preview-port/);
    assert.match(res.stdout, /--vault/);
    assert.match(res.stdout, /--open/);
    assert.match(res.stdout, /--no-open/);
    assert.match(res.stdout, /--auto-port/);
    assert.match(res.stdout, /-v,\s+--version/);
    assert.match(res.stdout, /-h,\s+--help/);
    assert.match(res.stdout, /MYON_PORT/);
    assert.match(res.stdout, /MYON_AUTO_PORT/);
  }
});

test("CLI --version prints version matching root package.json and exits 0", () => {
  const pkg = JSON.parse(readFileSync(path.join(repoRoot, "package.json"), "utf8")) as {
    version: string;
  };
  for (const flag of ["--version", "-v"]) {
    const res = runCli([flag]);
    assert.equal(res.status, 0, `${flag} should exit 0, stderr=${res.stderr}`);
    assert.equal(res.stdout.trim(), `myon v${pkg.version}`);
  }
});

test("CLI rejects invalid port arguments and unknown flags with exit code 1", () => {
  const invalidCases: Array<{ args: string[]; pattern: RegExp }> = [
    { args: ["--port", "abc"], pattern: /Invalid --port/i },
    { args: ["--port", "0"], pattern: /Invalid --port/i },
    { args: ["--port", "70000"], pattern: /Invalid --port/i },
    { args: ["--preview-port", "nope"], pattern: /Invalid --preview-port/i },
    { args: ["--port", "4820", "--preview-port", "4820"], pattern: /must be different/i },
    { args: ["--port", "65535"], pattern: /preview-port/i },
    { args: ["--vault", ""], pattern: /Invalid --vault/i },
    { args: ["--unknown-flag"], pattern: /unknown-flag|Unknown option/i },
  ];

  for (const { args, pattern } of invalidCases) {
    const res = runCli(args);
    assert.notEqual(res.status, 0, `Args ${args.join(" ")} must exit non-zero`);
    assert.equal(res.status, 1);
    assert.match(res.stderr, pattern);
    assert.match(res.stderr, /myon --help/);
  }
});

test("probePortAvailable detects busy vs free TCP ports on 127.0.0.1", async () => {
  assert.equal(await probePortAvailable("127.0.0.1", 0), false);
  assert.equal(await probePortAvailable("127.0.0.1", -1), false);
  assert.equal(await probePortAvailable("127.0.0.1", 65536), false);

  const blocker = await occupyPort(0);
  try {
    assert.equal(await probePortAvailable("127.0.0.1", blocker.port), false);
  } finally {
    await closeNetServer(blocker.server);
  }

  assert.equal(await probePortAvailable("127.0.0.1", blocker.port), true);
});

test("findAvailablePortPair shifts past occupied ports and keeps main/preview distinct (mock probe)", async () => {
  const makeProbe = (busy: number[]) => {
    const busySet = new Set(busy);
    return async (_host: string, port: number) => !busySet.has(port);
  };

  // Both free -> no shift
  const freePair = await findAvailablePortPair("127.0.0.1", 4820, undefined, {
    probe: makeProbe([]),
  });
  assert.deepEqual(freePair, { mainPort: 4820, previewPort: 4821, shifted: false });

  // Both 4820 and 4821 busy -> shifts cleanly to 4822 / 4823
  const bothBusy = await findAvailablePortPair("127.0.0.1", 4820, undefined, {
    probe: makeProbe([4820, 4821]),
  });
  assert.deepEqual(bothBusy, { mainPort: 4822, previewPort: 4823, shifted: true });

  // Only preview port 4821 busy -> keeps 4820 and advances preview to 4822
  const previewBusy = await findAvailablePortPair("127.0.0.1", 4820, undefined, {
    probe: makeProbe([4821]),
  });
  assert.deepEqual(previewBusy, { mainPort: 4820, previewPort: 4822, shifted: true });
  assert.notEqual(previewBusy.mainPort, previewBusy.previewPort);

  // Explicit preview port 4821 is free while 4820 is busy -> keeps 4821 and skips it for main
  const explicitPreviewCollision = await findAvailablePortPair("127.0.0.1", 4820, 4821, {
    probe: makeProbe([4820]),
  });
  assert.deepEqual(explicitPreviewCollision, { mainPort: 4822, previewPort: 4821, shifted: true });
  assert.notEqual(explicitPreviewCollision.mainPort, explicitPreviewCollision.previewPort);

  // Explicit preview port busy -> shifts preview without colliding with main
  const explicitPreviewBusy = await findAvailablePortPair("127.0.0.1", 4820, 5000, {
    probe: makeProbe([5000, 5001]),
  });
  assert.deepEqual(explicitPreviewBusy, { mainPort: 4820, previewPort: 5002, shifted: true });

  // Exhausted attempts -> null
  const exhausted = await findAvailablePortPair("127.0.0.1", 4820, undefined, {
    maxAttempts: 5,
    probe: async () => false,
  });
  assert.equal(exhausted, null);
});

test("findAvailablePortPair resolves conflict against a real occupied socket", async () => {
  const blocker = await occupyPort(0);
  try {
    const pair = await findAvailablePortPair("127.0.0.1", blocker.port);
    assert.ok(pair, "Expected to find a free port pair");
    assert.equal(pair.shifted, true);
    assert.notEqual(pair.mainPort, blocker.port);
    assert.notEqual(pair.previewPort, blocker.port);
    assert.notEqual(pair.mainPort, pair.previewPort);
  } finally {
    await closeNetServer(blocker.server);
  }
});

test("formatPortConflictMessage produces clear guidance without stack traces", () => {
  const msg = formatPortConflictMessage({
    host: "127.0.0.1",
    mainPort: 4820,
    previewPort: 4821,
    mainBusy: true,
    previewBusy: false,
  });
  assert.match(msg, /Port 4820 \(main server\) is already in use/);
  assert.match(msg, /myon --port 4822/);
  assert.match(msg, /myon --auto-port/);
});

test("server exits with code 1 and friendly guidance on port conflict when MYON_AUTO_PORT is off", async () => {
  const blocker = await occupyPort(0);
  const tmpVault = mkdtempSync(path.join(os.tmpdir(), "myon-t21-conflict-"));
  try {
    const res = spawnSync(process.execPath, [...process.execArgv, serverSrcEntry], {
      cwd: repoRoot,
      encoding: "utf8",
      env: {
        ...process.env,
        MYON_PORT: String(blocker.port),
        MYON_AUTO_PORT: "0",
        MYON_AUTO_OPEN: "0",
        MYON_VAULT_DIR: tmpVault,
        MYON_REGISTRY_PATH: "",
        MYON_WATCH_ROOTS: "",
      },
      timeout: 10_000,
    });

    assert.equal(res.status, 1, `Expected exit 1, got ${res.status}\nstderr:\n${res.stderr}`);
    assert.match(res.stderr, new RegExp(`Ports? ${blocker.port}\\b`));
    assert.match(res.stderr, /myon --port /);
    assert.match(res.stderr, /myon --auto-port/);
    assert.doesNotMatch(res.stderr, /at Server\.setupListenHandle/);
  } finally {
    await closeNetServer(blocker.server);
    rmSync(tmpVault, { recursive: true, force: true });
  }
});

test("server heals port conflict with MYON_AUTO_PORT=1, isolates preview origin, and exits cleanly", async () => {
  const blocker = await occupyPort(0);
  const tmpVault = mkdtempSync(path.join(os.tmpdir(), "myon-t21-autoport-"));
  try {
    const running = await spawnServerAndWaitForReady({
      MYON_PORT: String(blocker.port),
      MYON_AUTO_PORT: "1",
      MYON_VAULT_DIR: tmpVault,
    });

    try {
      const mainPort = Number(new URL(running.mainUrl).port);
      const previewPort = Number(new URL(running.previewUrl).port);

      assert.notEqual(mainPort, blocker.port);
      assert.notEqual(previewPort, blocker.port);
      assert.notEqual(mainPort, previewPort);
      assert.match(running.stdout, /Vault directory:/);

      const stateRes = await fetch(`${running.mainUrl}/api/state`);
      assert.equal(stateRes.status, 200);
      const state = (await stateRes.json()) as { previewOrigin: string };
      assert.equal(state.previewOrigin, running.previewUrl);

      // Dual-port isolation: preview server must NOT expose /api/*
      const previewApiRes = await fetch(`${running.previewUrl}/api/state`);
      assert.equal(previewApiRes.status, 404);
    } finally {
      running.child.kill("SIGTERM");
      const exit = await waitForExit(running.child);
      if (process.platform === "win32") {
        assert.ok(exit.code === 0 || exit.signal !== null);
      } else {
        assert.equal(exit.code, 0);
      }
    }
  } finally {
    await closeNetServer(blocker.server);
    rmSync(tmpVault, { recursive: true, force: true });
  }
});

test("server preserves MYON_PORT=0 ephemeral dual-port mode and graceful SIGINT shutdown", async () => {
  const tmpVault = mkdtempSync(path.join(os.tmpdir(), "myon-t21-ephemeral-"));
  try {
    const running = await spawnServerAndWaitForReady({
      MYON_PORT: "0",
      MYON_VAULT_DIR: tmpVault,
    });

    try {
      const mainPort = Number(new URL(running.mainUrl).port);
      const previewPort = Number(new URL(running.previewUrl).port);
      assert.ok(mainPort > 0);
      assert.ok(previewPort > 0);
      assert.notEqual(mainPort, previewPort);

      const stateRes = await fetch(`${running.mainUrl}/api/state`);
      assert.equal(stateRes.status, 200);
      const state = (await stateRes.json()) as { previewOrigin: string };
      assert.equal(state.previewOrigin, running.previewUrl);

      const previewApiRes = await fetch(`${running.previewUrl}/api/state`);
      assert.equal(previewApiRes.status, 404);
    } finally {
      running.child.kill("SIGINT");
      const exit = await waitForExit(running.child);
      if (process.platform === "win32") {
        assert.ok(exit.code === 0 || exit.signal !== null);
      } else {
        assert.equal(exit.code, 0);
      }
    }
  } finally {
    rmSync(tmpVault, { recursive: true, force: true });
  }
});

test("install-skill.mjs supports Windows symlink -> junction -> cpSync fallback and protects custom dirs", async () => {
  type InstallSkillModule = {
    installSkillLink: (
      source: string,
      dest: string,
      options?: { platform?: string; fsOps?: Record<string, unknown> }
    ) => { status: string; method: string; dest: string };
  };

  const mod = (await import(pathToFileURL(installSkillEntry).href)) as InstallSkillModule;
  const tmpRoot = mkdtempSync(path.join(os.tmpdir(), "myon-t21-skill-"));

  try {
    const sourceDir = path.join(tmpRoot, "source-skill");
    mkdirSync(sourceDir, { recursive: true });
    writeFileSync(path.join(sourceDir, "SKILL.md"), "# Myon Skill\n", "utf8");

    // 1. Windows EPERM on "dir" -> falls back to "junction"
    const junctionCalls: string[] = [];
    const destJunction = path.join(tmpRoot, "agent-junction/skills/myon");
    const junctionRes = mod.installSkillLink(sourceDir, destJunction, {
      platform: "win32",
      fsOps: {
        symlinkSync(_src: string, _dst: string, type?: string) {
          junctionCalls.push(String(type));
          if (type === "dir") {
            const err = new Error("operation not permitted") as NodeJS.ErrnoException;
            err.code = "EPERM";
            throw err;
          }
        },
      },
    });
    assert.deepEqual(junctionCalls, ["dir", "junction"]);
    assert.equal(junctionRes.status, "installed");
    assert.equal(junctionRes.method, "junction");

    // 2. Windows EPERM on both "dir" and "junction" -> falls back to real cpSync
    const copyCalls: string[] = [];
    const destCopy = path.join(tmpRoot, "agent-copy/skills/myon");
    const copyRes = mod.installSkillLink(sourceDir, destCopy, {
      platform: "win32",
      fsOps: {
        symlinkSync(_src: string, _dst: string, type?: string) {
          copyCalls.push(String(type));
          const err = new Error("operation not permitted") as NodeJS.ErrnoException;
          err.code = "EPERM";
          throw err;
        },
      },
    });
    assert.deepEqual(copyCalls, ["dir", "junction"]);
    assert.equal(copyRes.status, "installed");
    assert.equal(copyRes.method, "copy");
    assert.equal(existsSync(path.join(destCopy, "SKILL.md")), true);
    assert.equal(readFileSync(path.join(destCopy, "SKILL.md"), "utf8"), "# Myon Skill\n");

    const marker = path.join(destCopy, ".myon-managed-copy");
    assert.ok(lstatSync(marker).isFile());
    writeFileSync(path.join(destCopy, "outdated.md"), "old");
    writeFileSync(path.join(sourceDir, "SKILL.md"), "# New Skill");
    assert.equal(mod.installSkillLink(sourceDir, destCopy).method, "copy");
    assert.equal(readFileSync(path.join(destCopy, "SKILL.md"), "utf8"), "# New Skill");
    assert.equal(existsSync(path.join(destCopy, "outdated.md")), false);
    assert.ok(lstatSync(marker).isFile());

    // A failed replacement must leave the previous working copy intact.
    writeFileSync(path.join(sourceDir, "SKILL.md"), "pending");
    assert.throws(() => mod.installSkillLink(sourceDir, destCopy, {
      fsOps: {
        renameSync(from: string, to: string) {
          if (path.basename(from) === "next") throw new Error("upgrade failed");
          renameSync(from, to);
        },
      },
    }), /upgrade failed/);
    assert.equal(readFileSync(path.join(destCopy, "SKILL.md"), "utf8"), "# New Skill");

    // 3. Existing custom directory is preserved and never overwritten
    const customDest = path.join(tmpRoot, "agent-custom/skills/myon");
    mkdirSync(customDest, { recursive: true });
    writeFileSync(path.join(customDest, "SKILL.md"), "# Custom User Skill\n", "utf8");
    const preservedRes = mod.installSkillLink(sourceDir, customDest);
    assert.equal(preservedRes.status, "preserved");
    assert.equal(readFileSync(path.join(customDest, "SKILL.md"), "utf8"), "# Custom User Skill\n");

    symlinkSync(marker, path.join(customDest, ".myon-managed-copy"), "file");
    assert.equal(mod.installSkillLink(sourceDir, customDest).status, "preserved");

    // 4. Real symlink install + idempotent up-to-date detection on POSIX
    const destLink = path.join(tmpRoot, "agent-symlink/skills/myon");
    const firstInstall = mod.installSkillLink(sourceDir, destLink);
    assert.equal(firstInstall.status, "installed");
    assert.equal(firstInstall.method, "symlink");
    assert.equal(lstatSync(destLink).isSymbolicLink(), true);

    const secondInstall = mod.installSkillLink(sourceDir, destLink);
    assert.equal(secondInstall.status, "up-to-date");

    // 5. Existing symlink pointing elsewhere is preserved
    const otherSource = path.join(tmpRoot, "other-skill");
    mkdirSync(otherSource, { recursive: true });
    const foreignDest = path.join(tmpRoot, "agent-foreign/skills/myon");
    mkdirSync(path.dirname(foreignDest), { recursive: true });
    symlinkSync(otherSource, foreignDest, "dir");
    const foreignRes = mod.installSkillLink(sourceDir, foreignDest);
    assert.equal(foreignRes.status, "preserved");
  } finally {
    rmSync(tmpRoot, { recursive: true, force: true });
  }
});

test("CLI --auto-port accepts identical requested ports and forwards --vault/--no-open and SIGTERM", async (t) => {
  const distEntry = path.join(repoRoot, "packages/server/dist/index.js");
  if (!existsSync(distEntry)) {
    t.skip("packages/server/dist/index.js not built yet");
    return;
  }

  const blocker = await occupyPort(0);
  const tmpVault = mkdtempSync(path.join(os.tmpdir(), "myon-t21-cli-e2e-"));
  try {
    const child = spawn(
      process.execPath,
      [cliEntry, "--port", String(blocker.port), "--preview-port", String(blocker.port), "--auto-port", "--no-open", "--vault", tmpVault],
      {
        cwd: repoRoot,
        env: {
          ...process.env,
          MYON_REGISTRY_PATH: "",
          MYON_WATCH_ROOTS: "",
        },
        stdio: ["ignore", "pipe", "pipe"],
      }
    );

    let stdout = "";
    let stderr = "";

    const ready = await new Promise<{ mainUrl: string; previewUrl: string }>((resolve, reject) => {
      const timer = setTimeout(() => {
        child.kill("SIGKILL");
        reject(new Error(`CLI server timeout.\nstdout:\n${stdout}\nstderr:\n${stderr}`));
      }, 10_000);

      const check = () => {
        const mainMatch = stdout.match(/Myon is ready at (http:\/\/127\.0\.0\.1:\d+)/);
        const previewMatch = stdout.match(/Preview origin: (http:\/\/127\.0\.0\.1:\d+)/);
        if (mainMatch && previewMatch && /Vault directory: .+\n/.test(stdout)) {
          clearTimeout(timer);
          resolve({ mainUrl: mainMatch[1], previewUrl: previewMatch[1] });
        }
      };

      child.stdout?.on("data", (chunk: Buffer) => {
        stdout += chunk.toString("utf8");
        check();
      });
      child.stderr?.on("data", (chunk: Buffer) => {
        stderr += chunk.toString("utf8");
      });
      child.once("exit", (code) => {
        clearTimeout(timer);
        reject(new Error(`CLI exited early (${code}).\nstdout:\n${stdout}\nstderr:\n${stderr}`));
      });
    });

    try {
      assert.notEqual(Number(new URL(ready.mainUrl).port), blocker.port);
      assert.notEqual(ready.previewUrl, ready.mainUrl);
      assert.match(stdout, new RegExp(tmpVault.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")));

      const res = await fetch(`${ready.mainUrl}/api/state`);
      assert.equal(res.status, 200);
      const state = (await res.json()) as { serverPort: number; previewOrigin: string };
      assert.equal(state.serverPort, Number(new URL(ready.mainUrl).port));
      assert.equal(state.previewOrigin, ready.previewUrl);
      assert.equal(existsSync(path.join(tmpVault, "manifest.json")), true);
    } finally {
      child.kill("SIGTERM");
      const exit = await waitForExit(child);
      if (process.platform === "win32") {
        assert.ok(exit.code === 0 || exit.signal !== null);
      } else {
        assert.equal(exit.code, 0);
      }
    }
  } finally {
    await closeNetServer(blocker.server);
    rmSync(tmpVault, { recursive: true, force: true });
  }
});

test("CLI install-skill subcommand supports --help and --copy installation", async () => {
  const helpRes = runCli(["install-skill", "--help"]);
  assert.equal(helpRes.status, 0);
  assert.match(helpRes.stdout, /myon install-skill/);
  assert.match(helpRes.stdout, /--copy/);

  const tmpHome = mkdtempSync(path.join(os.tmpdir(), "myon-cli-install-skill-"));
  try {
    mkdirSync(path.join(tmpHome, ".claude"), { recursive: true });
    mkdirSync(path.join(tmpHome, ".cursor"), { recursive: true });
    mkdirSync(path.join(tmpHome, ".config"), { recursive: true }); // generic ~/.config must NOT trigger OpenCode
    mkdirSync(path.join(tmpHome, ".gemini/config"), { recursive: true }); // Antigravity only, NOT Gemini CLI
    mkdirSync(path.join(tmpHome, ".codeium/windsurf"), { recursive: true });

    const res = runCli(["install-skill", "--copy"], { HOME: tmpHome, USERPROFILE: tmpHome });
    assert.equal(res.status, 0, `stderr=${res.stderr}`);
    assert.equal(existsSync(path.join(tmpHome, ".claude/skills/myon/SKILL.md")), true);
    assert.equal(existsSync(path.join(tmpHome, ".claude/skills/myon/.myon-managed-copy")), true);
    assert.equal(existsSync(path.join(tmpHome, ".cursor/skills/myon/SKILL.md")), true);
    assert.equal(existsSync(path.join(tmpHome, ".gemini/config/skills/myon/SKILL.md")), true);
    assert.equal(existsSync(path.join(tmpHome, ".codeium/windsurf/skills/myon/SKILL.md")), true);
    // Zero false positives on generic ~/.config or unconfigured ~/.gemini/skills
    assert.equal(existsSync(path.join(tmpHome, ".config/opencode/skills/myon")), false);
    assert.equal(existsSync(path.join(tmpHome, ".gemini/skills/myon")), false);
    assert.equal(lstatSync(path.join(tmpHome, ".claude/skills/myon")).isSymbolicLink(), false);
  } finally {
    rmSync(tmpHome, { recursive: true, force: true });
  }

  const mod = await import(pathToFileURL(installSkillEntry).href);
  assert.equal(mod.isEphemeralNpxPath("/Users/dev/.npm/_npx/abc123/node_modules/myon/.agents/skills/myon"), true);
  assert.equal(mod.isEphemeralNpxPath("C:\\Users\\dev\\AppData\\Local\\npm-cache\\_npx\\abc\\node_modules\\myon"), true);
  assert.equal(mod.isEphemeralNpxPath("/Users/dev/Myon/.agents/skills/myon"), false);

  const badRes = runCli(["unknown-subcommand"]);
  assert.equal(badRes.status, 1);
});

test("test runner distinguishes option values from positional test targets", async () => {
  const runner = pathToFileURL(path.join(repoRoot, "scripts/run-server-tests.mjs")).href;
  const { hasExplicitTargets } = await import(runner);
  assert.equal(hasExplicitTargets(["--test-name-pattern", "src"]), false);
  assert.equal(hasExplicitTargets(["--test-name-pattern=src", "--test-reporter-destination", "out.js"]), false);
  assert.equal(hasExplicitTargets(["--import", "setup.mjs", "-r", "file.js", "--test-only"]), false);
  assert.equal(hasExplicitTargets(["--test-name-pattern", "src", "src/cli.test.ts"]), true);
  assert.equal(hasExplicitTargets(["--", "src"]), true);
});
