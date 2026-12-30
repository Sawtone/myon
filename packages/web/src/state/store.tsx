import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useRef,
  useSyncExternalStore,
  type ReactNode,
} from "react";
import type {
  Artifact,
  CustomColorSlot,
  IgnoreRule,
  LiveArtifactsPayload,
  LiveTelemetryPayload,
  MyonPrefs,
  MyonSnapshotState,
  Project,
  ServiceWithLive,
  TelemetryPollingMode,
  TrackColor,
  UnmanagedPort,
} from "@myon/shared";
import { api, subscribeLiveEvents } from "../api/client";

/* ==========================================================================
   Domain State Types (Decoupled Vault vs Telemetry)
   ========================================================================== */

export interface VaultState {
  prefs: MyonPrefs;
  watchRoots: MyonSnapshotState["watchRoots"];
  ignoreRules: IgnoreRule[];
  seriesColors: Record<string, TrackColor>;
  customColors: CustomColorSlot[];
  projects: Project[];
  artifacts: Artifact[];
  serverPort: number;
  previewOrigin: string;
  platform: string;
}

export interface TelemetryState {
  services: ServiceWithLive[];
  unmanagedPorts: UnmanagedPort[];
}

export interface StoreStatus {
  loaded: boolean;
  loadError: string | null;
}

export interface OnlineRouteSnapshot {
  signature: string;
  managedRoutes: ReadonlyMap<string, boolean>;
  unmanagedAnyPorts: ReadonlySet<number>;
  unmanagedProjectPorts: ReadonlySet<string>;
  isRouteOnline: (artifact: Artifact) => boolean;
}

export interface SidebarTelemetrySnapshot {
  signature: string;
  looseCount: number;
  services: ServiceWithLive[];
}

export const INITIAL_VAULT_STATE: VaultState = {
  prefs: {
    theme: "light",
    terminal: "Terminal",
    launchMode: "assist",
    vaultDir: "",
  },
  watchRoots: [],
  ignoreRules: [],
  seriesColors: {},
  customColors: [],
  projects: [],
  artifacts: [],
  serverPort: 0,
  previewOrigin: "",
  platform: "",
};

export const INITIAL_TELEMETRY_STATE: TelemetryState = {
  services: [],
  unmanagedPorts: [],
};

const EMPTY_STATUS: StoreStatus = {
  loaded: false,
  loadError: null,
};

/* ==========================================================================
   Derived Stable Signatures (Prevent Non-Radar Re-renders on Heartbeats)
   ========================================================================== */

export function computeOnlineRouteSnapshot(
  services: ServiceWithLive[],
  unmanagedPorts: UnmanagedPort[]
): OnlineRouteSnapshot {
  const managedRoutes = new Map<string, boolean>();
  for (const svc of services) {
    const key = `${svc.projectId}:${svc.port}`;
    if (!managedRoutes.has(key)) {
      managedRoutes.set(key, svc.status === "online");
    }
  }

  const unmanagedAnyPorts = new Set<number>();
  const unmanagedProjectPorts = new Set<string>();
  for (const portInfo of unmanagedPorts) {
    if (!portInfo.matchedProjectId) {
      unmanagedAnyPorts.add(portInfo.port);
    } else {
      unmanagedProjectPorts.add(`${portInfo.matchedProjectId}:${portInfo.port}`);
    }
  }

  const managedKeys = [...managedRoutes.entries()]
    .map(([k, online]) => `M:${k}=${online ? "1" : "0"}`)
    .sort();
  const anyKeys = [...unmanagedAnyPorts].sort((a, b) => a - b).map((p) => `U:*:${p}`);
  const projKeys = [...unmanagedProjectPorts].sort().map((k) => `U:${k}`);
  const signature = `${managedKeys.join("|")}#${anyKeys.join("|")}#${projKeys.join("|")}`;

  const isRouteOnline = (artifact: Artifact): boolean => {
    if (artifact.routePort == null) return false;
    const key = `${artifact.projectId}:${artifact.routePort}`;
    const managed = managedRoutes.get(key);
    if (managed !== undefined) return managed;
    return unmanagedAnyPorts.has(artifact.routePort) || unmanagedProjectPorts.has(key);
  };

  return {
    signature,
    managedRoutes,
    unmanagedAnyPorts,
    unmanagedProjectPorts,
    isRouteOnline,
  };
}

