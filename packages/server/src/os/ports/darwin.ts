import { execFile } from "node:child_process";
import { promisify } from "node:util";
import type { LiveProcessInfo, ProcessSessionContext } from "@myon/shared";
import { inspectProcessContextAsync } from "../session.js";
import {
  ancestorPids,
  ancestry,
  assembleLivePorts,
  getCachedPidMetadata,
  isCachedPidValid,
  prunePidMetadataCache,
  setCachedPidMetadata,
  type CachedPidMetadata,
  type ParsedProcessStats,
  type ProcessTreeNode,
  type RawLsofEntry,
} from "./common.js";

const execFileAsync = promisify(execFile);

/**
 * Pure parser for `lsof -nP -iTCP -sTCP:LISTEN -F pcn` output (testable without OS exec).
 */
export function parseLsofOutput(stdout: string): RawLsofEntry[] {
  const byPort = new Map<number, RawLsofEntry>();
  let curPid = 0;
  let curCmd = "";

  for (const rawLine of stdout.split("\n")) {
    const line = rawLine.trim();
    if (!line) continue;
    const tag = line[0];
    const val = line.slice(1);
    if (tag === "p") {
      curPid = Number.parseInt(val, 10) || 0;
    } else if (tag === "c") {
      curCmd = val;
    } else if (tag === "n" && curPid > 0) {
      // Examples: "127.0.0.1:4351", "*:3000", "[::1]:5173"
      const m = val.match(/:(\d+)$/);
      if (!m) continue;
      const port = Number.parseInt(m[1], 10);
      if (port > 0 && !byPort.has(port)) {
        byPort.set(port, { pid: curPid, processName: curCmd || "unknown", port });
      }
    }
  }

  return [...byPort.values()].sort((a, b) => a.port - b.port);
}

export function parseEtimeSeconds(etime: string): number | undefined {
  const clean = etime.trim();
  if (!clean) return undefined;
  const dayMatch = clean.match(/^(\d+)-(\d+):(\d+):(\d+)$/);
  if (dayMatch) {
    return (
      Number(dayMatch[1]) * 86400 +
      Number(dayMatch[2]) * 3600 +
      Number(dayMatch[3]) * 60 +
      Number(dayMatch[4])
    );
  }
  const parts = clean.split(":").map((x) => Number.parseInt(x, 10));
  if (parts.some((n) => Number.isNaN(n))) return undefined;
  if (parts.length === 3) return parts[0] * 3600 + parts[1] * 60 + parts[2];
  if (parts.length === 2) return parts[0] * 60 + parts[1];
  return undefined;
}

export function formatEtime(etime: string): string {
  const clean = etime.trim();
  if (!clean) return "刚刚";
  // Formats: "mm:ss", "hh:mm:ss", "d-hh:mm:ss"
  const dayMatch = clean.match(/^(\d+)-(\d+):(\d+):(\d+)$/);
  if (dayMatch) return `${dayMatch[1]}d ${Number(dayMatch[2])}h`;
  const parts = clean.split(":").map((x) => Number.parseInt(x, 10));
  if (parts.length === 3) {
    return parts[0] > 0 ? `${parts[0]}h ${parts[1]}m` : `${parts[1]}m`;
  }
  if (parts.length === 2) {
    return parts[0] > 0 ? `${parts[0]}m` : `${parts[1]}s`;
  }
  return clean;
}

