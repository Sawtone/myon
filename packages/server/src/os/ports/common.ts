import type {
  LiveProcessInfo,
  LiveTelemetryPayload,
  Project,
  ServiceConfig,
  ServiceWithLive,
  UnmanagedPort,
} from "@myon/shared";

const WINDOWS_SYSTEM_NAME =
  /(?:^|[\\/])(?:System|svchost|services|lsass|wininit|spoolsv|SearchHost|MsMpEng|smss|csrss|winlogon|lsm|dwm|WmiPrvSE|SearchIndexer|SecurityHealthService)(?:\.exe)?$/i;
const WINDOWS_SYSTEM_PATH = /[\\/]Windows[\\/](?:System32|SysWOW64)(?:[\\/]|$)/i;

// System & desktop-app daemons excluded from "unmanaged developer ports" noise
export const SYSTEM_PROCESS_IGNORE_PATTERNS = [
  /^controlce/i,
  /^ControlCenter/i,
  /^rapportd$/i,
  /^AirPlay/i,
  /^mDNSResponder/i,
  /^sharingd$/i,
  /^ARDAgent$/i,
  /^loginwindow$/i,
  /^identityservicesd$/i,
  /^WiFiAgent$/i,
  /^bluetoothd$/i,
  /^WeChat/i,
  /^企业微信/,
  /^Code Helper/i,
  /^Cursor Helper/i,
  /^Obsidian/i,
  /^Antigravity/i,
  /^language_server/i,
  /^esbuild$/i,
  /^adb$/i,
  /^systemd-/i,
  /^avahi-daemon$/i,
  /^cupsd$/i,
  WINDOWS_SYSTEM_NAME,
];

export const DEV_RUNTIME =
  /^(?:node(?:js)?|vite|next(?:-server)?|tsx|python(?:3(?:\.\d+)?)?|uvicorn|go|ruby|bun|deno|java|php|rustc|cargo|npm|pnpm|yarn|webpack)(?:\.exe)?(?:$|[-. ])/i;

export const AGENTS = [
  "Codex",
  "Claude",
  "Cursor",
  "Antigravity",
  "Windsurf",
  "Gemini",
  "Copilot",
  "OpenCode",
  "Aider",
  "Cline",
  "Trae",
  "Goose",
];

export interface RawLsofEntry {
  pid: number;
  processName: string;
  port: number;
}

export interface ParsedProcessStats {
  rssMB: number;
  uptime: string;
  uptimeSeconds?: number;
  startedAt?: string;
  command: string;
}

export interface ProcessTreeNode {
  ppid: number;
  executable: string;
}

export type PollingMode = "paused" | "idle" | "normal" | "active";

export const POLLING_INTERVALS_MS: Readonly<Record<Exclude<PollingMode, "paused">, number>> = {
  idle: 15_000,
  normal: 8_000,
  active: 2_500,
};

export interface CachedPidMetadata {
  processName: string;
  cwd: string;
  command: string;
  executable?: string;
  ppid: number;
  ancestorChain: string[];
  startedAt?: string;
  /** Optional OS-specific immutable process start token (e.g. Linux /proc/<pid>/stat starttime ticks). */
  startToken?: string;
  /** Optional kernel comm name for detecting execve changes under the same PID/startToken. */
  comm?: string;
  seenAt: number;
}

export function isIgnoredSystemProcess(name: string, port: number): boolean {
  if (port >= 49152 && !DEV_RUNTIME.test(name)) return true;
  return SYSTEM_PROCESS_IGNORE_PATTERNS.some((re) => re.test(name));
}

/**
 * Normalizes a filesystem path for cross-platform containment/equality comparisons.
 * Handles backslashes, trailing slashes, and case folding (Windows drive paths & case-insensitive OSes).
 */
