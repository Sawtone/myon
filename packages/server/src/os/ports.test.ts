import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { chmod, mkdir, mkdtemp, rm, symlink, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import {
  POLLING_INTERVALS_MS,
  PortMonitor,
  ancestry,
  classifyPort,
  clearPortProcessCache,
  computeTelemetrySignature,
  formatEtime,
  formatUptimeSeconds,
  getPortProcessCacheSize,
  isIgnoredSystemProcess,
  normalizePathForCompare,
  parseEtimeSeconds,
  parseLsofOutput,
  parseNetstatOutput,
  parseProcStat,
  parseProcessStatsOutput,
  parseProcessTree,
  parseSsOutput,
  parseWindowsProcessJson,
  reconcileServicesAndPorts,
  scanListeningPorts,
  scanListeningPortsLinux,
  scanListeningPortsWin32,
  type ParsedProcessStats,
} from "./ports.js";
import type { LiveProcessInfo, LiveTelemetryPayload, Project, ServiceConfig } from "@myon/shared";

test("parseLsofOutput parses listening TCP ports accurately", () => {
  const sample = `
p48219
cnode
n127.0.0.1:4351
p51042
cpython3
n[::1]:31847
p99999
cvite
n*:5174
`;
  const parsed = parseLsofOutput(sample);
  assert.deepEqual(parsed, [
    { pid: 48219, processName: "node", port: 4351 },
    { pid: 99999, processName: "vite", port: 5174 },
    { pid: 51042, processName: "python3", port: 31847 },
  ]);
});

test("formatEtime formats ps elapsed times cleanly", () => {
  assert.equal(formatEtime("02:14"), "2m");
  assert.equal(formatEtime("03:42:10"), "3h 42m");
  assert.equal(formatEtime("2-04:10:00"), "2d 4h");
  assert.equal(parseEtimeSeconds("02:14"), 134);
  assert.equal(parseEtimeSeconds("03:42:10"), 13330);
  assert.equal(parseEtimeSeconds("2-04:10:00"), 187800);
});

test("parseProcessStatsOutput parses lstart timestamps and falls back gracefully", () => {
  const sample = [
    "48219 102400 02:14:05 Fri Dec 25 14:32:10 2026 /opt/homebrew/bin/node vite --port 5180",
    "51042  20480    05:12 Thu Dec  5 09:05:01 2026 python3 -m http.server 8000",
    "60001  10240    01:30 node fallback.js",
  ].join("\n");
  const now = Date.UTC(2026, 11, 25, 10, 0, 0);
  const parsed = parseProcessStatsOutput(sample, now);
  const first = parsed.get(48219)!;
  assert.equal(first.rssMB, 100);
  assert.equal(first.uptime, "2h 14m");
  assert.equal(first.uptimeSeconds, 8045);
  assert.equal(first.command, "/opt/homebrew/bin/node vite --port 5180");
  assert.equal(first.startedAt, new Date("Fri Dec 25 14:32:10 2026").toISOString());

  const second = parsed.get(51042)!;
  assert.equal(second.rssMB, 20);
  assert.equal(second.command, "python3 -m http.server 8000");
  assert.equal(second.startedAt, new Date("Thu Dec 5 09:05:01 2026").toISOString());

  const fallback = parsed.get(60001)!;
  assert.equal(fallback.uptime, "1m");
  assert.equal(fallback.startedAt, new Date(now - 90_000).toISOString());
});

test("PortMonitor discards stale overlapping scan results", async () => {
  let resolveSlow!: (value: LiveProcessInfo[]) => void;
  let call = 0;
  const stalePort: LiveProcessInfo = {
    port: 5174,
    pid: 9001,
    ppid: 1,
    processName: "node",
    command: "vite",
    cwd: "/tmp/demo",
    memoryMB: 40,
    uptime: "2m",
    source: "本地终端进程",
  };
  const monitor = new PortMonitor(
    () => [],
    4820,
    () => [],
    async () => {
      call += 1;
      if (call === 1) {
        return new Promise((resolve) => {
          resolveSlow = resolve;
        });
      }
      return [];
    }
  );

  const slowScan = monitor.refreshNow(false);
  const fastPostKillScan = await monitor.refreshNow(true);
  assert.equal(fastPostKillScan.unmanagedPorts.length, 0);

  resolveSlow([stalePort]);
  const slowResult = await slowScan;
  assert.equal(slowResult.unmanagedPorts.length, 0);
  assert.equal(monitor.getLatest().unmanagedPorts.length, 0);
});

test("reconcileServicesAndPorts detects online, offline, conflict, and unmanaged ports", () => {
  const services: ServiceConfig[] = [
    {
      id: "s1",
      projectId: "guides",
      name: "Hosting",
      port: 4351,
      host: "127.0.0.1",
      path: "/zh-cn/",
      extraPaths: ["/zh-cn/"],
      stack: "Astro",
      cwd: "/Users/dev/projects/hosting-guides",
      steps: [{ title: "run", cmd: "pnpm dev" }],
      notes: "",
    },
    {
      id: "s2",
      projectId: "infra",
      name: "Auth",
      port: 3000,
      host: "127.0.0.1",
      path: "/",
      extraPaths: ["/"],
      stack: "Next",
      cwd: "/Users/dev/projects/auth-sandbox",
      steps: [{ title: "run", cmd: "pnpm dev" }],
      notes: "",
    },
    {
      id: "s3",
      projectId: "acme",
      name: "Acme",
      port: 4100,
      host: "127.0.0.1",
      path: "/",
      extraPaths: ["/"],
      stack: "Next",
      cwd: "/Users/dev/projects/Acme",
      steps: [{ title: "run", cmd: "pnpm dev" }],
      notes: "",
    },
  ];

  const live: LiveProcessInfo[] = [
    {
      port: 4351,
      pid: 1001,
      processName: "node",
      command: "astro dev",
      cwd: "/Users/dev/projects/hosting-guides",
      memoryMB: 120,
      uptime: "1h 10m",
      source: "本地终端进程",
    },
    {
      port: 3000,
      pid: 2002,
      processName: "node",
      command: "next dev",
      cwd: "/tmp/other-demo",
      memoryMB: 88,
      uptime: "20m",
      source: "本地终端进程",
    },
    {
      port: 5174,
      pid: 3003,
      processName: "vite",
      command: "vite",
      cwd: "/Users/dev/projects/acme-wt-sidebar",
      memoryMB: 96,
      uptime: "35m",
      source: "Git Worktree",
    },
  ];

  const { services: out, unmanagedPorts } = reconcileServicesAndPorts(services, live, 4820);
  assert.equal(out[0].status, "online");
  assert.equal(out[0].pid, 1001);
  assert.equal(out[1].status, "conflict");
  assert.equal(out[1].pid, 2002);
  assert.equal(out[2].status, "offline");
  assert.equal(unmanagedPorts.length, 1);
  assert.equal(unmanagedPorts[0].port, 5174);
});

test("process ancestry, infrastructure priority, project boundaries and managed siblings", () => {
  const tree = parseProcessTree("100 1 /Applications/Cursor Helper\n101 100 node");
  assert.equal(tree.get(100)?.executable, "/Applications/Cursor Helper");
  const port = {
    pid: 12345, ppid: 1, port: 3100, command: "node", processName: "node",
    cwd: "/work/demo/src", memoryMB: 15, uptime: "10s", source: "",
  };
  const projects = [{ id: "wrong", repo: "/work/d" }, { id: "right", repo: "/work/demo" }] as Project[];
  assert.equal(classifyPort(port, projects).category, "agent_orphan");
  const owned = classifyPort({ ...port, ppid: 10, ancestorChain: ["zsh", "Codex"] }, projects);
  assert.equal(owned.agentName, "Codex");
  assert.equal(owned.matchedProjectId, "right");
  assert.equal(owned.safeToBatchKill, true);
  assert.equal(classifyPort({ ...port, ppid: 10 }, projects).category, "dev_unmanaged");
  for (const command of ["postgres", "redis", "mongod", "mysqld", "ollama", "docker", "orbstack"]) {
    const infra = classifyPort({ ...owned, command }, projects);
    assert.equal(infra.category, "infra");
    assert.equal(infra.safeToBatchKill, false);
  }
  const service = { id: "svc", port: 3100, cwd: "/work/demo" } as ServiceConfig;
  const result = reconcileServicesAndPorts([service], [port, { ...port, port: 3101 }], 4820);
  assert.equal(result.unmanagedPorts[0].safeToBatchKill, false);
});

test("Homebrew development interpreters are distinct from managed daemons", () => {
  const base = {
    pid: 54321, ppid: 12, port: 5173, cwd: "/Users/dev/studio",
    memoryMB: 10, uptime: "1m", source: "", processName: "node", command: "/opt/homebrew/bin/node",
  };
  for (const binary of ["bin/node", "opt/python/bin/python3", "Cellar/go/1.24/bin/go", "bin/ruby", "bin/bun"]) {
    const executable = "/opt/homebrew/" + binary;
    const processName = binary.split("/").at(-1)!;
    const dev = { ...base, executable, processName, command: executable + " dev" };
    assert.equal(classifyPort(dev, []).category, "dev_unmanaged");
    assert.equal(classifyPort(dev, []).safeToBatchKill, true);
    assert.equal(classifyPort({ ...dev, ppid: 1 }, []).category, "agent_orphan");
  }
  for (const patch of [
    { command: "/opt/homebrew/bin/postgres" },
    { command: "/opt/homebrew/bin/redis-server" },
    { processName: "nginx", command: "/opt/homebrew/bin/nginx" },
    { cwd: "/opt/homebrew/var/services" },
    { command: "/opt/homebrew/bin/node /opt/homebrew/etc/service.js" },
  ]) {
    const infra = classifyPort({ ...base, ...patch, ancestorChain: ["Claude"] }, []);
    assert.equal(infra.category, "infra");
    assert.equal(infra.safeToBatchKill, false);
  }
});

test("CLI agents launched through interpreters are identified without exposing ancestor arguments", () => {
  const tree = parseProcessTree("11 1 python3\n12 11 sh\n13 12 node");
  for (const [command, agent] of [
    ["node /lib/node_modules/@anthropic-ai/claude-code/cli.js", "Claude"],
    ["python3 -m aider", "Aider"], ["node /usr/local/bin/opencode", "OpenCode"],
  ]) {
    const lineage = ancestry(13, tree, new Map([[11, command + " --prompt private"]]));
    assert.deepEqual(lineage.ancestorChain, ["sh", agent]);
    const port = classifyPort({
      ...lineage, pid: 13, port: 3000, command: "node dev", processName: "node", cwd: "/work/demo",
      memoryMB: 10, source: "", uptime: "10s",
    }, []);
    assert.equal(port.agentName, agent);
    assert.equal(port.category, "agent_orphan");
  }
});

async function flushMicrotasks(): Promise<void> {
  for (let i = 0; i < 6; i += 1) {
    await Promise.resolve();
  }
}

test("PortMonitor adaptive polling modes respect paused, active, normal, and idle intervals", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  let scans = 0;
  const monitor = new PortMonitor(
    () => [],
    4820,
    () => [],
    async () => {
      scans += 1;
      return [];
    }
  );

  // Starting in paused mode triggers 0 background scans
  monitor.setPollingMode("paused");
  assert.equal(monitor.getPollingMode(), "paused");
  monitor.start();
  await flushMicrotasks();
  assert.equal(scans, 0);

  t.mock.timers.tick(60_000);
  await flushMicrotasks();
  assert.equal(scans, 0);

  // Manual refreshNow still works in paused mode without scheduling background timers
  await monitor.refreshNow(false);
  assert.equal(scans, 1);
  t.mock.timers.tick(60_000);
  await flushMicrotasks();
  assert.equal(scans, 1);

  // Switching from paused to active triggers an immediate wake scan and polls every 2.5s
  monitor.setPollingMode("active");
  assert.equal(monitor.getPollingMode(), "active");
  await flushMicrotasks();
  assert.equal(scans, 2);

  t.mock.timers.tick(POLLING_INTERVALS_MS.active - 1);
  await flushMicrotasks();
  assert.equal(scans, 2);
  t.mock.timers.tick(1);
  await flushMicrotasks();
  assert.equal(scans, 3);

  // Switching to normal polls every 8s
  monitor.setPollingMode("normal");
  assert.equal(monitor.getPollingMode(), "normal");
  t.mock.timers.tick(POLLING_INTERVALS_MS.normal - 1);
  await flushMicrotasks();
  assert.equal(scans, 3);
  t.mock.timers.tick(1);
  await flushMicrotasks();
  assert.equal(scans, 4);

  // Switching to idle polls every 15s
  monitor.setPollingMode("idle");
  assert.equal(monitor.getPollingMode(), "idle");
  t.mock.timers.tick(POLLING_INTERVALS_MS.idle - 1);
  await flushMicrotasks();
  assert.equal(scans, 4);
  t.mock.timers.tick(1);
  await flushMicrotasks();
  assert.equal(scans, 5);

  // Switching back to paused halts background scans completely
  monitor.setPollingMode("paused");
  t.mock.timers.tick(60_000);
  await flushMicrotasks();
  assert.equal(scans, 5);

  monitor.stop();
});