export function parseProcessStatsOutput(
  stdout: string,
  nowMs = Date.now()
): Map<number, ParsedProcessStats> {
  const map = new Map<number, ParsedProcessStats>();
  for (const raw of stdout.split("\n")) {
    const line = raw.trim();
    if (!line) continue;
    // With LC_ALL=C, lstart= outputs 5 tokens: "Fri Dec 25 14:32:10 2026"
    const withStart = line.match(
      /^(\d+)\s+(\d+)\s+(\S+)\s+([A-Z][a-z]{2}\s+[A-Z][a-z]{2}\s+\d{1,2}\s+\d{2}:\d{2}:\d{2}\s+\d{4})\s+(.*)$/
    );
    if (withStart) {
      const pid = Number.parseInt(withStart[1], 10);
      const rssKB = Number.parseInt(withStart[2], 10) || 0;
      const etime = withStart[3];
      const uptimeSeconds = parseEtimeSeconds(etime);
      const parsedStart = Date.parse(withStart[4]);
      const startedAt = Number.isNaN(parsedStart)
        ? uptimeSeconds !== undefined
          ? new Date(nowMs - uptimeSeconds * 1000).toISOString()
          : undefined
        : new Date(parsedStart).toISOString();
      map.set(pid, {
        rssMB: Math.max(1, Math.round(rssKB / 1024)),
        uptime: formatEtime(etime),
        uptimeSeconds,
        startedAt,
        command: withStart[5].trim(),
      });
      continue;
    }

    // Fallback when lstart is absent
    const m = line.match(/^(\d+)\s+(\d+)\s+(\S+)\s+(.*)$/);
    if (!m) continue;
    const pid = Number.parseInt(m[1], 10);
    const rssKB = Number.parseInt(m[2], 10) || 0;
    const uptimeSeconds = parseEtimeSeconds(m[3]);
    map.set(pid, {
      rssMB: Math.max(1, Math.round(rssKB / 1024)),
      uptime: formatEtime(m[3]),
      uptimeSeconds,
      startedAt:
        uptimeSeconds !== undefined ? new Date(nowMs - uptimeSeconds * 1000).toISOString() : undefined,
      command: m[4].trim(),
    });
  }
  return map;
}

export function parseProcessTree(stdout: string): Map<number, ProcessTreeNode> {
  const tree = new Map<number, ProcessTreeNode>();
  for (const line of stdout.split("\n")) {
    const match = line.trim().match(/^(\d+)\s+(\d+)\s+(.+)$/);
    if (match) tree.set(Number(match[1]), { ppid: Number(match[2]), executable: match[3] });
  }
  return tree;
}

export interface ScanListeningPortsDeps {
  listListening?: () => Promise<string>;
  fetchStats?: (pids: number[]) => Promise<Map<number, ParsedProcessStats>>;
  fetchCwds?: (pids: number[]) => Promise<Map<number, string>>;
  fetchTree?: () => Promise<Map<number, ProcessTreeNode>>;
  inspectContext?: (
    cwd: string,
    agentName?: string,
    opts?: { homeDir?: string; bypassCache?: boolean }
  ) => ProcessSessionContext | undefined | Promise<ProcessSessionContext | undefined>;
  now?: () => number;
}

async function fetchProcessStats(pids: number[]): Promise<Map<number, ParsedProcessStats>> {
  if (!pids.length) return new Map();
  const { stdout } = await execFileAsync(
    "ps",
    ["-o", "pid=,rss=,etime=,lstart=,args=", "-p", pids.join(",")],
    { timeout: 2500, env: { ...process.env, LC_ALL: "C" } }
  );
  return parseProcessStatsOutput(stdout);
}

// lsof may exit 1 when just one of the requested processes disappears.
function partialStdout(error: unknown): string {
  const stdout = (error as { stdout?: unknown } | null)?.stdout;
  return typeof stdout === "string" || Buffer.isBuffer(stdout) ? stdout.toString() : "";
}

function parseCwds(stdout: string): Map<number, string> {
  const map = new Map<number, string>();
  let curPid = 0;
  for (const line of stdout.split("\n")) {
    if (line[0] === "p") {
      curPid = Number.parseInt(line.slice(1), 10) || 0;
    } else if (line.startsWith("n/") && curPid > 0 && !line.includes("info error:")) {
      map.set(curPid, line.slice(1));
    }
  }
  return map;
}

async function fetchProcessCwds(pids: number[]): Promise<Map<number, string>> {
  const { stdout } = await execFileAsync(
    "lsof", ["-a", "-d", "cwd", "-Fn", "-p", pids.join(",")], { timeout: 2500 }
  );
  return parseCwds(stdout);
}

async function listListeningTcpStdout(): Promise<string> {
  const { stdout } = await execFileAsync(
    "lsof",
    ["-nP", "-iTCP", "-sTCP:LISTEN", "-F", "pcn"],
    { timeout: 3000, maxBuffer: 4 * 1024 * 1024 }
  );
  return stdout;
}