export function normalizePathForCompare(
  rawPath: string,
  opts?: { caseInsensitive?: boolean }
): string {
  if (!rawPath) return "";
  let normalized = rawPath.replace(/\\/g, "/");
  const isWinDrive = /^[a-zA-Z]:(?:\/|$)/.test(normalized);
  if (/^[a-zA-Z]:\/+$/.test(normalized)) {
    normalized = `${normalized.slice(0, 2)}/`;
  } else if (normalized !== "/") {
    normalized = normalized.replace(/\/+$/, "");
  }
  const shouldLower =
    opts?.caseInsensitive ??
    (isWinDrive || process.platform === "win32" || process.platform === "darwin");
  return shouldLower ? normalized.toLowerCase() : normalized;
}

function isAbsoluteNonRootPath(normalizedPath: string): boolean {
  if (normalizedPath.startsWith("/") && normalizedPath !== "/") return true;
  return /^[a-zA-Z]:\/.+/.test(normalizedPath);
}

export function formatUptimeSeconds(seconds: number | undefined): string {
  if (seconds === undefined || !Number.isFinite(seconds) || seconds < 0) return "刚刚";
  const total = Math.floor(seconds);
  const days = Math.floor(total / 86400);
  const hours = Math.floor((total % 86400) / 3600);
  const minutes = Math.floor((total % 3600) / 60);
  const secs = total % 60;
  if (days > 0) return `${days}d ${hours}h`;
  if (hours > 0) return `${hours}h ${minutes}m`;
  if (minutes > 0) return `${minutes}m`;
  return `${secs}s`;
}

export function inferSourceLabel(cmd: string, cwd: string): string {
  const lc = `${cmd} ${cwd}`.toLowerCase();
  if (lc.includes("worktree") || lc.includes("-wt-")) return "Git Worktree";
  if (lc.includes("/opt/homebrew/")) return "Homebrew";
  if (lc.includes("docker") || lc.includes("orbstack")) return "容器运行时";
  return "本地终端进程";
}

export function matchAgentInCommand(command: string): string | undefined {
  if (!command) return undefined;
  return AGENTS.find((name) =>
    new RegExp("(?:^|[\\\\/\\s])" + name + "(?=$|[\\\\/\\s.-])", "i").test(command)
  );
}

// Include a missing parent ID so a partial ps snapshot can be retried.
export function ancestorPids(pid: number, tree: Map<number, ProcessTreeNode>, maxDepth = 16): number[] {
  const parents: number[] = [];
  const seen = new Set([pid]);
  let current = tree.get(pid)?.ppid;
  while (current && !seen.has(current) && parents.length < maxDepth) {
    seen.add(current);
    parents.push(current);
    current = tree.get(current)?.ppid;
  }
  return parents;
}

export function ancestry(
  pid: number,
  tree: Map<number, ProcessTreeNode>,
  commands: Map<number, string>,
  maxDepth = 16
) {
  const ppid = tree.get(pid)?.ppid ?? 0;
  const ancestorChain: string[] = [];
  for (const current of ancestorPids(pid, tree, maxDepth)) {
    const parent = tree.get(current);
    if (!parent) break;
    // Match CLI entry points, but never forward ancestor arguments (e.g. prompts) to clients.
    const cli = matchAgentInCommand(commands.get(current) || "");
    ancestorChain.push(cli || parent.executable);
  }
  return { ppid, ancestorChain, executable: tree.get(pid)?.executable };
}

function detectAgentFromChain(chain: readonly string[]): string | undefined {
  return AGENTS.find((name) =>
    chain.some((ancestor) => ancestor.toLowerCase().includes(name.toLowerCase()))
  );
}

type SessionContext = LiveProcessInfo["sessionContext"];

