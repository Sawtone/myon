import assert from "node:assert/strict";
import childProcess, { spawn } from "node:child_process";
import { once } from "node:events";
import { createServer } from "node:net";
import test, { type TestContext } from "node:test";
import { collectDescendantPids, stopProcessGracefully } from "./process.js";

test("collectDescendantPids returns only descendants, deepest first along each branch", () => {
  const pairs = [
    { pid: 9, ppid: 1 }, { pid: 10, ppid: 9 }, { pid: 11, ppid: 9 },
    { pid: 12, ppid: 10 }, { pid: 13, ppid: 10 }, { pid: 14, ppid: 12 },
    { pid: 15, ppid: 14 }, { pid: 16, ppid: 11 }, { pid: 13, ppid: 10 },
  ];
  const result = collectDescendantPids(10, pairs, 20);
  assert.deepEqual([...result].sort((a, b) => a - b), [12, 13, 14, 15]);
  assert.ok(result.indexOf(15) < result.indexOf(14));
  assert.ok(result.indexOf(14) < result.indexOf(12));
});

test("collectDescendantPids cuts cycles, unsafe PIDs, ambiguous edges and Myon's own subtree", () => {
  const pairs = [
    { pid: 10, ppid: 9 }, { pid: 9, ppid: 10 }, { pid: 11, ppid: 9 },
    { pid: 0, ppid: 10 }, { pid: 1, ppid: 10 }, { pid: -2, ppid: 10 },
    { pid: 12, ppid: 1 }, { pid: 13, ppid: 10 }, { pid: 14, ppid: 13 },
    { pid: 15, ppid: 14 }, { pid: 16, ppid: 10 }, { pid: 16, ppid: 11 },
    { pid: 17, ppid: 10 },
  ];
  assert.deepEqual(collectDescendantPids(10, pairs, 14), [17]);
  for (const root of [-1, 0, 1, 14]) assert.deepEqual(collectDescendantPids(root, pairs, 14), []);
});

test("stopProcessGracefully rejects invalid, self and parent PIDs before probing", async (t) => {
  const kill = t.mock.method(process, "kill", () => { throw new Error("unexpected signal"); });
  for (const pid of [-10, 0, 1, 2.5, NaN, 2 ** 32 + 1, process.pid, process.ppid]) {
    await assert.rejects(stopProcessGracefully(pid), /无效的目标进程 PID/);
  }
  assert.equal(kill.mock.callCount(), 0);
});

async function startNode(t: TestContext, code: string) {
  const child = spawn(process.execPath, ["-e", code], { stdio: ["ignore", "pipe", "inherit"] });
  t.after(() => {
    if (child.exitCode === null && child.signalCode === null) child.kill("SIGKILL");
  });
  const [line] = await once(child.stdout, "data", { signal: AbortSignal.timeout(5000) });
  return { child, readyPid: Number(String(line).trim()) };
}

test("stopProcessGracefully stops a real Node process and recognizes a second stop", async (t) => {
  const { child, readyPid } = await startNode(t, "setTimeout(() => {}, 10000); console.log(process.pid)");
  assert.equal(readyPid, child.pid);
  const result = await stopProcessGracefully(readyPid, undefined, 1000);
  // Windows console applications may require taskkill /F.
  if (process.platform === "win32" && result.forced) {
    assert.deepEqual(result, { stopped: true, forced: true, signal: "SIGKILL" });
  } else {
    assert.deepEqual(result, { stopped: true, forced: false, signal: "SIGTERM" });
  }
  if (process.platform !== "win32") assert.equal(child.signalCode, "SIGTERM");
  assert.deepEqual(await stopProcessGracefully(readyPid), { stopped: true, forced: false, signal: "ALREADY_EXITED" });
});

if (process.platform !== "win32") {
  test("POSIX escalates only the surviving descendant after its parent exits", async (t) => {
    const worker = 'process.on("SIGTERM", () => {}); setTimeout(() => {}, 10000); console.log(process.pid)';
    const { child, readyPid } = await startNode(t,
      `require("node:child_process").spawn(process.execPath, ["-e", ${JSON.stringify(worker)}], { stdio: "inherit" })`
    );
    assert.ok(readyPid > 1 && readyPid !== child.pid);
    const kill = t.mock.method(process, "kill");
    const result = await stopProcessGracefully(child.pid!, undefined, 300);
    assert.deepEqual(result, { stopped: true, forced: true, signal: "SIGKILL" });
    assert.deepEqual(kill.mock.calls.map((call) => call.arguments).filter(([, signal]) => signal !== 0), [
      [readyPid, "SIGTERM"], [child.pid, "SIGTERM"], [readyPid, "SIGKILL"],
    ]);
    assert.equal(child.signalCode, "SIGTERM");
  });
}

function mockPlatform(t: TestContext, value: NodeJS.Platform) {
  const original = Object.getOwnPropertyDescriptor(process, "platform")!;
  t.after(() => { Object.defineProperty(process, "platform", original); });
  Object.defineProperty(process, "platform", { value });
}

type Done = (err: Error | null, stdout?: string) => void;