export function computeSidebarTelemetrySnapshot(
  services: ServiceWithLive[],
  unmanagedPorts: UnmanagedPort[]
): SidebarTelemetrySnapshot {
  let looseCount = 0;
  for (const p of unmanagedPorts) {
    if (p.safeToBatchKill) looseCount += 1;
  }

  const statusTokens = new Set<string>();
  for (const s of services) {
    if (s.status === "online" || s.status === "conflict") {
      statusTokens.add(`${s.projectId}:${s.port}:${s.status}`);
    }
  }
  const signature = `${looseCount}#${[...statusTokens].sort().join("|")}`;

  return {
    signature,
    looseCount,
    services,
  };
}

function isInsideDir(candidateDir: string, targetDir: string): boolean {
  if (candidateDir === targetDir) return true;
  const normalizedTarget = targetDir.replace(/[\\/]+$/, "");
  return (
    candidateDir.startsWith(`${normalizedTarget}/`) ||
    candidateDir.startsWith(`${normalizedTarget}\\`)
  );
}

/* ==========================================================================
   External Store (Independent Vault / Telemetry / Derived Subscriptions)
   ========================================================================== */

type Listener = () => void;

export class MyonStore {
  private vault: VaultState = INITIAL_VAULT_STATE;
  private telemetry: TelemetryState = INITIAL_TELEMETRY_STATE;
  private status: StoreStatus = EMPTY_STATUS;
  private onlineRoutes: OnlineRouteSnapshot = computeOnlineRouteSnapshot([], []);
  private sidebarTelemetry: SidebarTelemetrySnapshot = computeSidebarTelemetrySnapshot([], []);

  private vaultListeners = new Set<Listener>();
  private telemetryListeners = new Set<Listener>();
  private statusListeners = new Set<Listener>();
  private onlineRouteListeners = new Set<Listener>();
  private sidebarTelemetryListeners = new Set<Listener>();
  private reconnectListeners = new Set<Listener>();

  private requestId = 0;

  subscribeVault = (listener: Listener): (() => void) => {
    this.vaultListeners.add(listener);
    return () => this.vaultListeners.delete(listener);
  };

  subscribeTelemetry = (listener: Listener): (() => void) => {
    this.telemetryListeners.add(listener);
    return () => this.telemetryListeners.delete(listener);
  };

  subscribeStatus = (listener: Listener): (() => void) => {
    this.statusListeners.add(listener);
    return () => this.statusListeners.delete(listener);
  };

  subscribeOnlineRoutes = (listener: Listener): (() => void) => {
    this.onlineRouteListeners.add(listener);
    return () => this.onlineRouteListeners.delete(listener);
  };

  subscribeSidebarTelemetry = (listener: Listener): (() => void) => {
    this.sidebarTelemetryListeners.add(listener);
    return () => this.sidebarTelemetryListeners.delete(listener);
  };

  onReconnect = (listener: Listener): (() => void) => {
    this.reconnectListeners.add(listener);
    return () => this.reconnectListeners.delete(listener);
  };

  getVault = (): VaultState => this.vault;
  getTelemetry = (): TelemetryState => this.telemetry;
  getStatus = (): StoreStatus => this.status;
  getOnlineRoutes = (): OnlineRouteSnapshot => this.onlineRoutes;
  getSidebarTelemetry = (): SidebarTelemetrySnapshot => this.sidebarTelemetry;

  private emit(listeners: Set<Listener>): void {
    for (const fn of listeners) fn();
  }

  private setStatus(next: StoreStatus): void {
    if (this.status.loaded === next.loaded && this.status.loadError === next.loadError) return;
    this.status = next;
    this.emit(this.statusListeners);
  }

  updateVault(updater: (cur: VaultState) => VaultState): void {
    const next = updater(this.vault);
    if (next === this.vault) return;
    this.vault = next;
    this.emit(this.vaultListeners);
  }