/** Resolve session metadata once per PID, but give each port its own public ancestry. */
export async function assembleLivePorts(
  entries: RawLsofEntry[],
  lookup: (pid: number) => Partial<LiveProcessInfo> | undefined,
  inspect: (cwd: string, agent?: string) => SessionContext | Promise<SessionContext>
): Promise<LiveProcessInfo[]> {
  const contexts = new Map<number, Promise<SessionContext>>();
  return Promise.all(entries.map(async ({ pid, port, processName }) => {
    const info = lookup(pid);
    const cwd = info?.cwd || "";
    const command = info?.command || processName;
    const ancestorChain = [...(info?.ancestorChain ?? [])];
    if (cwd && !contexts.has(pid)) {
      contexts.set(pid, Promise.resolve()
        .then(() => inspect(cwd, detectAgentFromChain(ancestorChain)))
        .catch(() => undefined));
    }
    const sessionContext = await contexts.get(pid);
    return {
      pid, port, processName: info?.processName || processName, command, cwd,
      ppid: info?.ppid ?? 0,
      executable: info?.executable,
      ancestorChain,
      memoryMB: info?.memoryMB ?? 0,
      uptime: info?.uptime ?? formatUptimeSeconds(info?.uptimeSeconds),
      uptimeSeconds: info?.uptimeSeconds,
      startedAt: info?.startedAt,
      source: inferSourceLabel(command, cwd),
      ...(sessionContext ? { sessionContext } : {}),
    };
  }));
}

export function classifyPort(p: LiveProcessInfo, projects: Project[]): UnmanagedPort {
  const { pid, port, ppid = 0, ancestorChain = [] } = p;
  const harnessAgent = p.sessionContext?.harness
    ? AGENTS.find((name) => p.sessionContext!.harness!.toLowerCase().includes(name.toLowerCase()))
    : undefined;
  const agentName = detectAgentFromChain(ancestorChain) || harnessAgent;
  const normCwd = normalizePathForCompare(p.cwd);
  const repo = projects
    .filter((project) => {
      const root = normalizePathForCompare(project.repo);
      return Boolean(root) && (normCwd === root || normCwd.startsWith(root + "/"));
    })
    .sort((a, b) => b.repo.length - a.repo.length)[0];
  const runtime = DEV_RUNTIME.test(p.processName);
  const first = p.command.trim().match(/^(?:"([^"]+)"|'([^']+)'|(\S+))/);
  const commandPath = first?.[1] || first?.[2] || first?.[3] || "";
  const executables = [p.processName, p.executable || "", commandPath];
  const names = executables.map((file) => file.split(/[\\/]/).at(-1) || "");
  const brew = /^\/opt\/homebrew(?:\/|$)/i;
  const infra =
    names.some((name) => /postgres|redis|mongod|mysqld|ollama|docker|orbstack/i.test(name)) ||
    brew.test(p.cwd) ||
    (!runtime && executables.some((file) => brew.test(file))) ||
    /\/opt\/homebrew\/(?:var|etc)\//i.test(p.command);
  const windowsSystem = executables.some((file) =>
    WINDOWS_SYSTEM_NAME.test(file) || WINDOWS_SYSTEM_PATH.test(file)
  );
  // Windows CIM has no cwd. A named user binary can still be identified.
  const windowsBinary = p.processName !== "unknown" &&
    (process.platform === "win32" || /\.exe$/i.test(p.processName));
  // Missing process details, OS daemons and desktop apps must never be batch targets.
  const protectedProcess =
    infra ||
    windowsSystem ||
    pid <= 1 ||
    pid === process.pid ||
    !ppid ||
    (!runtime &&
      ((!p.cwd && !windowsBinary) ||
        p.cwd === "/" ||
        /^(\/System\/|\/usr\/(?:libexec|sbin)\/|\/sbin\/|\/lib\/systemd\/)|\.app\/Contents\//i.test(
          p.executable || ""
        )));
  const category = protectedProcess
    ? "infra"
    : agentName || (ppid === 1 && runtime)
      ? "agent_orphan"
      : "dev_unmanaged";
  return {
    ...p,
    id: "unm-" + port + "-" + pid,
    ppid,
    ancestorChain,
    category,
    agentName,
    matchedProjectId: repo?.id,
    safeToBatchKill: !protectedProcess,
  };
}