test("PortMonitor boostTemporarily temporarily switches to active, resets expiry, and cleans up on stop", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  let scans = 0;
  const monitor = new PortMonitor(
    () => [],
    4820,
    () => [],
    async () => {
      scans += 1;
      return [];
    }
  );

  // Boost from paused mode runs at active cadence and stops automatically on expiry
  monitor.setPollingMode("paused");
  monitor.start();
  await flushMicrotasks();
  assert.equal(scans, 0);

  monitor.boostTemporarily(6_000);
  assert.equal(monitor.getPollingMode(), "active");
  t.mock.timers.tick(2_500);
  await flushMicrotasks();
  assert.equal(scans, 1);

  // Repeating boost resets the expiration deadline without starving the active poll timer
  t.mock.timers.tick(1_500);
  monitor.boostTemporarily(6_000);
  t.mock.timers.tick(1_000);
  await flushMicrotasks();
  assert.equal(scans, 2);

  // After remaining 5s of renewed boost window, mode returns to paused and stops polling
  t.mock.timers.tick(5_000);
  await flushMicrotasks();
  assert.equal(monitor.getPollingMode(), "paused");
  const scansAtExpiry = scans;
  t.mock.timers.tick(30_000);
  await flushMicrotasks();
  assert.equal(scans, scansAtExpiry);

  // Boost from idle reverts to idle (15s) after expiry
  monitor.setPollingMode("idle");
  await flushMicrotasks();
  const scansBeforeIdleBoost = scans;
  monitor.boostTemporarily(3_000);
  assert.equal(monitor.getPollingMode(), "active");
  t.mock.timers.tick(2_500);
  await flushMicrotasks();
  assert.equal(scans, scansBeforeIdleBoost + 1);
  t.mock.timers.tick(500);
  await flushMicrotasks();
  assert.equal(monitor.getPollingMode(), "idle");

  // stop() clears both poll timer and boost timer with no dangling callbacks
  monitor.boostTemporarily(10_000);
  assert.equal(monitor.getPollingMode(), "active");
  monitor.stop();
  assert.equal(monitor.getPollingMode(), "idle");
  const scansAtStop = scans;
  t.mock.timers.tick(60_000);
  await flushMicrotasks();
  assert.equal(scans, scansAtStop);
});

test("PortMonitor recursive setTimeout never overlaps slow scans", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  let scans = 0;
  let resolveCurrent!: (value: LiveProcessInfo[]) => void;

  const monitor = new PortMonitor(
    () => [],
    4820,
    () => [],
    async () => {
      scans += 1;
      return new Promise<LiveProcessInfo[]>((resolve) => {
        resolveCurrent = resolve;
      });
    }
  );

  monitor.start(100);
  assert.equal(scans, 1);

  // Even after 10x the polling interval, no second scan is started while scan 1 is in flight
  t.mock.timers.tick(1_000);
  await flushMicrotasks();
  assert.equal(scans, 1);

  // Only after scan 1 completes and another 100ms passes does scan 2 begin
  resolveCurrent([]);
  await flushMicrotasks();
  t.mock.timers.tick(99);
  await flushMicrotasks();
  assert.equal(scans, 1);

  t.mock.timers.tick(1);
  await flushMicrotasks();
  assert.equal(scans, 2);

  monitor.stop();
  resolveCurrent([]);
  await flushMicrotasks();
  t.mock.timers.tick(1_000);
  await flushMicrotasks();
  assert.equal(scans, 2);
});

test("PortMonitor coalesces concurrent refreshNow(false) calls and recovers from rejections", async () => {
  let calls = 0;
  let resolveScan!: (value: LiveProcessInfo[]) => void;

  const monitor = new PortMonitor(
    () => [],
    4820,
    () => [],
    async () => {
      calls += 1;
      if (calls === 1) {
        return new Promise<LiveProcessInfo[]>((resolve) => {
          resolveScan = resolve;
        });
      }
      if (calls === 2) {
        throw new Error("transient scan failure");
      }
      return [];
    }
  );

  const p1 = monitor.refreshNow(false);
  const p2 = monitor.refreshNow(false);
  const p3 = monitor.refreshNow(false);
  assert.equal(calls, 1);
  assert.strictEqual(p1, p2);
  assert.strictEqual(p2, p3);

  resolveScan([
    {
      port: 5173,
      pid: 7777,
      ppid: 1,
      processName: "node",
      command: "vite",
      cwd: "/work/app",
      memoryMB: 64,
      uptime: "1m",
      source: "本地终端进程",
    },
  ]);

  const [r1, r2, r3] = await Promise.all([p1, p2, p3]);
  assert.strictEqual(r1, r2);
  assert.strictEqual(r2, r3);
  assert.equal(r1.unmanagedPorts.length, 1);

  // Rejection clears in-flight state cleanly so subsequent refresh works
  await assert.rejects(() => monitor.refreshNow(false), /transient scan failure/);
  const recovered = await monitor.refreshNow(false);
  assert.equal(calls, 3);
  assert.equal(recovered.unmanagedPorts.length, 0);
});

