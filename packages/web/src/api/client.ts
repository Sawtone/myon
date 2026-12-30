import type {
  Artifact,
  CustomColorSlot,
  IgnoreRule,
  ImportPathRequest,
  InspectPathResult,
  KillBatchResult,
  KillPortResult,
  LaunchServiceResult,
  LiveArtifactsPayload,
  LiveTelemetryPayload,
  MyonPrefs,
  MyonSnapshotState,
  Project,
  ServiceWithLive,
  StopServiceResult,
  TelemetryPollingMode,
  TrackColor,
  WatchRoot,
} from "@myon/shared";
import { resolveLocale, translate } from "../i18n";

function requestFailedMessage(status: number): string {
  const docLang = typeof document !== "undefined" ? document.documentElement.lang || undefined : undefined;
  return translate(resolveLocale("auto", docLang), "common.requestFailed", { status });
}

async function req<T>(url: string, init?: RequestInit): Promise<T> {
  const res = await fetch(url, {
    headers: { "Content-Type": "application/json", ...(init?.headers || {}) },
    ...init,
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw new Error(data.error || requestFailedMessage(res.status));
  }
  return data as T;
}

export const api = {
  getState: () => req<MyonSnapshotState>("/api/state"),

  setTelemetryMode: (mode: TelemetryPollingMode) =>
    req<{ ok: boolean }>("/api/telemetry/mode", {
      method: "POST",
      body: JSON.stringify({ mode }),
    }),

  patchPrefs: (prefs: Partial<MyonPrefs>) =>
    req<{ prefs: MyonPrefs }>("/api/prefs", { method: "PATCH", body: JSON.stringify(prefs) }),

  setSeriesColor: (seriesKey: string, color: TrackColor | null) =>
    req<{ seriesColors: Record<string, TrackColor> }>("/api/series/color", {
      method: "PATCH",
      body: JSON.stringify({ seriesKey, color }),
    }),

  addCustomColor: (hex: string) =>
    req<{ slot: CustomColorSlot; customColors: CustomColorSlot[] }>("/api/series/colors", {
      method: "POST",
      body: JSON.stringify({ hex }),
    }),

  deleteCustomColor: (id: string) =>
    req<{ customColors: CustomColorSlot[]; seriesColors: Record<string, TrackColor> }>(
      `/api/series/colors/${encodeURIComponent(id)}`,
      { method: "DELETE" }
    ),

  createProject: (body: { name: string; repo?: string; description?: string }) =>
    req<{ project: Project }>("/api/projects", { method: "POST", body: JSON.stringify(body) }),

  patchProject: (
    id: string,
    patch: Partial<Pick<Project, "name" | "description" | "repo" | "icon" | "color" | "tintLight" | "tintDark" | "glow">>
  ) =>
    req<{ project: Project }>("/api/projects/" + encodeURIComponent(id), { method: "PATCH", body: JSON.stringify(patch) }),

  freezeRoute: (id: string) =>
    req<{ artifact: Artifact }>("/api/routes/" + encodeURIComponent(id) + "/freeze", { method: "POST" }),

  killBatch: (ports: { pid: number; port: number }[]) =>
    req<KillBatchResult>("/api/ports/kill-batch", {
      method: "POST", body: JSON.stringify({ ports: ports.map(({ pid, port }) => ({ pid, port })) }),
    }),

  createFolder: (projectId: string, name: string) =>
    req<{ ok: boolean; folder: string }>(`/api/projects/${encodeURIComponent(projectId)}/folders`, {
      method: "POST",
      body: JSON.stringify({ name }),
    }),

  inspectPath: (sourcePath: string) =>
    req<InspectPathResult>("/api/artifacts/inspect", {
      method: "POST",
      body: JSON.stringify({ sourcePath }),
    }),

  importPath: (body: ImportPathRequest) =>
    req<{ artifact: Artifact }>("/api/artifacts/import-path", {
      method: "POST",
      body: JSON.stringify(body),
    }),

  uploadArtifactsFormData: async (formData: FormData): Promise<{ artifact: Artifact }> => {
    const res = await fetch("/api/artifacts/upload", {
      method: "POST",
      body: formData,
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      throw new Error(data.error || requestFailedMessage(res.status));
    }
    return data as { artifact: Artifact };
  },

  patchArtifact: (id: string, body: Partial<Artifact>) =>
    req<{ artifact: Artifact }>(`/api/artifacts/${encodeURIComponent(id)}`, {
      method: "PATCH",
      body: JSON.stringify(body),
    }),

  syncArtifact: (id: string) =>
    req<{ artifact: Artifact }>(`/api/artifacts/${encodeURIComponent(id)}/sync`, { method: "POST" }),

  deleteArtifact: (id: string) =>
    req<{ ok: boolean; removed: Artifact }>(`/api/artifacts/${encodeURIComponent(id)}`, {
      method: "DELETE",
    }),

  freezeArtifact: (id: string) =>
    req<{ artifact: Artifact }>(`/api/artifacts/${encodeURIComponent(id)}/freeze`, {
      method: "POST",
    }),

  addWatchRoot: (body: { path: string; label?: string; maxDepth?: number }) =>
    req<{ watchRoot: WatchRoot }>("/api/watch-roots", { method: "POST", body: JSON.stringify(body) }),

  patchWatchRoot: (id: string, body: { enabled?: boolean; maxDepth?: number }) =>
    req<{ ok: boolean }>(`/api/watch-roots/${encodeURIComponent(id)}`, {
      method: "PATCH",
      body: JSON.stringify(body),
    }),

  deleteWatchRoot: (id: string) =>
    req<{ ok: boolean }>(`/api/watch-roots/${encodeURIComponent(id)}`, { method: "DELETE" }),

  rescanWatchRoots: () => req<LiveArtifactsPayload>("/api/watch-roots/rescan", { method: "POST" }),

  addIgnoreRule: (kind: "file" | "dir", targetPath: string) =>
    req<{ rule: IgnoreRule }>("/api/ignores", { method: "POST", body: JSON.stringify({ kind, path: targetPath }) }),

  deleteIgnoreRule: (id: string) =>
    req<{ ok: boolean }>(`/api/ignores/${encodeURIComponent(id)}`, { method: "DELETE" }),

  createService: (body: {
    projectId: string;
    name: string;
    port: number;
    host?: string;
    path?: string;
    stack?: string;
    cwd: string;
    steps: { title: string; cmd: string }[];
    notes?: string;
  }) => req<{ service: ServiceWithLive }>("/api/services", { method: "POST", body: JSON.stringify(body) }),

  patchService: (id: string, body: Record<string, unknown>) =>
    req<{ service: ServiceWithLive }>(`/api/services/${encodeURIComponent(id)}`, {
      method: "PATCH",
      body: JSON.stringify(body),
    }),

  deleteService: (id: string) =>
    req<{ ok: boolean }>(`/api/services/${encodeURIComponent(id)}`, { method: "DELETE" }),

  launchService: (id: string, opts?: { mode?: "assist" | "auto"; terminal?: MyonPrefs["terminal"] }) =>
    req<LaunchServiceResult>(`/api/services/${encodeURIComponent(id)}/launch`, {
      method: "POST",
      body: JSON.stringify(opts || {}),
    }),

  stopService: (id: string) =>
    req<StopServiceResult>(`/api/services/${encodeURIComponent(id)}/stop`, {
      method: "POST",
    }),

  restartService: (id: string) =>
    req<LaunchServiceResult>(`/api/services/${encodeURIComponent(id)}/restart`, { method: "POST" }),

  scanPorts: () => req<LiveTelemetryPayload>("/api/ports/scan", { method: "POST" }),

  killPort: (pid: number, port?: number) =>
    req<KillPortResult>("/api/ports/kill", { method: "POST", body: JSON.stringify({ pid, port }) }),

  adoptPort: (port: number, target: string | { projectId?: string; projectName?: string }) =>
    req<{ service: ServiceWithLive; project?: Project }>("/api/ports/adopt", {
      method: "POST",
      body: JSON.stringify(typeof target === "string" ? { port, projectId: target } : { port, ...target }),
    }),

  pickNativePath: (kind: "file" | "folder") =>
    req<{ canceled: boolean; path: string | null; inspected?: InspectPathResult }>("/api/os/pick", {
      method: "POST",
      body: JSON.stringify({ kind }),
    }),

  revealInFinder: (targetPath: string) =>
    req<{ ok: boolean }>("/api/os/reveal", { method: "POST", body: JSON.stringify({ targetPath }) }),

  openExternalUrl: (url: string) =>
    req<{ ok: boolean }>("/api/os/open-url", { method: "POST", body: JSON.stringify({ url }) }),
};

export function subscribeLiveEvents(handlers: {
  onTelemetry: (payload: LiveTelemetryPayload) => void;
  onArtifacts: (payload: LiveArtifactsPayload) => void;
  onReconnect?: () => void;
}): () => void {
  const es = new EventSource("/api/events");
  let hadError = false;
  es.onopen = () => {
    if (hadError) {
      hadError = false;
      handlers.onReconnect?.();
    }
  };
  es.onerror = () => {
    hadError = true;
  };
  es.addEventListener("telemetry", (ev) => {
    try {
      handlers.onTelemetry(JSON.parse((ev as MessageEvent).data) as LiveTelemetryPayload);
    } catch {
      // Ignore malformed frames
    }
  });
  es.addEventListener("artifacts", (ev) => {
    try {
      handlers.onArtifacts(JSON.parse((ev as MessageEvent).data) as LiveArtifactsPayload);
    } catch {
      // Ignore malformed frames
    }
  });
  return () => es.close();
}
