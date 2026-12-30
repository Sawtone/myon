import { execFile } from "node:child_process";
import { readFile, readlink } from "node:fs/promises";
import path from "node:path";
import { promisify } from "node:util";
import type { LiveProcessInfo } from "@myon/shared";
import { inspectProcessContextAsync } from "../session.js";
import {
  assembleLivePorts,
  getCachedPidMetadata,
  matchAgentInCommand,
  prunePidMetadataCache,
  setCachedPidMetadata,
  type CachedPidMetadata,
  type RawLsofEntry,
} from "./common.js";
import { scanListeningPortsDarwin, type ScanListeningPortsDeps } from "./darwin.js";

const execFileAsync = promisify(execFile);

const DEFAULT_CLK_TCK = 100;
const DEFAULT_PAGE_SIZE = 4096;
const MAX_ANCESTOR_DEPTH = 16;

let pageSizePromise: Promise<number> | undefined;

function systemPageSize(): Promise<number> {
  return pageSizePromise ??= execFileAsync("getconf", ["PAGESIZE"], { timeout: 1500 })
    .then(({ stdout }) => {
      const size = Number(stdout.trim());
      return Number.isSafeInteger(size) && size > 0 ? size : DEFAULT_PAGE_SIZE;
    })
    .catch(() => DEFAULT_PAGE_SIZE);
}

export interface ParsedProcStat {
  pid: number;
  comm: string;
  state: string;
  ppid: number;
  starttime: number;
  rss: number;
}

export interface ScanListeningPortsLinuxDeps extends ScanListeningPortsDeps {
  execSs?: () => Promise<string>;
  procRoot?: string;
  clkTck?: number;
  pageSize?: number;
  fallbackScan?: (excludePorts: number[], deps?: ScanListeningPortsDeps) => Promise<LiveProcessInfo[]>;
}

/**
 * Pure parser for `ss -tlnpH` output.
 * Supports IPv4, IPv6, wildcards, interface-scoped addresses, multi-process `users:(...)`,
 * and permission-hidden lines (without `users:` info).
 */
export function parseSsOutput(stdout: string): RawLsofEntry[] {
  const byPort = new Map<number, RawLsofEntry>();
  const userTupleRe = /\("((?:\\.|[^"\\])*)",pid=(\d+)(?:,fd=\d+)?\)/g;

  for (const rawLine of stdout.split("\n")) {
    const line = rawLine.trim();
    if (!line) continue;

    // Columns for `ss -tlnpH`: State Recv-Q Send-Q LocalAddress:Port PeerAddress:Port [Process]
    const match = line.match(/^(?:tcp\s+)?LISTEN\s+\d+\s+\d+\s+(\S+)\s+\S+(?:\s+(.*))?$/);
    if (!match) continue;

    const localAddr = match[1];
    const processCol = match[2];
    if (!processCol) continue;

    const portMatch = localAddr.match(/:(\d+)$/);
    if (!portMatch) continue;
    const port = Number.parseInt(portMatch[1], 10);
    if (!Number.isFinite(port) || port <= 0 || port > 65535) continue;

    userTupleRe.lastIndex = 0;
    let tupleMatch: RegExpExecArray | null;
    while ((tupleMatch = userTupleRe.exec(processCol)) !== null) {
      const pid = Number.parseInt(tupleMatch[2], 10);
      if (!Number.isFinite(pid) || pid <= 0) continue;
      if (!byPort.has(port)) {
        const processName = tupleMatch[1].replace(/\\(.)/g, "$1") || "unknown";
        byPort.set(port, { pid, processName, port });
      }
    }
  }

  return [...byPort.values()].sort((a, b) => a.port - b.port);
}

/**
 * Pure parser for Linux `/proc/<pid>/stat`.
 * Uses `lastIndexOf(")")` to safely handle process names (`comm`) containing spaces or parentheses.
 */
