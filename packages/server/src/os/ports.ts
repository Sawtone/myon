import type { LiveProcessInfo } from "@myon/shared";
import { registerDefaultPortScanner } from "./ports/common.js";
import { scanListeningPortsDarwin, type ScanListeningPortsDeps } from "./ports/darwin.js";
import { scanListeningPortsLinux } from "./ports/linux.js";
import { scanListeningPortsWin32 } from "./ports/win32.js";

export {
  AGENTS,
  DEV_RUNTIME,
  POLLING_INTERVALS_MS,
  PortMonitor,
  SYSTEM_PROCESS_IGNORE_PATTERNS,
  ancestry,
  classifyPort,
  clearPortProcessCache,
  computeTelemetrySignature,
  formatUptimeSeconds,
  getPortProcessCacheSize,
  inferSourceLabel,
  isIgnoredSystemProcess,
  matchAgentInCommand,
  normalizePathForCompare,
  reconcileServicesAndPorts,
  type CachedPidMetadata,
  type ParsedProcessStats,
  type PollingMode,
  type ProcessTreeNode,
  type RawLsofEntry,
} from "./ports/common.js";

export {
  formatEtime,
  parseEtimeSeconds,
  parseLsofOutput,
  parseProcessStatsOutput,
  parseProcessTree,
  scanListeningPortsDarwin,
  type ScanListeningPortsDeps,
} from "./ports/darwin.js";

export {
  parseProcStat,
  parseSsOutput,
  scanListeningPortsLinux,
  type ParsedProcStat,
  type ScanListeningPortsLinuxDeps,
} from "./ports/linux.js";

export {
  parseNetstatOutput,
  parseWindowsProcessJson,
  scanListeningPortsWin32,
  type ScanListeningPortsWin32Deps,
} from "./ports/win32.js";

export async function scanListeningPorts(
  excludePorts: number[] = [],
  deps?: ScanListeningPortsDeps
): Promise<LiveProcessInfo[]> {
  if (deps) {
    return scanListeningPortsDarwin(excludePorts, deps);
  }
  if (process.platform === "linux") {
    return scanListeningPortsLinux(excludePorts);
  }
  if (process.platform === "darwin") {
    return scanListeningPortsDarwin(excludePorts);
  }
  if (process.platform === "win32") {
    return scanListeningPortsWin32(excludePorts);
  }
  return [];
}

registerDefaultPortScanner(scanListeningPorts);
