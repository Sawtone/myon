import { execFile } from "node:child_process";
import { win32 } from "node:path";
import { promisify } from "node:util";
import type { LiveProcessInfo } from "@myon/shared";
import { inspectProcessContextAsync } from "../session.js";
import {
  ancestry,
  assembleLivePorts,
  formatUptimeSeconds,
  type ProcessTreeNode,
  type RawLsofEntry,
} from "./common.js";

const execFileAsync = promisify(execFile);
const properties = "ProcessId,ParentProcessId,Name,CommandLine,ExecutablePath,WorkingSetSize,CreationDate";
const processQuery = [
  "[Console]::OutputEncoding = [System.Text.UTF8Encoding]::new($false)",
  "Get-CimInstance -ClassName Win32_Process -Property " + properties +
    " | Select-Object " + properties + " | ConvertTo-Json -Compress",
].join("; ");

export interface ScanListeningPortsWin32Deps {
  execNetstat?: () => Promise<string>;
  execCim?: () => Promise<string>;
  inspectContext?: typeof inspectProcessContextAsync;
  now?: () => number;
}

export function parseNetstatOutput(stdout: string): RawLsofEntry[] {
  const byPort = new Map<number, RawLsofEntry>();
  for (const line of stdout.split("\n")) {
    // The wildcard peer with port zero identifies a listener even on localized Windows.
    const match = line.trim().match(
      /^TCP\s+\S+:(\d+)\s+(?:0\.0\.0\.0|\[::\]):0\s+(.+?)\s+(\d+)$/i
    );
    if (!match || /^(?:BOUND|CLOSED|ESTABLISHED|.*_WAIT\d*|CLOSING|LAST_ACK|SYN_\w+)$/i.test(match[2])) continue;
    const port = Number(match[1]);
    const pid = Number(match[3]);
    if (pid <= 4 || pid > 0xffffffff || port < 1 || port > 65535 || byPort.has(port)) continue;
    byPort.set(port, { pid, port, processName: "unknown" });
  }
  return [...byPort.values()].sort((a, b) => a.port - b.port);
}

function creationTime(value: unknown): number | undefined {
  if (typeof value !== "string") return undefined;
  const dotNet = value.match(/^\/Date\((-?\d+)(?:[+-]\d{4})?\)\/$/);
  // WMI timestamps contain local wall time, optional fractional seconds and UTC offset in minutes.
  const wmi = value.match(/^(\d{4})(\d\d)(\d\d)(\d\d)(\d\d)(\d\d)(?:\.(\d{6}))?([+-]\d{3})?$/);
  let ms: number;
  if (dotNet) {
    ms = Number(dotNet[1]);
  } else if (wmi) {
    const [, year, month, day, hour, minute, second, micros, offset] = wmi;
    const date = year + "-" + month + "-" + day + "T" + hour + ":" + minute + ":" + second;
    ms = Date.parse(date + "." + (micros || "000").slice(0, 3) + (offset ? "Z" : ""));
    if (offset) ms -= Number(offset) * 60_000;
  } else {
    ms = Date.parse(value);
  }
  return Number.isFinite(new Date(ms).getTime()) ? ms : undefined;
}

function inferCwd(command: string): string {
  // CIM has no real CWD. An executable, script or config file may belong to a global install.
  const flag = command.match(/(?:^|\s)--(?:cwd|working-directory)(?:=|\s+)(?:"([^"]+)"|([^\s"]+))/i);
  const dir = flag?.[1] || flag?.[2] || "";
  if (!/^[a-z]:[\\/]/i.test(dir)) return "";
  const normalized = win32.normalize(dir);
  return win32.dirname(normalized) === normalized ? "" : normalized;
}

interface WindowsProcess extends Omit<LiveProcessInfo, "source" | "port"> {
  ppid: number;
  ancestorChain: string[];
}

function readString(value: unknown): string {
  return typeof value === "string" ? value.trim() : "";
}

/**
 * Decode either shape emitted by ConvertTo-Json. During live scans only resolve listeners,
 * keeping the other rows solely for ancestry.
 */
export function parseWindowsProcessJson(
  stdout: string,
  nowMs = Date.now(),
  listeners?: ReadonlySet<number> | ReadonlyMap<number, unknown>
): Map<number, WindowsProcess> {
  const processes = new Map<number, WindowsProcess>();
  if (!stdout) return processes;
  let json: unknown;
  try {
    json = JSON.parse(stdout.trim());
  } catch {
    return processes;
  }

  const tree = new Map<number, ProcessTreeNode>();
  const commands = new Map<number, string>();
  const rows = new Map<number, Record<string, unknown>>();
  for (const row of Array.isArray(json) ? json : [json]) {
    if (!row || typeof row !== "object") continue;
    const pid = Number(row.ProcessId);
    if (!Number.isInteger(pid) || pid <= 0 || pid > 0xffffffff) continue;
    const parent = Number(row.ParentProcessId);
    const ppid = Number.isInteger(parent) && parent > 0 ? parent : 0;
    const name = readString(row.Name) || win32.basename(readString(row.ExecutablePath)) || "unknown";
    tree.set(pid, { ppid, executable: name });
    commands.set(pid, readString(row.CommandLine) || name);
    if (!listeners || listeners.has(pid)) rows.set(pid, row);
  }

  for (const [pid, row] of rows) {
    const { ppid, executable: processName } = tree.get(pid)!;
    const executable = readString(row.ExecutablePath) || undefined;
    const command = commands.get(pid)!;
    const start = creationTime(row.CreationDate);
    const startedAt = start === undefined ? undefined : new Date(start).toISOString();
    const uptimeSeconds = start === undefined ? undefined : Math.max(0, Math.floor((nowMs - start) / 1000));
    const bytes = row.WorkingSetSize == null ? NaN : Number(row.WorkingSetSize);
    processes.set(pid, {
      pid, ppid, processName, executable, command, startedAt,
      cwd: inferCwd(command),
      ancestorChain: ancestry(pid, tree, commands).ancestorChain,
      memoryMB: Number.isFinite(bytes) ? Math.max(1, Math.round(bytes / (1024 * 1024))) : 0,
      uptimeSeconds,
      uptime: formatUptimeSeconds(uptimeSeconds),
    });
  }
  return processes;
}

async function runCommand(file: string, args: string[]): Promise<string> {
  const { stdout } = await execFileAsync(file, args, {
    windowsHide: true,
    timeout: 4000,
    maxBuffer: 8 * 1024 * 1024,
  });
  return stdout;
}

export async function scanListeningPortsWin32(
  excludePorts: number[] = [],
  deps: ScanListeningPortsWin32Deps = {}
): Promise<LiveProcessInfo[]> {
  const execNetstat = deps.execNetstat ?? (() => runCommand("netstat", ["-ano", "-p", "TCP"]));
  const execCim = deps.execCim ?? (() =>
    runCommand("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command", processQuery]));
  const inspect = deps.inspectContext ?? inspectProcessContextAsync;
  const excluded = new Set(excludePorts);
  const entries = parseNetstatOutput(await execNetstat().catch(() => ""))
    .filter((entry) => !excluded.has(entry.port));
  const active = new Set(entries.map((entry) => entry.pid));
  const json = active.size ? await execCim().catch(() => "") : "";
  const nowMs = (deps.now ?? Date.now)();
  const processes = parseWindowsProcessJson(json, nowMs, active);
  return assembleLivePorts(entries, (pid) => processes.get(pid), inspect);
}