test("computeTelemetrySignature ignores uptime and sub-5MB memory jitter but detects material changes", () => {
  const services: ServiceConfig[] = [
    {
      id: "s1",
      projectId: "p1",
      name: "Web",
      port: 3000,
      host: "127.0.0.1",
      path: "/",
      extraPaths: [],
      stack: "Vite",
      cwd: "/work/web",
      steps: [],
      notes: "",
    },
  ];
  const baseLive: LiveProcessInfo[] = [
    {
      port: 3000,
      pid: 1001,
      ppid: 10,
      processName: "node",
      command: "vite",
      cwd: "/work/web",
      memoryMB: 100,
      uptime: "1m",
      uptimeSeconds: 60,
      startedAt: "2026-12-25T10:00:00.000Z",
      source: "本地终端进程",
    },
    {
      port: 5174,
      pid: 2002,
      ppid: 10,
      processName: "node",
      command: "vite --port 5174",
      cwd: "/work/demo",
      memoryMB: 50,
      uptime: "2m",
      uptimeSeconds: 120,
      startedAt: "2026-12-25T09:59:00.000Z",
      source: "本地终端进程",
      sessionContext: { harness: "Codex", gitBranch: "main" },
    },
  ];

  const baseSig = computeTelemetrySignature(reconcileServicesAndPorts(services, baseLive, 4820));

  // Changing uptime, uptimeSeconds, and ±1–2MB memory keeps the signature identical
  const noisyLive: LiveProcessInfo[] = [
    { ...baseLive[0], memoryMB: 102, uptime: "9m", uptimeSeconds: 540 },
    { ...baseLive[1], memoryMB: 49, uptime: "10m", uptimeSeconds: 600 },
  ];
  assert.equal(computeTelemetrySignature(reconcileServicesAndPorts(services, noisyLive, 4820)), baseSig);

  // Material changes each produce a distinct signature
  const memoryJump = [baseLive[0], { ...baseLive[1], memoryMB: 65 }];
  assert.notEqual(computeTelemetrySignature(reconcileServicesAndPorts(services, memoryJump, 4820)), baseSig);

  const pidChange = [baseLive[0], { ...baseLive[1], pid: 2003 }];
  assert.notEqual(computeTelemetrySignature(reconcileServicesAndPorts(services, pidChange, 4820)), baseSig);

  const portChange = [baseLive[0], { ...baseLive[1], port: 5175 }];
  assert.notEqual(computeTelemetrySignature(reconcileServicesAndPorts(services, portChange, 4820)), baseSig);

  const sessionChange = [
    baseLive[0],
    { ...baseLive[1], sessionContext: { harness: "Codex", gitBranch: "feat/new" } },
  ];
  assert.notEqual(computeTelemetrySignature(reconcileServicesAndPorts(services, sessionChange, 4820)), baseSig);

  const statusChange = [baseLive[1]]; // managed service goes offline
  assert.notEqual(computeTelemetrySignature(reconcileServicesAndPorts(services, statusChange, 4820)), baseSig);
});

test("PortMonitor suppresses subscribe notifications for uptime and small memory jitter while updating latest", async () => {
  const snapshots: LiveProcessInfo[][] = [
    [
      {
        port: 5174,
        pid: 3003,
        ppid: 10,
        processName: "node",
        command: "vite",
        cwd: "/work/demo",
        memoryMB: 100,
        uptime: "1m",
        uptimeSeconds: 60,
        startedAt: "2026-12-25T10:00:00.000Z",
        source: "本地终端进程",
      },
    ],
    [
      {
        port: 5174,
        pid: 3003,
        ppid: 10,
        processName: "node",
        command: "vite",
        cwd: "/work/demo",
        memoryMB: 101,
        uptime: "2m",
        uptimeSeconds: 120,
        startedAt: "2026-12-25T10:00:00.000Z",
        source: "本地终端进程",
      },
    ],
    [
      {
        port: 5174,
        pid: 3003,
        ppid: 10,
        processName: "node",
        command: "vite",
        cwd: "/work/demo",
        memoryMB: 102,
        uptime: "3m",
        uptimeSeconds: 180,
        startedAt: "2026-12-25T10:00:00.000Z",
        source: "本地终端进程",
      },
    ],
    [
      {
        port: 5174,
        pid: 3003,
        ppid: 10,
        processName: "node",
        command: "vite",
        cwd: "/work/demo",
        memoryMB: 120,
        uptime: "4m",
        uptimeSeconds: 240,
        startedAt: "2026-12-25T10:00:00.000Z",
        source: "本地终端进程",
      },
    ],
    [
      {
        port: 5174,
        pid: 3003,
        ppid: 10,
        processName: "node",
        command: "vite",
        cwd: "/work/demo",
        memoryMB: 120,
        uptime: "5m",
        uptimeSeconds: 300,
        startedAt: "2026-12-25T10:00:00.000Z",
        source: "本地终端进程",
        sessionContext: { harness: "Claude Code", sessionTitle: "Fix layout" },
      },
    ],
  ];

  let idx = 0;
  const received: LiveTelemetryPayload[] = [];
  const monitor = new PortMonitor(
    () => [],
    4820,
    () => [],
    async () => snapshots[idx++] ?? []
  );
  monitor.subscribe((payload) => received.push(payload));

  await monitor.refreshNow(false);
  assert.equal(received.length, 1);

  // Jitter only: no subscriber notification, but getLatest() still has fresh uptime & memoryMB
  await monitor.refreshNow(false);
  await monitor.refreshNow(false);
  assert.equal(received.length, 1);
  assert.equal(monitor.getLatest().unmanagedPorts[0].uptime, "3m");
  assert.equal(monitor.getLatest().unmanagedPorts[0].memoryMB, 102);

  // Significant memory jump triggers notification immediately
  await monitor.refreshNow(false);
  assert.equal(received.length, 2);
  assert.equal(received[1].unmanagedPorts[0].memoryMB, 120);

  // sessionContext update triggers notification immediately
  await monitor.refreshNow(false);
  assert.equal(received.length, 3);
  assert.equal(received[2].unmanagedPorts[0].sessionContext?.sessionTitle, "Fix layout");
});

test("PortMonitor isolates a throwing subscriber on regular and forced refresh", async () => {
  const monitor = new PortMonitor(() => [], 4820, () => [], async () => []);
  const received: LiveTelemetryPayload[] = [];
  monitor.subscribe(() => { throw new Error("disconnected"); });
  monitor.subscribe((payload) => received.push(payload));
  assert.deepEqual([await monitor.refreshNow(), await monitor.refreshNow(true)], received);
  assert.equal(received.length, 2);
});

test("lsof exit 1 keeps partial listeners and cwd, retrying only incomplete metadata", async (t) => {
  clearPortProcessCache();
  t.after(clearPortProcessCache);
  const partial = (stdout: string) => Object.assign(new Error("partial"), { code: 1, stdout });
  const batches: number[][] = [];
  const deps = {
    listListening: async () => { throw partial("p11\ncnode\nn*:3100\np12\ncnode\nn*:3101\n"); },
    fetchStats: async () => parseProcessStatsOutput("11 1024 00:30 node\n12 1024 00:30 node", 60000),
    fetchCwds: async (pids: number[]) => {
      batches.push(pids);
      if (batches.length === 1) throw partial("p11\nn/work/one\np12\nninfo error: denied\n");
      return new Map([[12, "/work/two"]]);
    },
    fetchTree: async () => parseProcessTree("11 1 node\n12 1 node\n1 0 launchd"),
    inspectContext: () => undefined,
  };
  const first = await scanListeningPorts([], deps);
  assert.deepEqual(first.map((p) => p.cwd), ["/work/one", ""]);
  assert.equal(getPortProcessCacheSize(), 1);
  for (const fetchTree of [
    async () => { throw new Error("ps unavailable"); },
    async () => parseProcessTree("12 42 node"),
  ]) {
    const degraded = await scanListeningPorts([], { ...deps, fetchTree });
    assert.deepEqual(degraded[1].ancestorChain, []);
    assert.equal(getPortProcessCacheSize(), 1);
  }
  const recovered = await scanListeningPorts([], deps);
  assert.equal(recovered[1].cwd, "/work/two");
  assert.deepEqual(recovered[1].ancestorChain, ["launchd"]);
  assert.equal(getPortProcessCacheSize(), 2);
  assert.deepEqual(batches, [[11, 12], [12], [12], [12]]);
});