async function fetchProcessTree(): Promise<Map<number, ProcessTreeNode>> {
  const { stdout } = await execFileAsync("ps", ["-eo", "pid=,ppid=,comm="], {
    timeout: 2500,
    maxBuffer: 4 * 1024 * 1024,
  });
  return parseProcessTree(stdout);
}

export async function scanListeningPortsDarwin(
  excludePorts: number[] = [],
  deps?: ScanListeningPortsDeps
): Promise<LiveProcessInfo[]> {
  const excluded = new Set(excludePorts);
  const listListening = deps?.listListening ?? listListeningTcpStdout;
  const fetchStats = deps?.fetchStats ?? fetchProcessStats;
  const fetchCwds = deps?.fetchCwds ?? fetchProcessCwds;
  const fetchTree = deps?.fetchTree ?? fetchProcessTree;
  const inspectCtx = deps?.inspectContext ?? inspectProcessContextAsync;
  const nowMs = (deps?.now ?? Date.now)();

  try {
    const stdout = await listListening().catch(partialStdout);
    const entries = parseLsofOutput(stdout).filter((e) => !excluded.has(e.port));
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

    const listeningStats = await fetchStats(pids).catch(() => new Map<number, ParsedProcessStats>());
    const resolvedMeta = new Map<number, CachedPidMetadata>();
    const missPids: number[] = [];

    for (const pid of pids) {
      const processName = processNameByPid.get(pid) || "unknown";
      const stats = listeningStats.get(pid);
      const cached = getCachedPidMetadata(pid);
      if (cached && isCachedPidValid(cached, processName, stats)) {
        cached.seenAt = nowMs;
        setCachedPidMetadata(pid, cached);
        resolvedMeta.set(pid, cached);
      } else {
        missPids.push(pid);
      }
    }

    if (missPids.length > 0) {
      const [cwdMap, tree] = await Promise.all([
        fetchCwds(missPids).catch((err) => parseCwds(partialStdout(err))),
        fetchTree().catch(() => new Map<number, ProcessTreeNode>()),
      ]);

      const parents = new Map<number, number[]>();
      const toQuery = new Set<number>();
      for (const pid of missPids) {
        const ids = ancestorPids(pid, tree).filter((id) => id > 1);
        parents.set(pid, ids);
        for (const id of ids) {
          if (tree.has(id) && !listeningStats.has(id)) toQuery.add(id);
        }
      }
      const ancestorStats = toQuery.size
        ? await fetchStats([...toQuery]).catch(() => new Map<number, ParsedProcessStats>())
        : new Map<number, ParsedProcessStats>();
      const commands = new Map<number, string>();
      for (const [pid, stats] of listeningStats) commands.set(pid, stats.command);
      for (const [pid, stats] of ancestorStats) commands.set(pid, stats.command);

      for (const pid of missPids) {
        const processName = processNameByPid.get(pid) || "unknown";
        const stats = listeningStats.get(pid);
        const cwd = cwdMap.get(pid) || "";
        const command = stats?.command || processName;
        const lineage = ancestry(pid, tree, commands);
        const meta: CachedPidMetadata = {
          processName,
          cwd,
          command,
          executable: lineage.executable,
          ppid: lineage.ppid,
          ancestorChain: lineage.ancestorChain,
          startedAt: stats?.startedAt,
          seenAt: nowMs,
        };
        resolvedMeta.set(pid, meta);
        // Retry missing metadata next tick even if the PID and command stay the same.
        const complete = parents.get(pid)!.every((id) => tree.has(id) && commands.get(id));
        if (stats?.command && cwd && lineage.ancestorChain.length && complete) {
          setCachedPidMetadata(pid, meta);
        }
      }
    }

    prunePidMetadataCache(activePidSet, nowMs);

    return assembleLivePorts(entries, (pid) => {
      const stats = listeningStats.get(pid);
      return {
        ...resolvedMeta.get(pid),
        memoryMB: stats?.rssMB,
        uptime: stats?.uptime,
        uptimeSeconds: stats?.uptimeSeconds,
      };
    }, inspectCtx);
  } catch {
    return [];
  }
}