test("POSIX EPERM on a child does not prevent SIGTERM reaching the parent", async (t) => {
  mockPlatform(t, "linux");
  const pid = 123456;
  t.mock.method(childProcess, "execFile", (file: string, args: string[], _opts: unknown, done: Done) => {
    assert.equal(file, "ps");
    assert.equal(args[0], "-eo");
    done(null, [process.pid + " 1 S self", "123456 1 S root", "123457 123456 S child"].join("\n"));
  });
  const signals: number[] = [];
  let alive = true;
  t.mock.method(process, "kill", (target: number, signal: number | string) => {
    if (!alive) throw Object.assign(new Error("gone"), { code: "ESRCH" });
    if (signal === 0) return true;
    signals.push(target);
    if (target !== pid) throw Object.assign(new Error("no permission"), { code: "EPERM" });
    alive = false;
    return true;
  });
  assert.equal((await stopProcessGracefully(pid)).stopped, true);
  assert.deepEqual(signals, [pid + 1, pid]);
});

test("port release checks a new listener even after the old PID exits", async (t) => {
  const server = createServer((socket) => socket.end());
  t.after(() => { if (server.listening) server.close(); });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const addr = server.address();
  assert.ok(addr && typeof addr === "object");
  const { readyPid } = await startNode(t, "setTimeout(() => {}, 10000); console.log(process.pid)");
  const result = await stopProcessGracefully(readyPid, addr.port);
  assert.equal(result.stopped, false);
  server.close();
  await once(server, "close");
  assert.equal((await stopProcessGracefully(readyPid, addr.port)).stopped, true);
});

test("Windows rejects an ancestor or unverifiable tree before invoking taskkill", async (t) => {
  mockPlatform(t, "win32");
  const pid = 123456;
  t.mock.method(process, "kill", () => true);
  const rows = [
    { ProcessId: process.pid, ParentProcessId: pid + 1 },
    { ProcessId: pid + 1, ParentProcessId: pid },
    { ProcessId: pid, ParentProcessId: 4 },
  ];
  t.mock.method(childProcess, "execFile", (file: string, args: string[], _opts: unknown, done: Done) => {
    assert.equal(file, "powershell.exe");
    assert.match(args.at(-1)!, /Get-CimInstance.*ProcessId,ParentProcessId/);
    done(null, JSON.stringify(rows));
  });
  await assert.rejects(stopProcessGracefully(pid), /祖先进程/);
  rows.shift();
  await assert.rejects(stopProcessGracefully(pid), /无法确认进程树/);
});

test("Windows takes one CIM snapshot and immediately forces a rejected /T", async (t) => {
  mockPlatform(t, "win32");
  const pid = 123456;
  let alive = true;
  let needsForce = false;
  let probes = 0;
  let snapshots = 0;
  t.mock.method(process, "kill", (target: number, signal: number) => {
    assert.equal(target, pid);
    assert.equal(signal, 0);
    probes++;
    if (!alive) throw Object.assign(new Error("gone"), { code: "ESRCH" });
    return true;
  });
  const calls: string[][] = [];
  t.mock.method(childProcess, "execFile", (file: string, args: string[], _opts: unknown, done: Done) => {
    if (file === "powershell.exe") {
      snapshots++;
      return done(null, JSON.stringify([
        { ProcessId: process.pid, ParentProcessId: process.ppid },
        { ProcessId: pid, ParentProcessId: 4 },
      ]));
    }
    calls.push([file, ...args]);
    if (args.includes("/F")) assert.equal(probes, 2); // initial PID probe and recheck, no grace polling
    alive = needsForce && !args.includes("/F");
    done(alive ? Object.assign(new Error("force required"), { code: 1 }) : null);
  });

  const graceful = ["taskkill", "/PID", String(pid), "/T"];
  assert.deepEqual(await stopProcessGracefully(pid), { stopped: true, forced: false, signal: "SIGTERM" });
  assert.deepEqual(await stopProcessGracefully(pid), { stopped: true, forced: false, signal: "ALREADY_EXITED" });
  assert.deepEqual(calls, [graceful]);
  alive = needsForce = true;
  probes = 0;
  assert.deepEqual(await stopProcessGracefully(pid, undefined, 100), { stopped: true, forced: true, signal: "SIGKILL" });
  assert.deepEqual(calls, [graceful, graceful, [...graceful, "/F"]]);
  assert.equal(snapshots, 2);
});

test("Windows verifies surviving descendants after taskkill exits with the root", async (t) => {
  mockPlatform(t, "win32");
  const pid = 123456;
  let rootAlive = true;
  t.mock.method(process, "kill", (target: number) => {
    if (!rootAlive && target === pid) throw Object.assign(new Error("gone"), { code: "ESRCH" });
    return true;
  });
  t.mock.method(childProcess, "execFile", (file: string, args: string[], _opts: unknown, done: Done) => {
    if (file === "powershell.exe") return done(null, JSON.stringify([
      { ProcessId: process.pid, ParentProcessId: process.ppid },
      { ProcessId: pid, ParentProcessId: 4 },
      { ProcessId: pid + 1, ParentProcessId: pid },
    ]));
    assert.equal(rootAlive, true);
    rootAlive = false;
    done(null);
  });
  assert.equal((await stopProcessGracefully(pid, undefined, 0)).stopped, false);
});
