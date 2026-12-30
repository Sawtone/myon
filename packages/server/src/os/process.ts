import childProcess from "node:child_process";
import { createConnection } from "node:net";
import type { KillSignal } from "@myon/shared";

function sleep(ms: number): Promise<void> {
  return new Promise((r) => setTimeout(r, ms));
}

function isPidAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    const code = (err as NodeJS.ErrnoException).code;
    if (code === "ESRCH") return false;
    if (code === "EPERM") return true;
    throw err;
  }
}

interface PidPair {
  pid: number;
  ppid: number;
}

function validPid(pid: number): boolean {
  return Number.isInteger(pid) && pid > 1 && pid <= 0x7fffffff;
}

function lineage(pid: number, rows: ReadonlyMap<number, PidPair>): Set<number> {
  const seen = new Set<number>();
  while (validPid(pid) && !seen.has(pid)) {
    seen.add(pid);
    pid = rows.get(pid)?.ppid ?? 0;
  }
  return seen;
}

/** Return descendants in child-before-parent order, never a process group. */
export function collectDescendantPids(rootPid: number, pairs: readonly PidPair[], selfPid: number): number[] {
  if (!validPid(rootPid) || rootPid === selfPid) return [];
  const rows = new Map<number, PidPair>();
  for (const row of pairs) {
    if (!validPid(row.pid)) continue;
    const previous = rows.get(row.pid);
    // Conflicting parents cannot establish that a process belongs to this tree.
    rows.set(row.pid, previous && previous.ppid !== row.ppid ? { pid: row.pid, ppid: 0 } : row);
  }

  const children = new Map<number, number[]>();
  for (const { pid, ppid } of rows.values()) {
    const siblings = children.get(ppid) ?? [];
    siblings.push(pid);
    children.set(ppid, siblings);
  }

  const seen = lineage(rootPid, rows);
  for (const pid of lineage(selfPid, rows)) seen.add(pid);
  const stack = [rootPid];
  const descendants: number[] = [];
  while (stack.length) {
    const parent = stack.pop()!;
    for (const child of children.get(parent) ?? []) {
      if (seen.has(child)) continue;
      seen.add(child);
      descendants.push(child);
      stack.push(child);
    }
  }
  return descendants.reverse();
}

interface ProcessRow extends PidPair {
  started: string;
  zombie: boolean;
}

function snapshotOutput(file: string, args: string[], timeoutMs = 3000): Promise<string> {
  return new Promise((resolve, reject) => {
    childProcess.execFile(file, args, {
      windowsHide: true,
      timeout: timeoutMs,
      maxBuffer: 4 * 1024 * 1024,
      env: { ...process.env, LC_ALL: "C" },
    }, (err, stdout) => err ? reject(err) : resolve(stdout));
  });
}

async function windowsSnapshot(): Promise<Map<number, PidPair>> {
  const query = "Get-CimInstance Win32_Process -Property ProcessId,ParentProcessId " +
    "| Select-Object ProcessId,ParentProcessId | ConvertTo-Json -Compress";
  const stdout = await snapshotOutput("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command", query], 10_000);
  const json = JSON.parse(stdout.trim());
  const rows = new Map<number, PidPair>();
  for (const row of Array.isArray(json) ? json : [json]) {
    const pid = Number(row?.ProcessId);
    const ppid = Number(row?.ParentProcessId);
    if (validPid(pid) && Number.isInteger(ppid) && ppid >= 0) rows.set(pid, { pid, ppid });
  }
  if (!rows.has(process.pid)) throw new Error("无法确认进程树，已取消停止操作");
  return rows;
}

async function processSnapshot(): Promise<Map<number, ProcessRow>> {
  const stdout = await snapshotOutput("ps", ["-eo", "pid=,ppid=,stat=,lstart="]);
  const rows = new Map<number, ProcessRow>();
  for (const line of stdout.split("\n")) {
    const match = line.trim().match(/^(\d+)\s+(\d+)\s+(\S+)\s+(.+)$/);
    if (!match) continue;
    const pid = Number(match[1]);
    rows.set(pid, { pid, ppid: Number(match[2]), zombie: match[3].startsWith("Z"), started: match[4] });
  }
  if (!rows.has(process.pid)) throw new Error("无法确认进程树，已取消停止操作");
  return rows;
}

