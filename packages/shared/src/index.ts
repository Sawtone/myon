/* ==========================================================================
   @myon/shared — Canonical Domain Models & API Contracts (Live-Link + Freeze)
   ========================================================================== */

export type ThemeMode = "light" | "dark";
export type LocalePref = "auto" | "zh-CN" | "en";
// The first option is the default for new and cross-platform preferences.
export const TERMINALS_BY_PLATFORM = {
  darwin: ["Terminal", "iTerm2", "Ghostty", "Warp", "WezTerm", "Kitty", "Alacritty"],
  linux: ["System", "Kitty", "Alacritty", "WezTerm", "Ghostty", "GNOME Terminal", "Konsole"],
  win32: ["Windows Terminal", "PowerShell", "CMD"],
} as const;

export type TerminalApp = (typeof TERMINALS_BY_PLATFORM)[keyof typeof TERMINALS_BY_PLATFORM][number];

export function getDefaultTerminalForPlatform(platform: string): TerminalApp {
  return TERMINALS_BY_PLATFORM[platform === "darwin" || platform === "win32" ? platform : "linux"][0];
}

export type LaunchMode = "assist" | "auto";
export type ArtifactStage = "explore" | "iterating" | "final" | "archived";
export type TrackColor = string;
export interface CustomColorSlot {
  id: string;
  hex: string;
}
export type BundleType = "single" | "bundle";
export type ArtifactKind = "html" | "route" | "snapshot";
export type PortCategory = "agent_orphan" | "dev_unmanaged" | "infra";

export interface RouteStateVariant {
  id: string;
  label: string;
  query?: string;
  hash?: string;
}

export type ArtifactMode = "live" | "frozen";
export type ServiceStatus = "online" | "offline" | "conflict";
export type TelemetryPollingMode = "idle" | "normal" | "active";

export interface WatchRoot {
  id: string;
  path: string;
  label: string;
  maxDepth: number;
  enabled: boolean;
  registered?: boolean;
}

export interface IgnoreRule {
  id: string;
  kind: "file" | "dir";
  path: string;
  createdAt: string;
}

export interface ArtifactOverride {
  track?: string;
  title?: string;
  version?: string;
  stage?: ArtifactStage;
  defaultHash?: string;
  description?: string;
  tags?: string[];
  starred?: boolean;
  projectId?: string;
  folder?: string;
}

export interface MyonPrefs {
  theme: ThemeMode;
  terminal: TerminalApp;
  launchMode: LaunchMode;
  vaultDir: string;
  locale?: LocalePref;
}

export interface Project {
  id: string;
  name: string;
  icon?: string;
  color: string;
  tintLight: string;
  tintDark: string;
  glow: string;
  repo: string;
  description: string;
  folders: string[];
  createdAt: string;
  autoDiscovered?: boolean;
  serviceOnly?: boolean;
  sourceRoot?: string;
  manualFields?: ("name" | "description" | "icon" | "color")[];
}

export interface Artifact {
  id: string;
  mode: ArtifactMode;
  kind?: ArtifactKind;
  track?: string;
  routeUrl?: string;
  routePath?: string;
  routePort?: number;
  routeSourceFiles?: string[];
  states?: RouteStateVariant[];
  frozenFromRoute?: string;
  seriesKey: string; // Groups sibling versions in the same folder into one clean stack
  watchRootId?: string;
  projectId: string;
  folder: string;
  title: string;
  fileName: string;
  entryRelPath: string;
  version: string;
  stage: ArtifactStage;
  bundleType: BundleType;
  fileCount: number;
  sizeBytes: number;
  upwardRefs: string[];
  defaultHash: string;
  starred: boolean;
  tags: string[];
  description: string;
  sourcePath: string;
  sourceDir: string;
  vaultRelDir: string;
  vaultPath: string;
  localUrl: string; // "/live/<rootId>/<relPath><hash>" or "/vault/<relDir>/<entry><hash>"
  updatedAt: string;
}

export interface RunbookStep {
  title: string;
  cmd: string;
}

export interface ServiceConfig {
  id: string;
  projectId: string;
  name: string;
  port: number;
  host: string;
  path: string;
  extraPaths: string[];
  stack: string;
  cwd: string;
  steps: RunbookStep[];
  notes: string;
}