test("Darwin retries missing ancestor stats instead of caching a generic interpreter", async (t) => {
  clearPortProcessCache();
  t.after(clearPortProcessCache);
  let failed = true;
  const scan = () => scanListeningPorts([], {
    listListening: async () => "p42\ncnode\nn*:3100\n",
    fetchCwds: async () => new Map([[42, "/work/demo"]]),
    fetchTree: async () => parseProcessTree("42 40 node\n40 1 node\n1 0 launchd"),
    fetchStats: async ([pid]) => {
      if (pid === 40 && failed) throw new Error("ps timeout");
      return parseProcessStatsOutput(pid === 40 ? "40 1024 01:00 node /bin/codex.js" : "42 1024 00:30 node", 60000);
    },
    inspectContext: () => undefined,
  });
  assert.deepEqual((await scan())[0].ancestorChain, ["node", "launchd"]);
  assert.equal(getPortProcessCacheSize(), 0);
  failed = false;
  assert.deepEqual((await scan())[0].ancestorChain, ["Codex", "launchd"]);
  assert.equal(getPortProcessCacheSize(), 1);
});

test("scanListeningPorts caches PID metadata, validates against PID reuse, evicts stale entries, and caps size", async () => {
  clearPortProcessCache();
  let fakeNow = 1_000_000;
  let lsofStdout = "p4001\ncnode\nn127.0.0.1:5173\n";
  let statsByPid = new Map<number, ParsedProcessStats>([
    [
      4001,
      {
        rssMB: 80,
        uptime: "1m",
        uptimeSeconds: 60,
        startedAt: "2026-12-25T10:00:00.000Z",
        command: "node vite --port 5173",
      },
    ],
  ]);
  statsByPid.set(10, { rssMB: 2, uptime: "1m", command: "zsh" });
  let cwdCalls: number[][] = [];
  let treeCalls = 0;
  let cwdByPid = new Map<number, string>([[4001, "/work/project-a"]]);
  let treeMap = new Map<number, { ppid: number; executable: string }>([
    [10, { ppid: 1, executable: "zsh" }],
    [4001, { ppid: 10, executable: "/opt/homebrew/bin/node" }],
  ]);

  const deps = {
    listListening: async () => lsofStdout,
    fetchStats: async (pids: number[]) => {
      const out = new Map<number, ParsedProcessStats>();
      for (const pid of pids) {
        const s = statsByPid.get(pid);
        if (s) out.set(pid, s);
      }
      return out;
    },
    fetchCwds: async (pids: number[]) => {
      cwdCalls.push([...pids]);
      const out = new Map<number, string>();
      for (const pid of pids) {
        const c = cwdByPid.get(pid);
        if (c) out.set(pid, c);
      }
      return out;
    },
    fetchTree: async () => {
      treeCalls += 1;
      return treeMap;
    },
    inspectContext: () => undefined,
    now: () => fakeNow,
  };

  // 1. Cold scan queries cwd and process tree once
  const first = await scanListeningPorts([], deps);
  assert.equal(first.length, 1);
  assert.equal(first[0].cwd, "/work/project-a");
  assert.equal(first[0].ppid, 10);
  assert.deepEqual(first[0].ancestorChain, ["zsh"]);
  assert.equal(first[0].memoryMB, 80);
  assert.deepEqual(cwdCalls, [[4001]]);
  assert.equal(treeCalls, 1);

  // 2. Warm scan with changed rss/uptime but identical startedAt & command skips lsof cwd & ps tree completely
  fakeNow += 2_500;
  statsByPid.set(4001, {
    rssMB: 92,
    uptime: "2m",
    uptimeSeconds: 120,
    startedAt: "2026-12-25T10:00:00.000Z",
    command: "node vite --port 5173",
  });
  const second = await scanListeningPorts([], deps);
  assert.equal(second.length, 1);
  assert.equal(second[0].cwd, "/work/project-a");
  assert.equal(second[0].ppid, 10);
  assert.deepEqual(second[0].ancestorChain, ["zsh"]);
  assert.equal(second[0].memoryMB, 92);
  assert.equal(second[0].uptime, "2m");
  assert.equal(cwdCalls.length, 1);
  assert.equal(treeCalls, 1);

  // 3. Partial hit (existing PID 4001 + new PID 4002) queries cwd only for [4002]
  fakeNow += 2_500;
  lsofStdout = "p4001\ncnode\nn127.0.0.1:5173\np4002\ncpython3\nn127.0.0.1:8000\n";
  statsByPid.set(4002, {
    rssMB: 30,
    uptime: "10s",
    uptimeSeconds: 10,
    startedAt: "2026-12-25T10:02:00.000Z",
    command: "python3 -m http.server 8000",
  });
  cwdByPid.set(4002, "/work/project-b");
  treeMap.set(4002, { ppid: 10, executable: "/usr/bin/python3" });

  const third = await scanListeningPorts([], deps);
  assert.equal(third.length, 2);
  assert.deepEqual(cwdCalls, [[4001], [4002]]);
  assert.equal(treeCalls, 2);

  // 4. PID reuse (same PID 4001 with new startedAt) invalidates cache and re-fetches metadata
  fakeNow += 2_500;
  lsofStdout = "p4001\ncnode\nn127.0.0.1:5173\n";
  statsByPid.set(4001, {
    rssMB: 55,
    uptime: "5s",
    uptimeSeconds: 5,
    startedAt: "2026-12-25T10:05:00.000Z",
    command: "node next dev",
  });
  cwdByPid.set(4001, "/work/reused-project");
  const fourth = await scanListeningPorts([], deps);
  assert.equal(fourth[0].cwd, "/work/reused-project");
  assert.equal(fourth[0].command, "node next dev");
  assert.deepEqual(cwdCalls, [[4001], [4002], [4001]]);
  assert.equal(treeCalls, 3);

  // 5. PID 4002 disappears and > 60s elapses -> evicted from cache
  fakeNow += 65_000;
  await scanListeningPorts([], deps);
  assert.equal(getPortProcessCacheSize(), 1);

  // 6. clearPortProcessCache resets cache and forces fresh lookup
  clearPortProcessCache();
  assert.equal(getPortProcessCacheSize(), 0);
  await scanListeningPorts([], deps);
  assert.equal(cwdCalls.length, 4);
  assert.equal(treeCalls, 4);

  // 7. Cache enforces max capacity of 512 entries
  clearPortProcessCache();
  const bulkLines: string[] = [];
  const bulkStats = new Map<number, ParsedProcessStats>();
  const bulkCwds = new Map<number, string>();
  const bulkTree = new Map<number, { ppid: number; executable: string }>();
  for (let i = 0; i < 550; i += 1) {
    const pid = 10_000 + i;
    const port = 10_000 + i;
    bulkLines.push(`p${pid}`, "cnode", `n127.0.0.1:${port}`);
    bulkStats.set(pid, {
      rssMB: 10,
      uptime: "1m",
      uptimeSeconds: 60,
      startedAt: "2026-12-25T11:00:00.000Z",
      command: `node svc-${i}.js`,
    });
    bulkCwds.set(pid, `/work/svc-${i}`);
    bulkTree.set(pid, { ppid: 1, executable: "node" });
  }
  bulkTree.set(1, { ppid: 0, executable: "launchd" });
  lsofStdout = bulkLines.join("\n") + "\n";
  statsByPid = bulkStats;
  cwdByPid = bulkCwds;
  treeMap = bulkTree;
  await scanListeningPorts([], deps);
  assert.equal(getPortProcessCacheSize(), 512);

  clearPortProcessCache();
});

function buildProcStatLine(opts: {
  pid: number;
  comm: string;
  state?: string;
  ppid: number;
  starttime: number;
  rss: number;
}): string {
  // Fields 3..24: state(3), ppid(4), pgrp(5)..itrealvalue(21), starttime(22), vsize(23), rss(24)
  const fields = [
    opts.state ?? "S", // 3: state
    String(opts.ppid), // 4: ppid
    String(opts.pid), // 5: pgrp
    String(opts.ppid || opts.pid), // 6: session
    "0", // 7: tty_nr
    "-1", // 8: tpgid
    "4194304", // 9: flags
    "120", // 10: minflt
    "0", // 11: cminflt
    "0", // 12: majflt
    "0", // 13: cmajflt
    "15", // 14: utime
    "5", // 15: stime
    "0", // 16: cutime
    "0", // 17: cstime
    "20", // 18: priority
    "0", // 19: nice
    "4", // 20: num_threads
    "0", // 21: itrealvalue
    String(opts.starttime), // 22: starttime (clock ticks)
    "209715200", // 23: vsize
    String(opts.rss), // 24: rss (pages)
    "18446744073709551615", // 25: rsslim
  ];
  return `${opts.pid} (${opts.comm}) ${fields.join(" ")}\n`;
}