export function parseProcStat(statContent: string): ParsedProcStat | null {
  const trimmed = statContent.trim();
  if (!trimmed) return null;

  const firstParen = trimmed.indexOf("(");
  const lastParen = trimmed.lastIndexOf(")");
  if (firstParen <= 0 || lastParen <= firstParen) return null;

  const pid = Number.parseInt(trimmed.slice(0, firstParen).trim(), 10);
  if (!Number.isFinite(pid) || pid <= 0) return null;

  const comm = trimmed.slice(firstParen + 1, lastParen);
  const rest = trimmed.slice(lastParen + 1).trim();
  if (!rest) return null;

  const fields = rest.split(/\s+/);
  // 0-based indices after `(comm)`:
  // [0]=state (field 3), [1]=ppid (field 4), [19]=starttime (field 22), [21]=rss (field 24)
  if (fields.length < 22) return null;

  const state = fields[0];
  const ppid = Number.parseInt(fields[1], 10);
  const starttime = Number.parseInt(fields[19], 10);
  const rss = Number.parseInt(fields[21], 10);

  if (
    !Number.isFinite(ppid) ||
    ppid < 0 ||
    !Number.isFinite(starttime) ||
    starttime < 0 ||
    !Number.isFinite(rss) ||
    rss < 0
  ) {
    return null;
  }

  return { pid, comm, state, ppid, starttime, rss };
}

async function execSsListening(): Promise<string> {
  const { stdout } = await execFileAsync("ss", ["-tlnpH"], {
    timeout: 3000,
    maxBuffer: 4 * 1024 * 1024,
  });
  return stdout;
}

async function readSystemUptimeSeconds(procRoot: string): Promise<number | undefined> {
  try {
    const content = await readFile(path.join(procRoot, "uptime"), "utf8");
    const first = Number.parseFloat(content.trim().split(/\s+/)[0] || "");
    return Number.isFinite(first) && first >= 0 ? first : undefined;
  } catch {
    return undefined;
  }
}

async function readProcStatFile(procRoot: string, pid: number): Promise<ParsedProcStat | null> {
  try {
    const content = await readFile(path.join(procRoot, String(pid), "stat"), "utf8");
    return parseProcStat(content);
  } catch {
    return null;
  }
}

async function readProcCmdlineFile(procRoot: string, pid: number): Promise<string> {
  try {
    const raw = await readFile(path.join(procRoot, String(pid), "cmdline"), "utf8");
    return raw.replace(/\0+$/, "").split("\0").filter(Boolean).join(" ").trim();
  } catch {
    return "";
  }
}

async function readProcLinkFile(
  procRoot: string,
  pid: number,
  name: "cwd" | "exe"
): Promise<string> {
  try {
    const target = await readlink(path.join(procRoot, String(pid), name));
    const cleaned = target.replace(/ \(deleted\)$/, "").trim();
    return cleaned.startsWith("/") ? cleaned : "";
  } catch {
    return "";
  }
}

function isLinuxCachedPidValid(
  cached: CachedPidMetadata,
  stat: ParsedProcStat | null
): boolean {
  if (!stat) return false;
  if (!cached.startToken) return false;
  return cached.startToken === String(stat.starttime) && cached.comm === stat.comm;
}