export function reconcileServicesAndPorts(
  services: ServiceConfig[],
  livePorts: LiveProcessInfo[],
  myonServerPort: number,
  projects: Project[] = []
): { services: ServiceWithLive[]; unmanagedPorts: UnmanagedPort[] } {
  const liveByPort = new Map<number, LiveProcessInfo>();
  for (const p of livePorts) liveByPort.set(p.port, p);

  const managedPorts = new Set<number>();
  const resolvedServices: ServiceWithLive[] = services.map((svc) => {
    managedPorts.add(svc.port);
    const live = liveByPort.get(svc.port);
    if (!live) {
      return {
        ...svc,
        status: "offline",
        pid: null,
        processName: "—",
        memoryMB: 0,
        uptime: "—",
        detectedVia: "—",
        conflictOwner: null,
      };
    }

    // Only flag conflict when we have a verified real absolute cwd that clearly belongs to another project
    const normSvcCwd = normalizePathForCompare(svc.cwd);
    const normLiveCwd = normalizePathForCompare(live.cwd);
    const hasCwdMismatch =
      Boolean(normSvcCwd) &&
      isAbsoluteNonRootPath(normLiveCwd) &&
      normSvcCwd !== normLiveCwd &&
      !normLiveCwd.startsWith(normSvcCwd + "/") &&
      !normSvcCwd.startsWith(normLiveCwd + "/") &&
      !normLiveCwd.toLowerCase().includes("/opt/homebrew");

    if (hasCwdMismatch) {
      return {
        ...svc,
        status: "conflict",
        pid: live.pid,
        processName: live.processName,
        memoryMB: live.memoryMB,
        uptime: live.uptime,
        detectedVia: "端口占用检测",
        conflictOwner: `${live.cwd} (${live.processName})`,
      };
    }

    return {
      ...svc,
      status: "online",
      pid: live.pid,
      processName: live.processName,
      memoryMB: live.memoryMB,
      uptime: live.uptime,
      detectedVia: live.source,
      conflictOwner: null,
    };
  });

  const managedPids = new Set(resolvedServices.map((s) => s.pid));
  const unmanagedPorts: UnmanagedPort[] = livePorts
    .filter((p) => {
      if (managedPorts.has(p.port)) return false;
      if (p.port === myonServerPort) return false;
      if (p.pid === process.pid) return false;
      if (isIgnoredSystemProcess(p.processName, p.port)) return false;
      if (p.port < 1024 && !p.cwd) return false;
      return true;
    })
    .map((p) => classifyPort(p, projects));

  const protectedPids = new Set(unmanagedPorts.filter((p) => !p.safeToBatchKill).map((p) => p.pid));
  for (const item of unmanagedPorts) {
    if (managedPids.has(item.pid) || protectedPids.has(item.pid)) {
      item.safeToBatchKill = false;
      item.category = "infra";
    }
  }

  return { services: resolvedServices, unmanagedPorts };
}

export function computeTelemetrySignature(reconciled: {
  services: ServiceWithLive[];
  unmanagedPorts: UnmanagedPort[];
}): string {
  const services = reconciled.services.map((s) => ({
    id: s.id,
    status: s.status,
    pid: s.pid,
    processName: s.processName,
    detectedVia: s.detectedVia,
    conflictOwner: s.conflictOwner,
    port: s.port,
    cwd: s.cwd,
    name: s.name,
    memoryMB: Math.round((s.memoryMB || 0) / 5),
  }));

  const unmanagedPorts = reconciled.unmanagedPorts.map((p) => ({
    id: p.id,
    port: p.port,
    pid: p.pid,
    processName: p.processName,
    command: p.command,
    cwd: p.cwd,
    category: p.category,
    agentName: p.agentName ?? null,
    matchedProjectId: p.matchedProjectId ?? null,
    safeToBatchKill: p.safeToBatchKill,
    startedAt: p.startedAt ?? null,
    sessionContext: p.sessionContext ?? null,
    memoryMB: Math.round((p.memoryMB || 0) / 5),
  }));

  return JSON.stringify({ services, unmanagedPorts });
}

const PID_CACHE_TTL_MS = 60_000;
const PID_CACHE_MAX_SIZE = 512;
const pidMetadataCache = new Map<number, CachedPidMetadata>();

export function clearPortProcessCache(): void {
  pidMetadataCache.clear();
}

export function getPortProcessCacheSize(): number {
  return pidMetadataCache.size;
}