test("parseSsOutput parses IPv4, IPv6, wildcards, multi-process users, and skips hidden rows", () => {
  const sample = [
    "State  Recv-Q Send-Q Local Address:Port Peer Address:Port Process",
    'LISTEN 0      511        127.0.0.1:5173       0.0.0.0:*    users:(("vite",pid=2001,fd=21))',
    'LISTEN 0      4096         0.0.0.0:3000       0.0.0.0:*    users:(("next-server (v1",pid=2002,fd=19))',
    'LISTEN 0      511                *:8080             *:*    users:(("node",pid=2003,fd=20),("node",pid=2004,fd=20))',
    'LISTEN 0      511            [::1]:5174          [::]:*    users:(("python3",pid=2005,fd=9))',
    'LISTEN 0      4096            [::]:3000          [::]:*    users:(("next-server (v1",pid=2099,fd=22))',
    'LISTEN 0      128    [fe80::1]%eth0:8443         [::]:*    users:(("caddy",pid=2006,fd=7))',
    'LISTEN 0      128     127.0.0.53%lo:53        0.0.0.0:*    users:(("systemd-resolve",pid=412,fd=14))',
    "LISTEN 0      128          0.0.0.0:22         0.0.0.0:*",
    'ESTAB  0      0          127.0.0.1:5173     127.0.0.1:55555 users:(("vite",pid=2001,fd=25))',
  ].join("\n");

  const parsed = parseSsOutput(sample);
  assert.deepEqual(parsed, [
    { pid: 412, processName: "systemd-resolve", port: 53 },
    { pid: 2002, processName: "next-server (v1", port: 3000 },
    { pid: 2001, processName: "vite", port: 5173 },
    { pid: 2005, processName: "python3", port: 5174 },
    { pid: 2003, processName: "node", port: 8080 },
    { pid: 2006, processName: "caddy", port: 8443 },
  ]);
});

test("parseProcStat extracts ppid, starttime, and rss even with spaces and nested parentheses in comm", () => {
  const normal = parseProcStat(
    buildProcStatLine({ pid: 1234, comm: "node", state: "R", ppid: 500, starttime: 42000, rss: 10240 })
  );
  assert.deepEqual(normal, {
    pid: 1234,
    comm: "node",
    state: "R",
    ppid: 500,
    starttime: 42000,
    rss: 10240,
  });

  const nestedParens = parseProcStat(
    buildProcStatLine({
      pid: 2345,
      comm: "Web Content (2)",
      state: "S",
      ppid: 1000,
      starttime: 987654,
      rss: 25600,
    })
  );
  assert.deepEqual(nestedParens, {
    pid: 2345,
    comm: "Web Content (2)",
    state: "S",
    ppid: 1000,
    starttime: 987654,
    rss: 25600,
  });

  const weirdParens = parseProcStat(
    buildProcStatLine({
      pid: 2346,
      comm: "my)weird)app (1)",
      state: "S",
      ppid: 1001,
      starttime: 111222,
      rss: 512,
    })
  );
  assert.deepEqual(weirdParens, {
    pid: 2346,
    comm: "my)weird)app (1)",
    state: "S",
    ppid: 1001,
    starttime: 111222,
    rss: 512,
  });

  const truncatedParen = parseProcStat(
    buildProcStatLine({
      pid: 2347,
      comm: "next-server (v1",
      state: "S",
      ppid: 1002,
      starttime: 333444,
      rss: 4096,
    })
  );
  assert.equal(truncatedParen?.comm, "next-server (v1");
  assert.equal(truncatedParen?.ppid, 1002);
  assert.equal(truncatedParen?.starttime, 333444);
  assert.equal(truncatedParen?.rss, 4096);

  // Malformed or truncated inputs return null
  assert.equal(parseProcStat(""), null);
  assert.equal(parseProcStat("1234 node S 1 2 3"), null);
  assert.equal(parseProcStat("1234 (node) S 1 2 3"), null);
  assert.equal(parseProcStat("notapid (node) S " + "0 ".repeat(25)), null);
});

test("Linux queries getconf PAGESIZE once and reuses the result", { skip: process.platform === "win32" }, async (t) => {
  const procRoot = await mkdtemp(path.join(os.tmpdir(), "myon-pages-"));
  const savedPath = process.env.PATH;
  t.after(async () => {
    if (savedPath === undefined) delete process.env.PATH;
    else process.env.PATH = savedPath;
    clearPortProcessCache();
    await rm(procRoot, { recursive: true, force: true });
  });
  const getconf = path.join(procRoot, "getconf");
  await writeFile(getconf, '#!/bin/sh\n[ "$1" = PAGESIZE ] && echo 16384\n', { mode: 0o755 });
  await mkdir(path.join(procRoot, "99"));
  await writeFile(path.join(procRoot, "99", "stat"),
    buildProcStatLine({ pid: 99, comm: "node", ppid: 1, starttime: 100, rss: 1024 }));
  process.env.PATH = procRoot;
  const scan = () => scanListeningPortsLinux([], {
    procRoot, execSs: async () => 'LISTEN 0 128 *:3000 *:* users:(("node",pid=99,fd=1))',
  });
  assert.equal((await scan())[0].memoryMB, 16);
  await rm(getconf);
  assert.equal((await scan())[0].memoryMB, 16);
});