  setTelemetry(payload?: Pick<LiveTelemetryPayload, "services" | "unmanagedPorts">): void {
    if (!payload) return;
    this.telemetry = {
      services: payload.services,
      unmanagedPorts: payload.unmanagedPorts,
    };
    this.emit(this.telemetryListeners);

    const nextOnline = computeOnlineRouteSnapshot(payload.services, payload.unmanagedPorts);
    if (nextOnline.signature !== this.onlineRoutes.signature) {
      this.onlineRoutes = nextOnline;
      this.emit(this.onlineRouteListeners);
    }

    const nextSidebar = computeSidebarTelemetrySnapshot(payload.services, payload.unmanagedPorts);
    if (nextSidebar.signature !== this.sidebarTelemetry.signature) {
      this.sidebarTelemetry = nextSidebar;
      this.emit(this.sidebarTelemetryListeners);
    }
  }

  applySnapshot(snap: MyonSnapshotState): void {
    this.vault = {
      prefs: snap.prefs,
      watchRoots: snap.watchRoots,
      ignoreRules: snap.ignoreRules,
      seriesColors: snap.seriesColors,
      customColors: snap.customColors,
      projects: snap.projects,
      artifacts: snap.artifacts,
      serverPort: snap.serverPort,
      previewOrigin: snap.previewOrigin,
      platform: snap.platform,
    };
    this.emit(this.vaultListeners);
    this.setTelemetry({ services: snap.services, unmanagedPorts: snap.unmanagedPorts });
    this.setStatus({ loaded: true, loadError: null });
  }

  applyArtifactsPayload(payload: LiveArtifactsPayload): void {
    if (!this.status.loaded) return;
    this.updateVault((cur) => ({
      ...cur,
      artifacts: payload.artifacts,
      projects: payload.projects,
      watchRoots: payload.watchRoots ?? cur.watchRoots,
      seriesColors: payload.seriesColors ?? cur.seriesColors,
      customColors: payload.customColors ?? cur.customColors,
    }));
  }

  refreshAll = async (): Promise<void> => {
    const id = ++this.requestId;
    try {
      const snap = await api.getState();
      if (id !== this.requestId) return;
      this.applySnapshot(snap);
    } catch (err) {
      if (id === this.requestId) {
        this.setStatus({
          loaded: this.status.loaded,
          loadError: (err as Error).message,
        });
      }
    }
  };

  notifyReconnect(): void {
    this.emit(this.reconnectListeners);
    void this.refreshAll();
  }

  /* ---- Granular Local Patch Helpers (Eliminate Redundant refreshAll) ---- */

  patchPrefsLocal(partial: Partial<MyonPrefs>): void {
    this.updateVault((cur) => ({
      ...cur,
      prefs: { ...cur.prefs, ...partial },
    }));
  }

  setSeriesColorLocal(seriesKey: string, color: TrackColor | null): void {
    this.updateVault((cur) => {
      const next = { ...cur.seriesColors };
      if (color) next[seriesKey] = color;
      else delete next[seriesKey];
      return { ...cur, seriesColors: next };
    });
  }

  setSeriesColorsMap(seriesColors: Record<string, TrackColor>): void {
    this.updateVault((cur) => ({ ...cur, seriesColors }));
  }

  setCustomColors(customColors: CustomColorSlot[], seriesColors?: Record<string, TrackColor>): void {
    this.updateVault((cur) => ({
      ...cur,
      customColors,
      ...(seriesColors ? { seriesColors } : {}),
    }));
  }

  patchArtifactLocal(id: string, patch: Partial<Artifact>): void {
    this.updateVault((cur) => {
      let changed = false;
      const artifacts = cur.artifacts.map((a) => {
        if (a.id !== id) return a;
        changed = true;
        return { ...a, ...patch };
      });
      return changed ? { ...cur, artifacts } : cur;
    });
  }

  upsertArtifact(artifact: Artifact): void {
    this.updateVault((cur) => {
      const idx = cur.artifacts.findIndex((a) => a.id === artifact.id);
      const artifacts =
        idx >= 0
          ? cur.artifacts.map((a, i) => (i === idx ? artifact : a))
          : [artifact, ...cur.artifacts];

      let projects = cur.projects;
      const projIdx = cur.projects.findIndex((p) => p.id === artifact.projectId);
      if (projIdx >= 0 && !cur.projects[projIdx].folders.includes(artifact.folder)) {
        projects = cur.projects.map((p, i) =>
          i === projIdx ? { ...p, folders: [...p.folders, artifact.folder] } : p
        );
      }

      return { ...cur, artifacts, projects };
    });
  }