export interface ProcessSessionContext {
  harness?: string; // e.g. "Claude Code", "Codex", "Cursor", "Antigravity", "Worktree", "临时目录"
  isTemporary?: boolean;
  gitBranch?: string;
  sessionTitle?: string;
  sessionId?: string;
  detail?: string;
}

export interface LiveProcessInfo {
  port: number;
  pid: number;
  processName: string;
  command: string;
  cwd: string;
  memoryMB: number;
  uptime: string;
  uptimeSeconds?: number;
  startedAt?: string;
  source: string;
  ppid?: number;
  ancestorChain?: string[];
  executable?: string;
  sessionContext?: ProcessSessionContext;
}

export interface ServiceWithLive extends ServiceConfig {
  status: ServiceStatus;
  pid: number | null;
  processName: string;
  memoryMB: number;
  uptime: string;
  detectedVia: string;
  conflictOwner: string | null;
}

export interface UnmanagedPort extends LiveProcessInfo {
  id: string;
  ppid: number;
  ancestorChain: string[];
  category: PortCategory;
  agentName?: string;
  matchedProjectId?: string;
  safeToBatchKill: boolean;
}

export interface MyonManifest {
  schemaVersion: number;
  prefs: MyonPrefs;
  watchRoots: WatchRoot[];
  ignoreRules: IgnoreRule[];
  artifactOverrides: Record<string, ArtifactOverride>;
  seriesColors?: Record<string, TrackColor>;
  customColors?: CustomColorSlot[];
  projects: Project[];
  artifacts: Artifact[]; // Frozen snapshots stored in ~/MyonVault
  services: ServiceConfig[];
  overriddenRecipes?: string[];
}

export interface MyonSnapshotState {
  prefs: MyonPrefs;
  watchRoots: WatchRoot[];
  ignoreRules: IgnoreRule[];
  seriesColors: Record<string, TrackColor>;
  customColors: CustomColorSlot[];
  projects: Project[];
  artifacts: Artifact[]; // Merged: live-linked auto-discovered + frozen snapshots
  services: ServiceWithLive[];
  unmanagedPorts: UnmanagedPort[];
  serverPort: number;
  previewOrigin: string;
  platform: string;
}

export interface InspectPathResult {
  sourcePath: string;
  isDirectory: boolean;
  entryFile: string;
  fileCount: number;
  bundleType: BundleType;
  detectedTitle: string;
  detectedVersion: string;
  matchedProjectId: string | null;
  suggestedFolder: string;
  upwardRefs: string[];
}

export interface ImportPathRequest {
  sourcePath: string;
  projectId: string;
  folder: string;
  title: string;
  version: string;
  stage: ArtifactStage;
  defaultHash?: string;
  tags?: string[];
  description?: string;
}

export interface LaunchServiceResult {
  ok: boolean;
  mode: LaunchMode;
  terminal: TerminalApp;
  command: string;
  cwd: string;
  message: string;
}

export type KillSignal = "SIGTERM" | "SIGKILL" | "ALREADY_EXITED";

export interface KillPortResult {
  ok: boolean;
  forced?: boolean;
  signal?: KillSignal;
  pid?: number;
  port?: number;
  processName?: string;
  telemetry?: LiveTelemetryPayload;
}

export interface KillBatchResult {
  ok: boolean;
  stopped: number;
  failed: number;
  killed?: { pid: number; port: number; processName: string; signal: KillSignal }[];
  telemetry?: LiveTelemetryPayload;
}

export interface StopServiceResult {
  ok: boolean;
  forced?: boolean;
  signal?: KillSignal;
  message?: string;
  telemetry?: LiveTelemetryPayload;
}

export interface LiveTelemetryPayload {
  services: ServiceWithLive[];
  unmanagedPorts: UnmanagedPort[];
  timestamp: number;
}

export interface LiveArtifactsPayload {
  watchRoots?: WatchRoot[];
  seriesColors?: Record<string, TrackColor>;
  customColors?: CustomColorSlot[];
  artifacts: Artifact[];
  projects: Project[];
  timestamp: number;
}