test(
  "scanListeningPortsLinux collects /proc metadata, ancestry, caching, error degradation, and ss fallback",
  { skip: process.platform === "win32" },
  async (t) => {
  clearPortProcessCache();
  t.after(() => clearPortProcessCache());

  const procRoot = await mkdtemp(path.join(os.tmpdir(), "myon-mock-proc-"));
  const restrictedDirs: string[] = [];
  t.after(async () => {
    for (const dir of restrictedDirs) {
      await chmod(dir, 0o755).catch(() => {});
    }
    await rm(procRoot, { recursive: true, force: true });
  });

  const writeProc = async (opts: {
    pid: number;
    comm: string;
    ppid: number;
    starttime: number;
    rss: number;
    cmdline?: string[];
    cwd?: string;
    exe?: string;
  }) => {
    const dir = path.join(procRoot, String(opts.pid));
    await mkdir(dir, { recursive: true });
    await writeFile(path.join(dir, "stat"), buildProcStatLine(opts));
    if (opts.cmdline) {
      await writeFile(path.join(dir, "cmdline"), opts.cmdline.join("\0") + "\0");
    }
    if (opts.cwd) {
      await rm(path.join(dir, "cwd"), { force: true });
      await symlink(opts.cwd, path.join(dir, "cwd"));
    }
    if (opts.exe) {
      await rm(path.join(dir, "exe"), { force: true });
      await symlink(opts.exe, path.join(dir, "exe"));
    }
    return dir;
  };

  await writeFile(path.join(procRoot, "uptime"), "10000.50 38000.00\n");

  // Ancestor chain: 1 (systemd) <- 100 (claude via node) <- 200 (zsh) <- 3001 (vite dev server)
  await writeProc({ pid: 1, comm: "systemd", ppid: 0, starttime: 1, rss: 1024, cmdline: ["/sbin/init"] });
  await writeProc({
    pid: 100,
    comm: "node",
    ppid: 1,
    starttime: 500000,
    rss: 8192,
    cmdline: ["node", "/lib/node_modules/@anthropic-ai/claude-code/cli.js", "--prompt", "top-secret"],
  });
  await writeProc({ pid: 200, comm: "zsh", ppid: 100, starttime: 800000, rss: 2048, cmdline: ["-zsh"] });
  await writeProc({
    pid: 3001,
    comm: "Web Content (2)",
    ppid: 200,
    starttime: 980000, // 9800s -> uptimeSeconds = floor(10000.50 - 9800) = 200s -> "3m"
    rss: 25600, // 25600 * 4096 / 1048576 = 100 MB
    cmdline: ["/usr/bin/node", "vite", "--port", "5173"],
    cwd: "/work/my-app-wt-linux",
    exe: "/usr/bin/node (deleted)",
  });

  // Permission-denied PID 3002 (unreadable /proc/3002 on POSIX)
  const restrictedDir = await writeProc({
    pid: 3002,
    comm: "secret-svc",
    ppid: 1,
    starttime: 990000,
    rss: 1024,
    cmdline: ["secret-svc"],
  });
  if (process.platform !== "win32") {
    await chmod(restrictedDir, 0o000);
    restrictedDirs.push(restrictedDir);
  }

  // PID 3003 does not exist in procRoot (simulates process exiting between ss and /proc read)
  // PID 3004 has a deep cyclic ancestor chain (cycle + >16 levels guard)
  await writeProc({ pid: 4001, comm: "loop-a", ppid: 4002, starttime: 100, rss: 256 });
  await writeProc({ pid: 4002, comm: "loop-b", ppid: 4001, starttime: 100, rss: 256 });
  await writeProc({
    pid: 3004,
    comm: "python3",
    ppid: 4001,
    starttime: 995000, // 50s uptime -> "50s"
    rss: 5120, // 20 MB
    cmdline: ["python3", "-m", "http.server", "8000"],
    cwd: "/work/py-demo",
    exe: "/usr/bin/python3",
  });

  // Chain of 20 ancestors to verify 16-level depth cap
  for (let i = 0; i < 20; i += 1) {
    await writeProc({
      pid: 5000 + i,
      comm: `lvl-${i}`,
      ppid: i === 0 ? 0 : 5000 + i - 1,
      starttime: 1000 + i,
      rss: 256,
    });
  }
  await writeProc({
    pid: 3005,
    comm: "node",
    ppid: 5019,
    starttime: 999000,
    rss: 2560,
    cmdline: ["node", "deep.js"],
    cwd: "/work/deep",
  });

  const ssOutput = [
    'LISTEN 0 511 127.0.0.1:4820 0.0.0.0:* users:(("node",pid=9999,fd=10))',
    'LISTEN 0 511 127.0.0.1:5173 0.0.0.0:* users:(("node",pid=3001,fd=21))',
    'LISTEN 0 128 0.0.0.0:6002 0.0.0.0:* users:(("secret-svc",pid=3002,fd=8))',
    'LISTEN 0 128 127.0.0.1:6003 0.0.0.0:* users:(("gone",pid=3003,fd=9))',
    'LISTEN 0 511 [::1]:8000 [::]:* users:(("python3",pid=3004,fd=11))',
    'LISTEN 0 511 127.0.0.1:8085 0.0.0.0:* users:(("node",pid=3005,fd=12))',
  ].join("\n");

  const nowMs = Date.UTC(2026, 11, 26, 12, 0, 0);
  const inspectedCalls: Array<{ cwd: string; agent?: string }> = [];

  const results = await scanListeningPortsLinux([4820], {
    execSs: async () => ssOutput,
    procRoot,
    pageSize: 4096,
    now: () => nowMs,
    inspectContext: async (cwd, agent) => {
      inspectedCalls.push({ cwd, agent });
      if (cwd === "/work/my-app-wt-linux") {
        return { harness: "Claude Code", gitBranch: "feat/linux" };
      }
      return undefined;
    },
  });

  // Port 4820 excluded; remaining 5 ports present and sorted by port
  assert.deepEqual(
    results.map((r) => r.port),
    [5173, 6002, 6003, 8000, 8085]
  );

  const vite = results.find((r) => r.port === 5173)!;
  assert.equal(vite.pid, 3001);
  assert.equal(vite.ppid, 200);
  assert.equal(vite.cwd, "/work/my-app-wt-linux");
  assert.equal(vite.executable, "/usr/bin/node");
  assert.equal(vite.command, "/usr/bin/node vite --port 5173");
  assert.equal(vite.memoryMB, 100);
  assert.equal(vite.uptimeSeconds, 200);
  assert.equal(vite.uptime, "3m");
  assert.equal(vite.startedAt, new Date(nowMs - 200_000).toISOString());
  assert.equal(vite.source, "Git Worktree");
  // Ancestor chain resolves Claude without leaking "--prompt top-secret"
  assert.deepEqual(vite.ancestorChain, ["zsh", "Claude", "systemd"]);
  assert.equal(vite.sessionContext?.gitBranch, "feat/linux");
  assert.ok(inspectedCalls.some((c) => c.cwd === "/work/my-app-wt-linux" && c.agent === "Claude"));

  // Vanished PID 3003 safely degrades without failing the scan
  const gone = results.find((r) => r.port === 6003)!;
  assert.equal(gone.cwd, "");
  assert.equal(gone.ppid, 0);
  assert.equal(gone.memoryMB, 0);
  assert.equal(gone.uptime, "刚刚");
  assert.equal(classifyPort(gone, []).safeToBatchKill, false);

  // Permission-denied PID 3002 degrades safely on POSIX
  if (process.platform !== "win32") {
    const restricted = results.find((r) => r.port === 6002)!;
    assert.equal(restricted.cwd, "");
    assert.equal(restricted.ppid, 0);
    assert.equal(restricted.memoryMB, 0);
  }

  // Cyclic ancestors terminate cleanly
  const py = results.find((r) => r.port === 8000)!;
  assert.deepEqual(py.ancestorChain, ["loop-a", "loop-b"]);
  assert.equal(py.memoryMB, 20);
  assert.equal(py.uptime, "50s");

  // Deep ancestor chain is capped at 16 levels
  const deep = results.find((r) => r.port === 8085)!;
  assert.ok(deep.ancestorChain);
  assert.equal(deep.ancestorChain.length, 16);
  assert.equal(deep.ancestorChain[0], "lvl-19");

  // Warm scan: remove cwd/cmdline for PID 3001 and bump RSS & uptime -> cache hit preserves cwd/command/startedAt while updating rss/uptime
  await rm(path.join(procRoot, "3001", "cwd"), { force: true });
  await rm(path.join(procRoot, "3001", "cmdline"), { force: true });
  await writeFile(path.join(procRoot, "uptime"), "10060.50 38200.00\n");
  await writeFile(
    path.join(procRoot, "3001", "stat"),
    buildProcStatLine({ pid: 3001, comm: "Web Content (2)", ppid: 200, starttime: 980000, rss: 30720 })
  );

  const warm = await scanListeningPortsLinux([4820], {
    execSs: async () => 'LISTEN 0 511 127.0.0.1:5173 0.0.0.0:* users:(("node",pid=3001,fd=21))',
    procRoot,
    pageSize: 4096,
    now: () => nowMs + 60_000,
    inspectContext: () => undefined,
  });
  assert.equal(warm.length, 1);
  assert.equal(warm[0].cwd, "/work/my-app-wt-linux");
  assert.equal(warm[0].command, "/usr/bin/node vite --port 5173");
  assert.equal(warm[0].startedAt, vite.startedAt);
  assert.equal(warm[0].memoryMB, 120);
  assert.equal(warm[0].uptimeSeconds, 260);
  assert.equal(warm[0].uptime, "4m");

  // PID reuse (same PID 3001 with new starttime) invalidates cache and reads new metadata
  await writeProc({
    pid: 3001,
    comm: "node",
    ppid: 1,
    starttime: 1005000,
    rss: 4096,
    cmdline: ["node", "new-server.js"],
    cwd: "/work/reused-linux-app",
    exe: "/usr/bin/node",
  });
  const reused = await scanListeningPortsLinux([4820], {
    execSs: async () => 'LISTEN 0 511 127.0.0.1:5173 0.0.0.0:* users:(("node",pid=3001,fd=21))',
    procRoot,
    pageSize: 4096,
    now: () => nowMs + 60_000,
    inspectContext: () => undefined,
  });
  assert.equal(reused[0].cwd, "/work/reused-linux-app");
  assert.equal(reused[0].command, "node new-server.js");
  assert.equal(reused[0].memoryMB, 16);

  const largePages = await scanListeningPortsLinux([], {
    execSs: async () => ssOutput, procRoot, pageSize: 16384, inspectContext: () => undefined,
  });
  assert.equal(largePages.find((p) => p.pid === 3001)?.memoryMB, 64);

  // Fallback to Darwin/lsof scanner when `ss` is unavailable (ENOENT)
  let fallbackCalledWith: number[] | null = null;
  const fallbackResult = await scanListeningPortsLinux([4820], {
    execSs: async () => {
      const err = new Error("spawn ss ENOENT") as NodeJS.ErrnoException;
      err.code = "ENOENT";
      throw err;
    },
    now: () => nowMs,
    inspectContext: () => ({ gitBranch: "fallback" }),
    fallbackScan: async (excluded, deps) => {
      assert.equal(deps?.now?.(), nowMs);
      assert.deepEqual(await deps?.inspectContext?.("/work/fallback"), { gitBranch: "fallback" });
      fallbackCalledWith = excluded;
      return [
        {
          port: 3000,
          pid: 7777,
          ppid: 1,
          processName: "node",
          command: "node app.js",
          cwd: "/work/fallback",
          memoryMB: 32,
          uptime: "5m",
          source: "本地终端进程",
        },
      ];
    },
  });
  assert.deepEqual(fallbackCalledWith, [4820]);
  assert.equal(fallbackResult.length, 1);
  assert.equal(fallbackResult[0].port, 3000);
});