  removeArtifactLocal(id: string): void {
    this.updateVault((cur) => {
      const artifacts = cur.artifacts.filter((a) => a.id !== id);
      return artifacts.length === cur.artifacts.length ? cur : { ...cur, artifacts };
    });
  }

  addIgnoreRuleLocal(rule: IgnoreRule, fallbackArtifactId?: string): Artifact[] {
    const removed: Artifact[] = [];
    this.updateVault((cur) => {
      const hasRule = cur.ignoreRules.some((r) => r.id === rule.id);
      const ignoreRules = hasRule ? cur.ignoreRules : [...cur.ignoreRules, rule];
      const artifacts = cur.artifacts.filter((a) => {
        const matched =
          a.mode === "live" &&
          (rule.kind === "file"
            ? a.sourcePath === rule.path || a.id === fallbackArtifactId
            : isInsideDir(a.sourceDir, rule.path));
        if (matched) {
          removed.push(a);
          return false;
        }
        return true;
      });
      return { ...cur, ignoreRules, artifacts };
    });
    return removed;
  }

  removeIgnoreRuleLocal(ruleId: string, restoreArtifacts: Artifact[] = []): void {
    this.updateVault((cur) => {
      const ignoreRules = cur.ignoreRules.filter((r) => r.id !== ruleId);
      if (!restoreArtifacts.length) {
        return ignoreRules.length === cur.ignoreRules.length ? cur : { ...cur, ignoreRules };
      }
      const existingIds = new Set(cur.artifacts.map((a) => a.id));
      const toRestore = restoreArtifacts.filter((a) => !existingIds.has(a.id));
      const artifacts = toRestore.length ? [...toRestore, ...cur.artifacts] : cur.artifacts;
      return { ...cur, ignoreRules, artifacts };
    });
  }

  upsertProject(project: Project): void {
    this.updateVault((cur) => {
      const idx = cur.projects.findIndex((p) => p.id === project.id);
      const projects =
        idx >= 0
          ? cur.projects.map((p, i) => (i === idx ? project : p))
          : [...cur.projects, project];
      return { ...cur, projects };
    });
  }

  addProjectFolderLocal(projectId: string, folder: string): void {
    this.updateVault((cur) => {
      const idx = cur.projects.findIndex((p) => p.id === projectId);
      if (idx < 0 || cur.projects[idx].folders.includes(folder)) return cur;
      const projects = cur.projects.map((p, i) =>
        i === idx ? { ...p, folders: [...p.folders, folder] } : p
      );
      return { ...cur, projects };
    });
  }

  upsertServiceLocal(service: ServiceWithLive): void {
    const idx = this.telemetry.services.findIndex((s) => s.id === service.id);
    const services =
      idx >= 0
        ? this.telemetry.services.map((s, i) => (i === idx ? service : s))
        : [service, ...this.telemetry.services];
    this.setTelemetry({ services, unmanagedPorts: this.telemetry.unmanagedPorts });
  }

  removeServiceLocal(id: string): void {
    const services = this.telemetry.services.filter((s) => s.id !== id);
    if (services.length === this.telemetry.services.length) return;
    this.setTelemetry({ services, unmanagedPorts: this.telemetry.unmanagedPorts });
  }

  adoptPortLocal(port: number, service: ServiceWithLive): void {
    const idx = this.telemetry.services.findIndex((s) => s.id === service.id);
    const services =
      idx >= 0
        ? this.telemetry.services.map((s, i) => (i === idx ? service : s))
        : [service, ...this.telemetry.services];
    const unmanagedPorts = this.telemetry.unmanagedPorts.filter((u) => u.port !== port);
    this.setTelemetry({ services, unmanagedPorts });
  }
}

/* ==========================================================================
   React Contexts & Fine-Grained Hooks
   ========================================================================== */