function signalProcesses(pids: number[], signal: "SIGTERM" | "SIGKILL"): number[] {
  const pending: number[] = [];
  for (const pid of pids) {
    try {
      process.kill(pid, signal);
    } catch (err) {
      const code = (err as NodeJS.ErrnoException).code;
      if (code === "ESRCH") continue;
      // Keep inaccessible children in the exit check, but still signal their parent.
      if (code !== "EPERM") throw new Error(`发送停止信号失败：${(err as Error).message}`);
    }
    pending.push(pid);
  }
  return pending;
}

function taskkill(pid: number, force: boolean): Promise<boolean> {
  const args = ["/PID", String(pid), "/T"];
  if (force) args.push("/F");
  return new Promise((resolve, reject) => {
    childProcess.execFile("taskkill", args, { windowsHide: true, timeout: 3000 }, (err) => {
      if (err && typeof err.code === "string") reject(err);
      else resolve(!err);
    });
  });
}

async function waitForExit(pids: number[], waitMs: number, original?: Map<number, ProcessRow>) {
  const deadline = Date.now() + waitMs;
  let remaining = pids.filter(isPidAlive);
  while (remaining.length && Date.now() < deadline) {
    await sleep(Math.min(100, deadline - Date.now()));
    remaining = remaining.filter(isPidAlive);
  }
  if (!original || !remaining.length) return remaining;

  // A surviving child may have been reparented. Its start time stays the same.
  const current = await processSnapshot();
  return remaining.filter((pid) => {
    const row = current.get(pid);
    return row && !row.zombie && row.started === original.get(pid)?.started;
  });
}

function loopbackFree(host: string, port: number, timeout: number): Promise<boolean> {
  return new Promise((resolve) => {
    const socket = createConnection({ host, port });
    function finish(free: boolean) {
      socket.destroy();
      resolve(free);
    }
    socket.setTimeout(timeout, () => finish(false));
    socket.once("connect", () => finish(false));
    socket.once("error", (err: NodeJS.ErrnoException) => {
      // A disabled address family cannot be listening. Other failures are inconclusive.
      finish(["ECONNREFUSED", "EAFNOSUPPORT", "EADDRNOTAVAIL", "ENETUNREACH"].includes(err.code ?? ""));
    });
  });
}

async function waitForPortRelease(port?: number, maxMs = 450): Promise<boolean> {
  if (!port) return true;
  const deadline = Date.now() + maxMs;
  do {
    const timeout = Math.max(1, Math.min(90, deadline - Date.now()));
    const free = await Promise.all(["127.0.0.1", "::1"].map((host) => loopbackFree(host, port, timeout)));
    if (free.every(Boolean)) return true;
    if (Date.now() < deadline) await sleep(Math.min(90, deadline - Date.now()));
  } while (Date.now() < deadline);
  return false;
}

export async function stopProcessGracefully(
  pid: number,
  port?: number,
  graceMs = 2600
): Promise<{ stopped: boolean; forced: boolean; signal: KillSignal }> {
  if (!validPid(pid) || pid === process.pid || pid === process.ppid) {
    throw new Error("无效的目标进程 PID");
  }
  const exited = async () => ({
    stopped: await waitForPortRelease(port), forced: false, signal: "ALREADY_EXITED" as const,
  });
  if (!isPidAlive(pid)) return exited();

  const posix = process.platform === "win32" ? undefined : await processSnapshot();
  const snapshot = posix ?? await windowsSnapshot();
  if (lineage(process.pid, snapshot).has(pid)) throw new Error("不能停止 Myon 的祖先进程");
  if (!snapshot.has(pid)) {
    if (isPidAlive(pid)) throw new Error("无法确认目标进程，已取消停止操作");
    return exited();
  }
  if (posix?.get(pid)?.zombie) return exited();
  const children = collectDescendantPids(pid, [...snapshot.values()], process.pid);
  let targets = [...children.filter((id) => !posix?.get(id)?.zombie), pid];
  if (posix) {
    targets = signalProcesses(targets, "SIGTERM");
    if (!targets.length) return exited();
  } else if (!await taskkill(pid, false)) {
    // Console applications often reject the graceful request immediately.
    graceMs = 0;
  }

  let remaining = await waitForExit(targets, graceMs, posix);
  let forced = false;
  if (remaining.length) {
    if (posix) {
      remaining = signalProcesses(remaining, "SIGKILL");
      forced = remaining.length > 0;
    } else if (remaining.includes(pid)) {
      await taskkill(pid, true);
      forced = true;
    }
    // Windows /T can leave children behind. Verify them even when the root is gone.
    remaining = await waitForExit(remaining, 900, posix);
  }
  const stopped = !remaining.length && await waitForPortRelease(port);
  return { stopped, forced, signal: forced ? "SIGKILL" : "SIGTERM" };
}