test("normalizePathForCompare and formatUptimeSeconds handle POSIX and Windows paths cleanly", () => {
  assert.equal(normalizePathForCompare("/work/demo///", { caseInsensitive: false }), "/work/demo");
  assert.equal(normalizePathForCompare("/", { caseInsensitive: false }), "/");
  assert.equal(normalizePathForCompare("C:\\Users\\Dev\\App\\"), "c:/users/dev/app");
  assert.equal(normalizePathForCompare("c:/users/dev/app"), "c:/users/dev/app");
  assert.equal(normalizePathForCompare("C:\\"), "c:/");

  assert.equal(formatUptimeSeconds(undefined), "刚刚");
  assert.equal(formatUptimeSeconds(-5), "刚刚");
  assert.equal(formatUptimeSeconds(45), "45s");
  assert.equal(formatUptimeSeconds(134), "2m");
  assert.equal(formatUptimeSeconds(13330), "3h 42m");
  assert.equal(formatUptimeSeconds(187800), "2d 4h");
});

const netstatFixture = [
  "  Proto  Local Address   Foreign Address    State      PID",
  "  TCP    127.0.0.1:5173  0.0.0.0:0          LISTENING  201",
  "  TCP    [::1]:5173      [::]:0            LISTENING  201",
  "  TCP    [::]:3000       [::]:0            listening  202",
  "  TCP    0.0.0.0:3000    0.0.0.0:0         LISTENING  203",
  "  TCP    [::1]:8080      [::]:0            正在侦听   201",
  "  TCP    0.0.0.0:4820    0.0.0.0:0         EN ÉCOUTE  204",
  "  TCP    0.0.0.0:4000    0.0.0.0:0         LISTENING  0",
  "  TCP    0.0.0.0:4001    0.0.0.0:0         LISTENING  4",
  "  TCP    0.0.0.0:4002    0.0.0.0:0         TIME_WAIT  205",
  "  TCP    0.0.0.0:4003    0.0.0.0:0         ESTABLISHED 205",
  "  TCP    127.0.0.1:4004  127.0.0.1:5173    ESTABLISHED 206",
  "  TCP    0.0.0.0:65536   0.0.0.0:0         LISTENING  207",
  "  UDP    0.0.0.0:4005    *:*                          208",
].join("\r\n");

test("parseNetstatOutput filters non-listeners and reserved PIDs across locales and address families", () => {
  assert.deepEqual(parseNetstatOutput(netstatFixture), [
    { port: 3000, pid: 202, processName: "unknown" },
    { port: 4820, pid: 204, processName: "unknown" },
    { port: 5173, pid: 201, processName: "unknown" },
    { port: 8080, pid: 201, processName: "unknown" },
  ]);
});

const windowsNode = {
  ProcessId: 201, ParentProcessId: 101, Name: "node.exe",
  CommandLine: '"C:\\Program Files\\nodejs\\node.exe" dev --cwd="C:\\测试 App\\web"',
  ExecutablePath: "C:\\Program Files\\nodejs\\node.exe",
  WorkingSetSize: "1572864", CreationDate: "/Date(1700000000000)/",
};

test("parseWindowsProcessJson handles singletons, arrays, dates, malformed input and private ancestry", () => {
  const now = 1_700_000_125_000;
  const node = parseWindowsProcessJson("\ufeff" + JSON.stringify(windowsNode), now).get(201)!;
  assert.equal(node.startedAt, "2023-11-14T22:13:20.000Z");
  assert.equal(node.uptimeSeconds, 125);
  assert.equal(node.uptime, "2m");
  assert.equal(node.memoryMB, 2);
  const missing = parseWindowsProcessJson(JSON.stringify({ ...windowsNode, WorkingSetSize: null }));
  assert.equal(missing.get(201)?.memoryMB, 0);
  assert.equal(node.executable, windowsNode.ExecutablePath);
  assert.equal(node.cwd, "C:\\测试 App\\web");
  assert.deepEqual(node.ancestorChain, []);

  const rows = parseWindowsProcessJson(JSON.stringify([
    windowsNode,
    { ProcessId: 101, ParentProcessId: 102, Name: "cmd.exe", CommandLine: "cmd.exe /c private",
      CreationDate: "2023-11-14T23:13:20+01:00", WorkingSetSize: 0 },
    { ProcessId: 102, ParentProcessId: 201, Name: "node.exe",
      CommandLine: "node C:\\bin\\codex.js --prompt secret", CreationDate: "20231115061320.250000+480" },
    { ProcessId: 103, CommandLine: '"C:\\tools\\node.exe" script.js', CreationDate: "20231114221320" },
    { ProcessId: 104, Name: "node.exe", CommandLine: "node --cwd ./web", CreationDate: "invalid" },
    null, {}, { ProcessId: -1 },
  ]), now);
  assert.equal(rows.size, 5);
  const deep = Array.from({ length: 20 }, (_, i) => ({
    ProcessId: 200 + i, ParentProcessId: 201 + i, Name: "shell" + i + ".exe",
  }));
  assert.equal(parseWindowsProcessJson(JSON.stringify(deep), now).get(200)?.ancestorChain.length, 16);
  assert.deepEqual(rows.get(201)?.ancestorChain, ["cmd.exe", "Codex"]);
  assert.equal(rows.get(101)?.startedAt, node.startedAt);
  assert.equal(rows.get(101)?.memoryMB, 1);
  assert.equal(rows.get(102)?.startedAt, "2023-11-14T22:13:20.250Z");
  assert.equal(rows.get(103)?.startedAt, new Date(2023, 10, 14, 22, 13, 20).toISOString());
  assert.equal(rows.get(103)?.cwd, "");
  assert.equal(rows.get(104)?.cwd, "");
  assert.equal(rows.get(104)?.uptimeSeconds, undefined);
  for (const invalid of ["", "null", "{partial"]) {
    assert.equal(parseWindowsProcessJson(invalid).size, 0);
  }
});

const winPort: LiveProcessInfo = {
  pid: 2147483600, ppid: 100, port: 5173, command: "node.exe dev", processName: "node.exe",
  cwd: "c:/users/dev/app/web", memoryMB: 5, uptime: "1m", source: "",
};

test("infrastructure names only match binaries, not projects, executable directories or flags", () => {
  for (const cwd of ["/work/redis-ui", "/work/ollama-studio", "/work/docker", "C:\\projects\\postgres"]) {
    const dev = { ...winPort, cwd, processName: "node", executable: cwd + "/node",
      command: '"C:\\Program Files\\docker\\node.exe" dev --redis-url redis://host --cwd C:\\Windows\\System32' };
    assert.equal(classifyPort(dev, []).category, "dev_unmanaged");
  }
  for (const command of ['"C:\\Program Files\\Redis\\redis-server.exe" start', "/usr/bin/mongod"]) {
    assert.equal(classifyPort({ ...winPort, command }, []).category, "infra");
  }
  for (const processName of ["hugo.exe", "preview-rs.exe", "myapi.exe"]) {
    assert.equal(classifyPort({ ...winPort, cwd: "", processName, command: processName }, []).safeToBatchKill, true);
  }
});

test("Windows runtimes stay visible while system processes and databases cannot be batch killed", () => {
  for (const binary of ["node", "python", "python3", "go", "bun", "deno", "ruby", "java",
    "php", "cargo", "vite", "tsx", "uvicorn"]) {
    const processName = binary + ".EXE";
    assert.equal(isIgnoredSystemProcess(processName, 52000), false);
    const dev = classifyPort({ ...winPort, processName, cwd: "" }, []);
    assert.equal(dev.category, "dev_unmanaged");
    assert.equal(dev.safeToBatchKill, true);
  }

  for (const processName of ["System", "svchost.exe", "services.exe", "lsass", "WININIT.EXE",
    "spoolsv.exe", "SearchHost.exe", "MsMpEng.exe", "C:\\Windows\\System32\\svchost.exe"]) {
    assert.equal(isIgnoredSystemProcess(processName, 5173), true);
    assert.equal(classifyPort({ ...winPort, processName }, []).safeToBatchKill, false);
  }
  for (const patch of [
    { processName: "svchost.exe", executable: "C:\\Windows\\System32\\svchost.exe" },
    { processName: "postgres.exe" },
    { executable: "D:/WINDOWS/System32/node.exe" },
    { command: '"C:\\Windows\\SysWOW64\\node.exe" dev' },
  ]) {
    const infra = classifyPort({ ...winPort, ...patch, ancestorChain: ["Codex"] }, []);
    assert.equal(infra.category, "infra");
    assert.equal(infra.safeToBatchKill, false);
  }
});