export function getCachedPidMetadata(pid: number): CachedPidMetadata | undefined {
  return pidMetadataCache.get(pid);
}

export function isCachedPidValid(
  cached: CachedPidMetadata,
  processName: string,
  stats: Pick<ParsedProcessStats, "startedAt" | "command"> | undefined
): boolean {
  if (!stats) return false;
  if (cached.startedAt && stats.startedAt) {
    return cached.startedAt === stats.startedAt && cached.command === stats.command;
  }
  return cached.command === stats.command && cached.processName === processName;
}

export function setCachedPidMetadata(pid: number, entry: CachedPidMetadata): void {
  // Refresh Map insertion order so least-recently-seen entries sit at the front
  pidMetadataCache.delete(pid);
  pidMetadataCache.set(pid, entry);
}

export function prunePidMetadataCache(activePids: Set<number>, nowMs: number): void {
  for (const [pid, entry] of pidMetadataCache) {
    if (!activePids.has(pid) && nowMs - entry.seenAt > PID_CACHE_TTL_MS) {
      pidMetadataCache.delete(pid);
    }
  }
  if (pidMetadataCache.size <= PID_CACHE_MAX_SIZE) return;

  // Evict oldest inactive entries first
  for (const pid of pidMetadataCache.keys()) {
    if (pidMetadataCache.size <= PID_CACHE_MAX_SIZE) break;
    if (!activePids.has(pid)) {
      pidMetadataCache.delete(pid);
    }
  }
  // If still above capacity (e.g. >512 simultaneous listening PIDs), evict oldest entries
  for (const pid of pidMetadataCache.keys()) {
    if (pidMetadataCache.size <= PID_CACHE_MAX_SIZE) break;
    pidMetadataCache.delete(pid);
  }
}

let defaultPortScanner: (excludePorts: number[]) => Promise<LiveProcessInfo[]> = async () => [];

export function registerDefaultPortScanner(
  scanner: (excludePorts: number[]) => Promise<LiveProcessInfo[]>
): void {
  defaultPortScanner = scanner;
}

export class PortMonitor {
  private timer: NodeJS.Timeout | null = null;
  private boostTimer: NodeJS.Timeout | null = null;
  private started = false;
  private baseMode: PollingMode = "normal";
  private modeExplicitlySet = false;
  private customIntervalMs: number | null = null;
  private activeTicks = 0;
  private inFlight: Promise<LiveTelemetryPayload> | null = null;
  private lastHash = "";
  private scanSeq = 0;
  private appliedSeq = 0;
  private latest: LiveTelemetryPayload = { services: [], unmanagedPorts: [], timestamp: Date.now() };
  private listeners = new Set<(payload: LiveTelemetryPayload) => void>();

  constructor(
    private readonly getServices: () => ServiceConfig[],
    private readonly serverPort: number,
    private readonly getProjects: () => Project[] = () => [],
    private readonly scanFn: (excludePorts: number[]) => Promise<LiveProcessInfo[]> = (excludePorts) =>
      defaultPortScanner(excludePorts)
  ) {}

  getLatest(): LiveTelemetryPayload {
    return this.latest;
  }

  getPollingMode(): PollingMode {
    return this.boostTimer !== null ? "active" : this.baseMode;
  }

  setPollingMode(mode: PollingMode): void {
    const prevInterval = this.getActiveIntervalMs();
    if (this.modeExplicitlySet && this.baseMode === mode) {
      return;
    }
    this.baseMode = mode;
    this.modeExplicitlySet = true;
    this.customIntervalMs = null;

    if (!this.started) return;

    const nextInterval = this.getActiveIntervalMs();
    if (nextInterval === prevInterval) {
      return;
    }
    if (nextInterval === null) {
      this.clearPollTimer();
      return;
    }

    if (prevInterval === null) {
      if (this.activeTicks === 0) {
        void this.runScheduledTick(false);
      }
      return;
    }

    this.scheduleNext();
  }