const defaultStore = new MyonStore();

const StoreContext = createContext<MyonStore>(defaultStore);
export const VaultContext = createContext<VaultState>(INITIAL_VAULT_STATE);

function VaultProvider({ children }: { children: ReactNode }) {
  const store = useContext(StoreContext);
  const vault = useSyncExternalStore(store.subscribeVault, store.getVault, store.getVault);
  return <VaultContext.Provider value={vault}>{children}</VaultContext.Provider>;
}

export function MyonStoreProvider({
  children,
  store: providedStore,
}: {
  children: ReactNode;
  store?: MyonStore;
}) {
  const storeRef = useRef<MyonStore | null>(null);
  if (!storeRef.current) {
    storeRef.current = providedStore ?? new MyonStore();
  }
  const store = storeRef.current;

  useEffect(() => {
    if (providedStore) return;
    void store.refreshAll();
    const unsub = subscribeLiveEvents({
      onTelemetry: (payload) => store.setTelemetry(payload),
      onArtifacts: (payload) => store.applyArtifactsPayload(payload),
      onReconnect: () => store.notifyReconnect(),
    });
    return unsub;
  }, [store, providedStore]);

  return (
    <StoreContext.Provider value={store}>
      <VaultProvider>{children}</VaultProvider>
    </StoreContext.Provider>
  );
}

export function useMyonStore(): MyonStore {
  return useContext(StoreContext);
}

export function useVault(): VaultState {
  return useContext(VaultContext);
}

export function useStoreStatus(): StoreStatus {
  const store = useMyonStore();
  return useSyncExternalStore(store.subscribeStatus, store.getStatus, store.getStatus);
}

export function useOnlineRoutePorts(): OnlineRouteSnapshot {
  const store = useMyonStore();
  return useSyncExternalStore(
    store.subscribeOnlineRoutes,
    store.getOnlineRoutes,
    store.getOnlineRoutes
  );
}

export function useSidebarTelemetry(): SidebarTelemetrySnapshot {
  const store = useMyonStore();
  return useSyncExternalStore(
    store.subscribeSidebarTelemetry,
    store.getSidebarTelemetry,
    store.getSidebarTelemetry
  );
}

/**
 * Subscribe to TelemetryState only while `active` is true.
 * When `active` is false, retains the last snapshot (avoiding close-animation flicker)
 * and unsubscribes so background port heartbeats trigger 0 re-renders.
 */
export function useTelemetryWhen(active: boolean): TelemetryState {
  const store = useMyonStore();
  const frozenRef = useRef<TelemetryState>(store.getTelemetry());

  const subscribe = useCallback(
    (listener: () => void) => {
      if (!active) return () => {};
      return store.subscribeTelemetry(listener);
    },
    [store, active]
  );

  const getSnapshot = useCallback(() => {
    if (active) {
      frozenRef.current = store.getTelemetry();
    }
    return frozenRef.current;
  }, [store, active]);

  return useSyncExternalStore(subscribe, getSnapshot, getSnapshot);
}

/**
 * Report adaptive telemetry polling mode ("idle" | "normal" | "active")
 * based on document visibility and radar drawer state, deduplicated.
 */
export function useTelemetryModeSync(radarOpen: boolean): void {
  const store = useMyonStore();
  const lastModeRef = useRef<TelemetryPollingMode | null>(null);

  useEffect(() => {
    const computeMode = (): TelemetryPollingMode => {
      if (typeof document !== "undefined" && document.visibilityState === "hidden") {
        return "idle";
      }
      return radarOpen ? "active" : "normal";
    };

    const sync = (force = false) => {
      const next = computeMode();
      if (!force && lastModeRef.current === next) return;
      lastModeRef.current = next;
      void api.setTelemetryMode(next).catch(() => {
        // Silent fault tolerance when server is restarting or unavailable
      });
    };

    sync(false);

    const onVisibilityChange = () => sync(false);
    document.addEventListener("visibilitychange", onVisibilityChange);
    const unsubReconnect = store.onReconnect(() => sync(true));

    return () => {
      document.removeEventListener("visibilitychange", onVisibilityChange);
      unsubReconnect();
    };
  }, [store, radarOpen]);
}