test("Windows project paths respect drive casing, directory boundaries and unknown cwd", () => {
  const root = "C:\\Users\\dev\\App";
  const service = { port: winPort.port, cwd: root } as ServiceConfig;
  const projects = [{ id: "app", repo: root }] as Project[];
  const status = (cwd: string) =>
    reconcileServicesAndPorts([service], [{ ...winPort, cwd }], 4820).services[0].status;
  assert.equal(classifyPort(winPort, projects).matchedProjectId, "app");
  assert.equal(status(winPort.cwd), "online");
  assert.equal(status("C:\\Users\\DEV\\APP\\"), "online");
  assert.equal(status(""), "online");
  assert.equal(status("C:\\"), "online");
  for (const cwd of ["C:\\Users\\dev\\App2", "D:/users/dev/app", "c:/users/dev/other"]) {
    assert.equal(classifyPort({ ...winPort, cwd }, projects).matchedProjectId, undefined);
    assert.equal(status(cwd), "conflict");
  }
});

test("scanListeningPortsWin32 batches CIM and refreshes ancestry and stats without caching", async (t) => {
  clearPortProcessCache();
  t.after(clearPortProcessCache);
  let now = 1_700_000_125_000;
  let queries = 0;
  let listener = { ...windowsNode };
  let parentName = "Claude.exe";
  const probes: [string, string | undefined][] = [];
  const deps = {
    execNetstat: async () => netstatFixture,
    execCim: async () => {
      queries++;
      return JSON.stringify([
        listener,
        { ProcessId: 101, Name: parentName },
        { ProcessId: 202, Name: "python.exe", ParentProcessId: 100, CommandLine: "python -m http.server" },
      ]);
    },
    inspectContext: async (cwd: string, agent?: string) => {
      probes.push([cwd, agent]);
      return { gitBranch: "main" };
    },
    now: () => now,
  };
  const first = await scanListeningPortsWin32([4820], deps);
  assert.deepEqual(first.map((p) => p.port), [3000, 5173, 8080]);
  assert.equal(first[0].cwd, "");
  assert.equal(first[1].sessionContext?.gitBranch, "main");
  assert.equal(first[2].sessionContext?.gitBranch, "main");
  assert.equal(queries, 1);
  assert.deepEqual(probes, [["C:\\测试 App\\web", "Claude"]]);
  assert.equal(getPortProcessCacheSize(), 0);

  // Do not expose a shared mutable array through sibling listeners.
  first[1].ancestorChain?.push("untrusted");
  assert.deepEqual(first[2].ancestorChain, ["Claude"]);

  // Parent PID reuse is reflected immediately.
  parentName = "cmd.exe";
  listener.WorkingSetSize = "10485760";
  now += 3000;
  const warm = await scanListeningPortsWin32([4820], deps);
  assert.equal(queries, 2);
  assert.deepEqual(warm[1].ancestorChain, ["cmd.exe"]);
  assert.equal(warm[1].memoryMB, 10);
  assert.equal(warm[1].uptimeSeconds, 128);

  listener.CreationDate = "/Date(1700000127000)/";
  const reused = await scanListeningPortsWin32([4820], deps);
  assert.deepEqual(reused[1].ancestorChain, ["cmd.exe"]);
  assert.equal(reused[1].uptimeSeconds, 1);
  listener.CommandLine = "node --working-directory D:\\other";
  const changed = await scanListeningPortsWin32([4820], {
    ...deps, inspectContext: async () => { throw new Error("EACCES"); },
  });
  assert.equal(changed[1].cwd, "D:\\other");
  assert.equal(changed[1].sessionContext, undefined);

  const degraded = await scanListeningPortsWin32([4820], {
    ...deps, execCim: async () => { throw new Error("CIM timeout"); },
  });
  assert.equal(degraded.length, 3);
  assert.ok(degraded.every((p) => !p.cwd && !classifyPort(p, []).safeToBatchKill));
  const service = { port: 5173, cwd: "C:\\Project" } as ServiceConfig;
  assert.equal(reconcileServicesAndPorts([service], degraded, 4820).services[0].status, "online");

  now += 60_001;
  assert.deepEqual(await scanListeningPortsWin32([4820, 3000, 5173, 8080], deps), []);
  assert.equal(getPortProcessCacheSize(), 0);
  assert.deepEqual(await scanListeningPortsWin32([], {
    ...deps, execNetstat: async () => { throw new Error("ENOENT"); },
  }), []);
  assert.equal(queries, 4);
});

test("Skill CLI scans Windows, Linux and macOS, including ss fallback and Windows shell skip", async (t) => {
  const home = await mkdtemp(path.join(os.tmpdir(), "myon-scan-"));
  t.after(() => rm(home, { recursive: true, force: true }));
  await writeFile(path.join(home, ".bashrc"), "alias dev='node dev.js'");
  await writeFile(path.join(home, "manifest.json"), JSON.stringify({ services: [{ port: 8080 }] }));

  for (const name of ["justfile", "pyproject.toml", ".env"]) {
    const dir = path.join(home, "project-" + name);
    await mkdir(dir);
    await mkdir(path.join(dir, name)); // Reading the directory as a config file throws.
    if (name === ".env") {
      await writeFile(path.join(dir, "package.json"), JSON.stringify({ scripts: { dev: "vite --port 5555" } }));
    }
  }

  // Keep platform and OS command mocks confined to each invocation of the standalone Skill.
  const script = new URL("../../../../.agents/skills/myon/scripts/scan-services.mjs", import.meta.url);
  function scan(platform: string, ss?: string) {
    const setup = `
      import cp from "node:child_process";
      import fs from "node:fs";
      import { syncBuiltinESMExports } from "node:module";
      Object.defineProperty(process, "platform", { value: ${JSON.stringify(platform)} });
      const output = ${JSON.stringify({
        "netstat -ano -p TCP": netstatFixture + "\nTCP 0.0.0.0:8081 0.0.0.0:0 LISTENING 210",
        "ss -tlnpH": ss,
        "lsof -nP -iTCP -sTCP:LISTEN -F pcn": "p301\ncnode\nn*:3200\n",
        "lsof -a -d cwd -Fn -p 301": "p301\nn/work/demo\n",
      })};
      let queries = 0;
      cp.execFileSync = (cmd, args) => {
        if (cmd === "powershell.exe" && args.at(-1).includes("Get-CimInstance")) {
          if (++queries > 1) process.exitCode = 1;
          return JSON.stringify([
            { ProcessId: 201, Name: "node.exe", CommandLine: "node.exe dev" },
            { ProcessId: 202, Name: "python.exe", CommandLine: null },
            { ProcessId: 210, Name: "Svchost.EXE" },
          ]);
        }
        const key = [cmd, ...args].join(" ");
        if (!(key in output)) throw new Error("ENOENT " + key);
        if (cmd === "lsof") throw Object.assign(new Error("partial"), { status: 1, stdout: output[key] });
        return output[key];
      };
      const readlink = fs.readlinkSync;
      fs.readlinkSync = (file, ...args) => {
        if (file === "/proc/401/cwd") return "/work/web (deleted)";
        if (file === "/proc/402/cwd") throw new Error("EACCES");
        return readlink(file, ...args);
      };
      syncBuiltinESMExports();
    `;
    const stdout = execFileSync(process.execPath, [
      "--import", "data:text/javascript," + encodeURIComponent(setup),
      fileURLToPath(script), home, "--vault", home, "--json", "--scan-shell",
    ], { encoding: "utf8", timeout: 5000, env: { ...process.env, HOME: home, USERPROFILE: home } });
    return JSON.parse(stdout);
  }

  const windows = scan("win32");
  assert.deepEqual(windows.liveUnmanaged.map(({ port, pid }: LiveProcessInfo) => [port, pid]),
    [[3000, 202], [5173, 201]]);
  assert.deepEqual(windows.shellShortcuts, []);
  assert.deepEqual(windows.liveUnmanaged.map((p: LiveProcessInfo) => [p.processName, p.command]),
    [["python.exe", "python.exe"], ["node.exe", "node.exe dev"]]);
  assert.deepEqual(windows.offlineProjects.map((p: ServiceConfig) => p.port), [5555]);

  const linux = scan("linux", [
    'LISTEN 0 128 [::1]:5300 [::]:* users:(("node",pid=401,fd=5))',
    'LISTEN 0 128 *:5300 *:* users:(("node",pid=401,fd=6))',
    'LISTEN 0 128 127.0.0.1:5301 *:* users:(("python 3",pid=402,fd=7))',
    'LISTEN 0 128 *:5302 *:*',
  ].join("\n"));
  assert.deepEqual(linux.liveUnmanaged, [
    { port: 5300, pid: 401, processName: "node", command: "node", cwd: "/work/web" },
    { port: 5301, pid: 402, processName: "python 3", command: "python 3", cwd: "" },
  ]);
  assert.equal(linux.shellShortcuts.length, 1);
  const mac = scan("darwin");
  assert.deepEqual(mac.liveUnmanaged, [
    { port: 3200, pid: 301, processName: "node", command: "node", cwd: "/work/demo" },
  ]);
  assert.deepEqual(scan("linux").liveUnmanaged, mac.liveUnmanaged);
});