  boostTemporarily(durationMs = 15_000): void {
    const prevEffective = this.getPollingMode();
    this.clearBoostTimer();

    const delay = Math.max(0, durationMs);
    this.boostTimer = setTimeout(() => {
      this.boostTimer = null;
      this.onBoostExpired();
    }, delay);
    this.boostTimer.unref?.();

    if (!this.started) return;

    // Only reschedule when transitioning into active from a slower/paused mode
    // so repeated boosts do not starve an already-ticking active poll timer.
    if (prevEffective !== "active") {
      this.scheduleNext();
    }
  }

  subscribe(fn: (payload: LiveTelemetryPayload) => void): () => void {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }

  refreshNow(forceEmit = false): Promise<LiveTelemetryPayload> {
    if (!forceEmit && this.inFlight) {
      return this.inFlight;
    }

    const clearIfCurrent = () => {
      if (this.inFlight === runPromise) {
        this.inFlight = null;
      }
    };
    const runPromise = this.executeScan(forceEmit).then(
      (payload) => {
        clearIfCurrent();
        return payload;
      },
      (err) => {
        clearIfCurrent();
        throw err;
      }
    );
    this.inFlight = runPromise;
    return runPromise;
  }

  private async executeScan(forceEmit: boolean): Promise<LiveTelemetryPayload> {
    const seq = ++this.scanSeq;
    const live = await this.scanFn([this.serverPort]);
    // Ignore stale results if a newer scan has already completed
    if (seq < this.appliedSeq) {
      return this.latest;
    }
    this.appliedSeq = seq;

    const reconciled = reconcileServicesAndPorts(
      this.getServices(),
      live,
      this.serverPort,
      this.getProjects()
    );
    const payload: LiveTelemetryPayload = {
      ...reconciled,
      timestamp: Date.now(),
    };

    const nextSig = computeTelemetrySignature(reconciled);

    this.latest = payload;
    if (forceEmit || nextSig !== this.lastHash) {
      this.lastHash = nextSig;
      for (const fn of this.listeners) {
        try {
          fn(payload);
        } catch {
          // A broken subscriber must not block other clients or reject the refresh.
        }
      }
    }
    return payload;
  }

  start(intervalMs?: number): void {
    if (this.started) return;
    this.started = true;
    if (intervalMs !== undefined && !this.modeExplicitlySet) {
      this.customIntervalMs = Math.max(1, intervalMs);
    }

    if (this.getActiveIntervalMs() !== null) {
      void this.runScheduledTick(true);
    }
  }

  stop(): void {
    this.started = false;
    this.clearPollTimer();
    this.clearBoostTimer();
  }

  private getActiveIntervalMs(): number | null {
    if (this.boostTimer !== null) {
      return POLLING_INTERVALS_MS.active;
    }
    if (this.baseMode === "paused") {
      return null;
    }
    if (this.customIntervalMs !== null) {
      return this.customIntervalMs;
    }
    return POLLING_INTERVALS_MS[this.baseMode];
  }

  private clearPollTimer(): void {
    if (this.timer) {
      clearTimeout(this.timer);
      this.timer = null;
    }
  }

  private clearBoostTimer(): void {
    if (this.boostTimer) {
      clearTimeout(this.boostTimer);
      this.boostTimer = null;
    }
  }

  private onBoostExpired(): void {
    if (!this.started) return;
    if (this.getActiveIntervalMs() === POLLING_INTERVALS_MS.active) {
      return;
    }
    this.scheduleNext();
  }

  private scheduleNext(): void {
    this.clearPollTimer();
    if (!this.started || this.activeTicks > 0) return;
    const delay = this.getActiveIntervalMs();
    if (delay === null) return;
    this.timer = setTimeout(() => {
      this.timer = null;
      void this.runScheduledTick(false);
    }, delay);
    this.timer.unref?.();
  }

  private async runScheduledTick(forceEmit: boolean): Promise<void> {
    if (!this.started) return;
    this.clearPollTimer();
    this.activeTicks += 1;
    try {
      await this.refreshNow(forceEmit);
    } catch {
      // Keep periodic loop resilient if an individual scan rejects
    } finally {
      this.activeTicks -= 1;
      if (this.activeTicks === 0) {
        this.scheduleNext();
      }
    }
  }
}