export async function scanListeningPortsLinux(
  excludePorts: number[] = [],
  deps?: ScanListeningPortsLinuxDeps
): Promise<LiveProcessInfo[]> {
  const excluded = new Set(excludePorts);
  const execSs = deps?.execSs ?? execSsListening;
  const procRoot = deps?.procRoot ?? "/proc";
  const clkTck = deps?.clkTck ?? DEFAULT_CLK_TCK;
  const fallbackScan = deps?.fallbackScan ?? scanListeningPortsDarwin;
  const inspectCtx = deps?.inspectContext ?? inspectProcessContextAsync;
  const nowMs = (deps?.now ?? Date.now)();

  let stdout: string;
  try {
    stdout = await execSs();
  } catch {
    // Gracefully fall back to lsof + ps when `ss` is missing (ENOENT) or fails
    return fallbackScan(excludePorts, deps);
  }

  const entries = parseSsOutput(stdout).filter((e) => !excluded.has(e.port));
  const processNameByPid = new Map<number, string>();
  for (const entry of entries) {
    if (!processNameByPid.has(entry.pid)) {
      processNameByPid.set(entry.pid, entry.processName);
    }
  }
  const pids = [...processNameByPid.keys()];
  const activePidSet = new Set(pids);

  if (!pids.length) {
    prunePidMetadataCache(activePidSet, nowMs);
    return [];
  }

  const [pageSize, systemUptimeSeconds, statEntries] = await Promise.all([
    deps?.pageSize ?? systemPageSize(),
    readSystemUptimeSeconds(procRoot),
    Promise.all(pids.map(async (pid) => [pid, await readProcStatFile(procRoot, pid)] as const)),
  ]);

  const statByPid = new Map<number, ParsedProcStat | null>(statEntries);
  const resolvedMeta = new Map<number, CachedPidMetadata>();
  const missPids: number[] = [];

  for (const pid of pids) {
    const stat = statByPid.get(pid) ?? null;
    const cached = getCachedPidMetadata(pid);
    if (cached && isLinuxCachedPidValid(cached, stat)) {
      cached.seenAt = nowMs;
      setCachedPidMetadata(pid, cached);
      resolvedMeta.set(pid, cached);
    } else {
      missPids.push(pid);
    }
  }

  if (missPids.length > 0) {
    // Per-scan memo for ancestor /proc reads to avoid redundant I/O when siblings share parents
    const ancestorMemo = new Map<number, Promise<{ stat: ParsedProcStat | null; cmdline: string }>>();
    const loadAncestor = (ancestorPid: number) => {
      let pending = ancestorMemo.get(ancestorPid);
      if (!pending) {
        pending = Promise.all([
          statByPid.has(ancestorPid)
            ? Promise.resolve(statByPid.get(ancestorPid) ?? null)
            : readProcStatFile(procRoot, ancestorPid),
          readProcCmdlineFile(procRoot, ancestorPid),
        ]).then(([stat, cmdline]) => ({ stat, cmdline }));
        ancestorMemo.set(ancestorPid, pending);
      }
      return pending;
    };

    const resolveAncestorChain = async (pid: number, initialPpid: number): Promise<string[]> => {
      const chain: string[] = [];
      const seen = new Set<number>([pid]);
      let current = initialPpid;
      while (current > 0 && !seen.has(current) && chain.length < MAX_ANCESTOR_DEPTH) {
        seen.add(current);
        const { stat, cmdline } = await loadAncestor(current);
        if (!stat) break;
        const cli = matchAgentInCommand(cmdline);
        chain.push(cli || stat.comm);
        current = stat.ppid;
      }
      return chain;
    };

    await Promise.all(
      missPids.map(async (pid) => {
        const stat = statByPid.get(pid) ?? null;
        const processName = processNameByPid.get(pid) || stat?.comm || "unknown";
        const [cwd, exe, cmdline, ancestorChain] = await Promise.all([
          readProcLinkFile(procRoot, pid, "cwd"),
          readProcLinkFile(procRoot, pid, "exe"),
          readProcCmdlineFile(procRoot, pid),
          stat && stat.ppid > 0 ? resolveAncestorChain(pid, stat.ppid) : Promise.resolve([]),
        ]);

        const uptimeSeconds =
          systemUptimeSeconds !== undefined && stat
            ? Math.max(0, Math.floor(systemUptimeSeconds - stat.starttime / clkTck))
            : undefined;
        const startedAt =
          uptimeSeconds !== undefined
            ? new Date(Math.round((nowMs - uptimeSeconds * 1000) / 1000) * 1000).toISOString()
            : undefined;

        const command = cmdline || stat?.comm || processName;
        const meta: CachedPidMetadata = {
          processName,
          cwd,
          command,
          executable: exe || stat?.comm || undefined,
          ppid: stat?.ppid ?? 0,
          ancestorChain,
          startedAt,
          startToken: stat ? String(stat.starttime) : undefined,
          comm: stat?.comm,
          seenAt: nowMs,
        };
        resolvedMeta.set(pid, meta);
        if (stat) {
          setCachedPidMetadata(pid, meta);
        }
      })
    );
  }

  prunePidMetadataCache(activePidSet, nowMs);

  return assembleLivePorts(entries, (pid) => {
    const stat = statByPid.get(pid);
    return {
      ...resolvedMeta.get(pid),
      memoryMB: stat ? Math.max(1, Math.round((stat.rss * pageSize) / (1024 * 1024))) : 0,
      uptimeSeconds: systemUptimeSeconds !== undefined && stat
        ? Math.max(0, Math.floor(systemUptimeSeconds - stat.starttime / clkTck))
        : undefined,
    };
  }, inspectCtx);
}
