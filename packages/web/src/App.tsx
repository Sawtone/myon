import { lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState, type ComponentProps, type ComponentType } from "react";
import type {
  Artifact,
  MyonPrefs,
  Project,
  ServiceWithLive,
  TrackColor,
  UnmanagedPort,
} from "@myon/shared";
import { api } from "./api/client";
import { useI18n, useSyncLocalePref } from "./i18n";
import { formatShortcut, resolvePlatformTerminal, shortenHomePath } from "./utils/platform";
import { ErrorBoundary } from "./components/ErrorBoundary";
import type { ImportHubTab } from "./components/ImportHubModal";
import { Sidebar } from "./components/Sidebar";
import { VaultView, type ViewMode } from "./components/VaultView";
import type { ServiceActions } from "./components/ServicesView";
import "./styles/exploration.css";
import type { ToastItem } from "./components/ModalsAndPalette";
import {
  MyonStoreProvider,
  useMyonStore,
  useOnlineRoutePorts,
  useSidebarTelemetry,
  useStoreStatus,
  useTelemetryModeSync,
  useTelemetryWhen,
  useVault,
} from "./state/store";

// Keep each overlay mounted after its first request so CSS and dialog close transitions can finish.
function lazyOverlay<P extends { open: boolean }>(
  load: () => Promise<ComponentType<P>>,
  transition: "dialog" | "sheet" = "dialog"
) {
  const Overlay = lazy(async () => {
    const Component = await load();
    if (transition === "dialog") return { default: Component };

    // Start only after the chunk resolves. Paint the closed sheet/stage before applying .open.
    function AnimatedOverlay(props: P) {
      const [ready, setReady] = useState(false);
      useEffect(() => {
        let frame = requestAnimationFrame(() => {
          frame = requestAnimationFrame(() => setReady(true));
        });
        return () => cancelAnimationFrame(frame);
      }, []);
      return <Component {...props} open={ready && props.open} />;
    }
    return { default: AnimatedOverlay };
  });

  return function OnDemand(props: P) {
    const [mounted, setMounted] = useState(false);
    useEffect(() => {
      if (props.open) setMounted(true);
    }, [props.open]);
    if (!mounted && !props.open) return null;
    return (
      <Suspense fallback={null}>
        <Overlay {...props} />
      </Suspense>
    );
  };
}

const ProjectDetailSheet = lazyOverlay(async () => (await import("./components/ProjectDetailSheet")).ProjectDetailSheet, "sheet");
const PortRadarSheet = lazyOverlay(async () => (await import("./components/PortRadarSheet")).PortRadarSheet, "sheet");
const ImmersiveStage = lazyOverlay(async () => (await import("./components/ImmersiveStage")).ImmersiveStage, "sheet");
const DetailSheet = lazyOverlay(async () => (await import("./components/DetailSheet")).DetailSheet, "sheet");
const ImportHubModal = lazyOverlay(async () => (await import("./components/ImportHubModal")).ImportHubModal);

const loadModals = () => import("./components/ModalsAndPalette");
const CommandPalette = lazyOverlay(async () => (await loadModals()).CommandPalette);
const NewProjectModal = lazyOverlay(async () => (await loadModals()).NewProjectModal);
const NewServiceModal = lazyOverlay(async () => (await loadModals()).NewServiceModal);
const ToastStack = lazy(async () => ({ default: (await loadModals()).ToastStack }));

type AppToast = ToastItem & { archiveId?: string };
type Drawer = "radar" | { type: "project"; projectId: string } | SheetTarget;
type StageTarget = { type: "artifact" | "service"; id: string };
type SheetTarget = { type: "artifact" | "service"; id: string; aboveStage: boolean };

/* ==========================================================================
   Telemetry-Isolated Slot Components
   Keep high-frequency telemetry subscriptions completely outside AppContent
   so memory/uptime heartbeats trigger 0 re-renders in VaultView & workspace.
   ========================================================================== */

function SidebarSlot(props: Omit<ComponentProps<typeof Sidebar>, "looseCount" | "services" | "artifactCount">) {
  const sidebarTelemetry = useSidebarTelemetry();
  const seriesCount = useMemo(() => {
    const keys = new Set<string>();
    for (const a of props.artifacts) {
      if (a.stage === "archived") continue;
      keys.add(a.seriesKey || `${a.projectId}::${a.folder}::${a.id}`);
    }
    return keys.size;
  }, [props.artifacts]);

  return (
    <Sidebar
      {...props}
      looseCount={sidebarTelemetry.looseCount}
      artifactCount={seriesCount}
      services={sidebarTelemetry.services}
    />
  );
}

function ProjectDetailSheetSlot(props: {
  open: boolean;
  covered?: boolean;
  stackDepth?: number;
  backLabel?: string;
  onBack?: () => void;
  project: Project | null;
  actions: ServiceActions;
  onClose: () => void;
  onAdd: () => void;
  onError: (title: string) => void;
}) {
  const telemetry = useTelemetryWhen(props.open);
  // Keep the last target mounted through the exit animation, even from All.
  const [lastProject, setLastProject] = useState(props.project);
  useEffect(() => {
    if (props.project) setLastProject(props.project);
  }, [props.project]);
  const project = props.project ?? lastProject;
  const scopedServices = useMemo(
    () => telemetry.services.filter((s) => s.projectId === project?.id),
    [telemetry.services, project?.id]
  );

  if (!project) return null;
  return (
    <ProjectDetailSheet
      key={project.id}
      open={props.open}
      covered={props.covered}
      stackDepth={props.stackDepth}
      backLabel={props.backLabel}
      onBack={props.onBack}
      project={project}
      services={scopedServices}
      ports={telemetry.unmanagedPorts}
      actions={props.actions}
      onClose={props.onClose}
      onAdd={props.onAdd}
      onError={props.onError}
    />
  );
}

function PortRadarSheetSlot(props: {
  open: boolean;
  covered?: boolean;
  actions: ServiceActions;
  scanning: boolean;
  onRefresh: () => void;
  onClose: () => void;
  onClear: (ports: UnmanagedPort[]) => Promise<void>;
  onNotify: (title: string) => void;
}) {
  const telemetry = useTelemetryWhen(props.open);

  return (
    <PortRadarSheet
      open={props.open}
      covered={props.covered}
      services={telemetry.services}
      ports={telemetry.unmanagedPorts}
      actions={props.actions}
      scanning={props.scanning}
      onRefresh={props.onRefresh}
      onClose={props.onClose}
      onClear={props.onClear}
      onNotify={props.onNotify}
    />
  );
}

function ImmersiveStageSlot(props: {
  stage: StageTarget | null;
  stageArtifact: Artifact | null;
  stageSiblings: Artifact[];
  sheetAboveStage: boolean;
  routeOnline: (a: Artifact) => boolean;
  busySvc: Record<string, string>;
  onAutoCloseService: () => void;
  onLaunchService: (svc: ServiceWithLive) => void;
  onOpenNewServiceForRoute: (artifact: Artifact) => void;
  onClose: () => void;
  onSelectVersion: (id: string) => void;
  onToggleSheet: () => void;
  onOpenExternal: (url: string) => void;
  onCopyUrl: (url: string) => void;
}) {
  const { stage, stageArtifact, onAutoCloseService } = props;
  const needsTelemetry = Boolean(
    stage && (stage.type === "service" || stageArtifact?.kind === "route")
  );
  const telemetry = useTelemetryWhen(needsTelemetry);

  const stageService = useMemo(
    () =>
      stage?.type === "service"
        ? telemetry.services.find((s) => s.id === stage.id) || null
        : null,
    [stage, telemetry.services]
  );

  const stageRecipe = useMemo(() => {
    if (!stageArtifact || stageArtifact.routePort == null) return undefined;
    return telemetry.services.find(
      (s) => s.port === stageArtifact.routePort && s.projectId === stageArtifact.projectId
    );
  }, [stageArtifact, telemetry.services]);

  useEffect(() => {
    if (stage?.type === "service" && !stageService) {
      onAutoCloseService();
    }
  }, [stage, stageService, onAutoCloseService]);

  return (
    <ImmersiveStage
      routeOnline={!!stageArtifact && props.routeOnline(stageArtifact)}
      recipe={stageRecipe}
      launching={!!stageRecipe && !!props.busySvc[stageRecipe.id]}
      onLaunch={() => {
        if (stageRecipe) props.onLaunchService(stageRecipe);
        else if (stageArtifact) props.onOpenNewServiceForRoute(stageArtifact);
      }}
      open={Boolean(stage)}
      artifact={stageArtifact}
      siblings={props.stageSiblings}
      service={stageService}
      sheetOpen={props.sheetAboveStage}
      onClose={props.onClose}
      onSelectVersion={props.onSelectVersion}
      onToggleSheet={props.onToggleSheet}
      onOpenExternal={props.onOpenExternal}
      onCopyUrl={props.onCopyUrl}
    />
  );
}

function DetailSheetSlot(props: {
  sheet: SheetTarget | null;
  stackDepth?: number;
  backLabel?: string;
  onBack?: () => void;
  sheetArtifact: Artifact | null;
  hasOfflineCopy?: boolean;
  projects: Project[];
  terminal: MyonPrefs["terminal"];
  busySvc: Record<string, string>;
  routeOnline: (a: Artifact) => boolean;
  freezing: string[];
  onAutoCloseService: () => void;
  onEditService: (edit: ServiceWithLive) => void;
  onClose: () => void;
  onPatchArtifact: (id: string, body: Partial<Artifact>) => void;
  onSyncArtifact: (id: string) => void;
  onFreezeArtifact: (id: string) => void;
  onHideArtifact: (art: Artifact) => void;
  onIgnoreArtifactDir: (art: Artifact) => void;
  onDeleteArtifact: (id: string) => void;
  onOpenArtifactStage: (id: string) => void;
  onRevealPath: (targetPath: string) => void;
  onPatchServiceNotes: (id: string, notes: string) => void;
  onDeleteService: (id: string) => void;
  onLaunchService: (s: ServiceWithLive) => void;
  onRestartService: (s: ServiceWithLive) => void;
  onStopService: (s: ServiceWithLive) => void;
  onOpenServiceStage: (s: ServiceWithLive) => void;
}) {
  const { sheet, sheetArtifact, projects, onAutoCloseService } = props;
  const needsTelemetry = Boolean(
    sheet && (sheet.type === "service" || sheetArtifact?.kind === "route" || sheetArtifact?.kind === "snapshot")
  );
  const telemetry = useTelemetryWhen(needsTelemetry);

  const sheetService = useMemo(
    () =>
      sheet?.type === "service"
        ? telemetry.services.find((s) => s.id === sheet.id) || null
        : null,
    [sheet, telemetry.services]
  );

  const routeService = useMemo(() => {
    if (!sheetArtifact) return null;
    let port = sheetArtifact.routePort;
    if (port == null && sheetArtifact.frozenFromRoute) {
      try {
        const parsed = Number(new URL(sheetArtifact.frozenFromRoute).port);
        if (parsed > 0) port = parsed;
      } catch { /* ignore */ }
    }
    if (port == null) return null;
    return telemetry.services.find((s) => s.port === port && s.projectId === sheetArtifact.projectId) || null;
  }, [sheetArtifact, telemetry.services]);

  useEffect(() => {
    if (sheet?.type === "service" && !sheetService) {
      onAutoCloseService();
    }
  }, [sheet, sheetService, onAutoCloseService]);

  const project = useMemo(() => {
    if (sheetArtifact) return projects.find((p) => p.id === sheetArtifact.projectId) || null;
    if (sheetService) return projects.find((p) => p.id === sheetService.projectId) || null;
    return null;
  }, [projects, sheetArtifact, sheetService]);

  return (
    <DetailSheet
      routeOnline={!!sheetArtifact && props.routeOnline(sheetArtifact)}
      freezing={!!sheetArtifact && props.freezing.includes(sheetArtifact.id)}
      hasOfflineCopy={props.hasOfflineCopy}
      routeService={routeService}
      routeServiceBusy={routeService ? props.busySvc[routeService.id] : undefined}
      onEditService={props.onEditService}
      open={Boolean(sheet)}
      aboveStage={Boolean(sheet?.aboveStage)}
      stackDepth={props.stackDepth}
      backLabel={props.backLabel}
      onBack={props.onBack}
      artifact={sheetArtifact}
      service={sheetService}
      project={project}
      terminal={props.terminal}
      busyText={sheetService ? props.busySvc[sheetService.id] : undefined}
      onClose={props.onClose}
      onPatchArtifact={props.onPatchArtifact}
      onSyncArtifact={props.onSyncArtifact}
      onFreezeArtifact={props.onFreezeArtifact}
      onHideArtifact={props.onHideArtifact}
      onIgnoreArtifactDir={props.onIgnoreArtifactDir}
      onDeleteArtifact={props.onDeleteArtifact}
      onOpenArtifactStage={props.onOpenArtifactStage}
      onRevealPath={props.onRevealPath}
      onPatchServiceNotes={props.onPatchServiceNotes}
      onDeleteService={props.onDeleteService}
      onLaunchService={props.onLaunchService}
      onRestartService={props.onRestartService}
      onStopService={props.onStopService}
      onOpenServiceStage={props.onOpenServiceStage}
    />
  );
}

function CommandPaletteSlot(props: Omit<ComponentProps<typeof CommandPalette>, "services">) {
  const telemetry = useTelemetryWhen(props.open);

  return <CommandPalette {...props} services={telemetry.services} />;
}

/* ==========================================================================
   Main App Workspace (Subscribes ONLY to Vault + Stable OnlineRoutePorts)
   ========================================================================== */

const DEFAULT_RAIL_WIDTH = 224;

function clampRailWidth(width: number) {
  return Math.max(200, Math.min(340, Math.round(width)));
}

function useRailWidth(collapsed: boolean) {
  const [railWidth, setRailWidth] = useState(() => {
    try {
      const saved = localStorage.getItem("myon:railWidth")?.trim();
      if (saved && Number.isFinite(Number(saved))) return clampRailWidth(Number(saved));
    } catch {
      // Storage may be unavailable in private browsing.
    }
    return DEFAULT_RAIL_WIDTH;
  });
  const [drag, setDrag] = useState<{ pointerId: number; offset: number } | null>(null);

  useEffect(() => {
    if (drag) return;
    try {
      localStorage.setItem("myon:railWidth", String(railWidth));
    } catch { /* Keep the in-memory width. */ }
  }, [railWidth, drag]);

  useEffect(() => {
    if (!drag) return;
    const mobile = window.matchMedia("(max-width: 820px)");
    const stop = () => setDrag(null);
    if (collapsed || mobile.matches) {
      stop();
      return;
    }
    const move = (e: PointerEvent) => {
      if (e.pointerId === drag.pointerId) setRailWidth(clampRailWidth(e.clientX + drag.offset));
    };
    const end = (e: PointerEvent) => {
      if (e.pointerId === drag.pointerId) stop();
    };
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", end);
    window.addEventListener("pointercancel", end);
    window.addEventListener("blur", stop);
    mobile.addEventListener("change", stop);
    return () => {
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", end);
      window.removeEventListener("pointercancel", end);
      window.removeEventListener("blur", stop);
      mobile.removeEventListener("change", stop);
    };
  }, [drag, collapsed]);

  return {
    railWidth,
    resizing: !!drag,
    onResizeStart(e: React.PointerEvent<HTMLDivElement>) {
      if (drag || !e.isPrimary || e.button !== 0 || collapsed || window.innerWidth <= 820) return;
      e.currentTarget.setPointerCapture(e.pointerId);
      setDrag({ pointerId: e.pointerId, offset: railWidth - e.clientX });
    },
    onResizeWidth: (width: number) => setRailWidth(clampRailWidth(width)),
    onResetWidth: () => setRailWidth(DEFAULT_RAIL_WIDTH),
  };
}

function AppContent() {
  const { t } = useI18n();
  const store = useMyonStore();
  const { loaded, loadError } = useStoreStatus();
  const vault = useVault();
  useSyncLocalePref(vault.prefs.locale);
  const terminal = resolvePlatformTerminal(vault.prefs.terminal, vault.platform);
  const onlineRoutes = useOnlineRoutePorts();

  const [drawerStack, setDrawerStack] = useState<Drawer[]>([]);
  const [viewMode, setViewMode] = useState<ViewMode>(() => {
    try {
      const saved = localStorage.getItem("myon:viewMode");
      if (saved === "gallery" || saved === "list" || saved === "timeline") return saved;
    } catch { /* ignore */ }
    return "gallery";
  });
  useEffect(() => {
    try {
      localStorage.setItem("myon:viewMode", viewMode);
    } catch { /* ignore */ }
  }, [viewMode]);
  const openDrawer = useCallback((next: Drawer) => setDrawerStack([next]), []);
  const pushDrawer = useCallback((next: Drawer) => {
    setDrawerStack((prev) => {
      const kind = next === "radar" ? "radar" : next.type === "project" ? "project" : "sheet";
      const filtered = prev.filter((item) => {
        const itemKind = item === "radar" ? "radar" : item.type === "project" ? "project" : "sheet";
        return itemKind !== kind;
      });
      return [...filtered, next];
    });
  }, []);
  const popDrawer = useCallback(() => setDrawerStack((prev) => prev.slice(0, -1)), []);
  const closeAllDrawers = useCallback(() => setDrawerStack([]), []);

  const radarIdx = drawerStack.indexOf("radar");
  const radarOpen = radarIdx >= 0;
  const radarCovered = radarOpen && radarIdx < drawerStack.length - 1;

  const projectIdx = drawerStack.findIndex((d) => typeof d === "object" && d.type === "project");
  const projectDrawerId = projectIdx >= 0 ? (drawerStack[projectIdx] as { type: "project"; projectId: string }).projectId : null;
  const projectCovered = projectIdx >= 0 && projectIdx < drawerStack.length - 1;
  const projectBackDrawer = projectIdx > 0 ? drawerStack[projectIdx - 1] : null;
  const projectBackLabel = projectBackDrawer === "radar" ? t("radar.title") : undefined;

  const inspectedProject = useMemo(
    () => vault.projects.find((p) => p.id === projectDrawerId) ?? null,
    [vault.projects, projectDrawerId]
  );

  const sheetIdx = drawerStack.findIndex((d) => typeof d === "object" && d.type !== "project");
  const sheet = sheetIdx >= 0 ? (drawerStack[sheetIdx] as SheetTarget) : null;
  const sheetBackDrawer = sheetIdx > 0 ? drawerStack[sheetIdx - 1] : null;
  const sheetBackLabel =
    sheetBackDrawer === "radar"
      ? t("radar.title")
      : typeof sheetBackDrawer === "object" && sheetBackDrawer?.type === "project"
      ? t("project.title")
      : undefined;
  const [freezing, setFreezing] = useState<string[]>([]);
  const [projectId, setProjectId] = useState<string | null>(null);
  const [folder, setFolder] = useState<string | null>(null);

  const [railCollapsed, setRailCollapsed] = useState(false);
  const [mobileRailOpen, setMobileRailOpen] = useState(false);
  const { resizing, ...rail } = useRailWidth(railCollapsed);
  const [folderHover, setFolderHover] = useState<{ key: string; source?: HTMLElement } | null>(null);
  const hoveredFolderKey = folderHover?.key ?? null;
  const handleHoverFolder = useCallback((key: string | null, source?: HTMLElement) => {
    setFolderHover((current) => {
      if (key !== null) return { key, source };
      return source && current?.source !== source ? current : null;
    });
  }, []);
  // Removing a hovered card or folder via SSE does not dispatch mouseleave.
  useEffect(() => {
    if (folderHover?.source && !folderHover.source.isConnected) {
      handleHoverFolder(null, folderHover.source);
    }
  }, [folderHover, handleHoverFolder, vault.artifacts, vault.projects, projectId, folder]);

  const [timeGrouped, setTimeGrouped] = useState(() => {
    try {
      return localStorage.getItem("myon:timeGrouped") !== "0";
    } catch {
      return true;
    }
  });
  useEffect(() => {
    try {
      localStorage.setItem("myon:timeGrouped", timeGrouped ? "1" : "0");
    } catch { /* Keep the in-memory preference. */ }
  }, [timeGrouped]);
  const [busySvc, setBusySvc] = useState<Record<string, string>>({});
  const [killingPorts, setKillingPorts] = useState<Record<string, boolean>>({});
  const [scanningPorts, setScanningPorts] = useState(false);

  const [stage, setStage] = useState<StageTarget | null>(null);

  const [importHub, setImportHub] = useState<{ open: boolean; tab: ImportHubTab }>({ open: false, tab: "watch" });
  const [newProjectOpen, setNewProjectOpen] = useState(false);
  const [serviceForm, setServiceForm] = useState<{
    projectId: string | null;
    port?: number;
    edit?: ServiceWithLive;
  } | null>(null);
  const [afterProject, setAfterProject] = useState<"import" | "service" | null>(null);
  const [cmdOpen, setCmdOpen] = useState(false);
  const [toasts, setToasts] = useState<AppToast[]>([]);

  // Report adaptive polling mode (idle / active / normal) with deduplication
  useTelemetryModeSync(radarOpen);

  const handleManageRoots = useCallback(() => {
    setMobileRailOpen(false);
    setImportHub({ open: true, tab: "watch" });
  }, []);
  const requestImport = useCallback(() => {
    setMobileRailOpen(false);
    setImportHub({ open: true, tab: "import" });
  }, []);
  const closeImportHub = () => setImportHub((hub) => ({ ...hub, open: false }));

  const pushToast = useCallback((item: Omit<AppToast, "id">, duration = 4500) => {
    const id = Date.now() + Math.random();
    setToasts((prev) => {
      const remaining = item.archiveId ? prev.filter((toast) => toast.archiveId !== item.archiveId) : prev;
      return [...remaining.slice(-1), { ...item, id, duration: item.duration ?? duration }];
    });
  }, []);

  const dismissToast = useCallback((id: number) => {
    setToasts((prev) => prev.filter((t) => t.id !== id));
  }, []);

  const refreshPorts = useCallback(async () => {
    setScanningPorts(true);
    try {
      const telemetry = await api.scanPorts();
      store.setTelemetry(telemetry);
    } catch {
      // Keep current snapshot if transient scan fails
    } finally {
      setScanningPorts(false);
    }
  }, [store]);

  useEffect(() => {
    if (!radarOpen) return;
    void refreshPorts();
    const onFocus = () => void refreshPorts();
    window.addEventListener("focus", onFocus);
    return () => window.removeEventListener("focus", onFocus);
  }, [radarOpen, refreshPorts]);

  useEffect(() => {
    if (!loaded) return;
    document.documentElement.setAttribute("data-theme", vault.prefs.theme);
  }, [loaded, vault.prefs.theme]);

  const handleSetSeriesColor = useCallback(
    async (seriesKey: string, color: TrackColor | null) => {
      store.setSeriesColorLocal(seriesKey, color);
      try {
        const res = await api.setSeriesColor(seriesKey, color);
        store.setSeriesColorsMap(res.seriesColors);
      } catch (err) {
        pushToast({ title: t("toast.colorUpdateFailed"), sub: (err as Error).message });
        void store.refreshAll();
      }
    },
    [store, pushToast, t]
  );

  const handleAddCustomColor = useCallback(
    async (hex: string, assignSeriesKey?: string): Promise<void> => {
      try {
        const { slot, customColors } = await api.addCustomColor(hex);
        store.setCustomColors(customColors);
        if (assignSeriesKey) {
          await handleSetSeriesColor(assignSeriesKey, slot.id);
        }
      } catch (err) {
        pushToast({ title: t("toast.colorAddFailed"), sub: (err as Error).message });
      }
    },
    [store, handleSetSeriesColor, pushToast, t]
  );

  const handleDeleteCustomColor = useCallback(
    async (id: string) => {
      try {
        const res = await api.deleteCustomColor(id);
        store.setCustomColors(res.customColors, res.seriesColors);
      } catch (err) {
        pushToast({ title: t("toast.colorDeleteFailed"), sub: (err as Error).message });
        void store.refreshAll();
      }
    },
    [store, pushToast, t]
  );

  const handleUpdatePrefs = useCallback(
    async (partial: Partial<MyonPrefs>) => {
      if (!store.getStatus().loaded) return;
      store.patchPrefsLocal(partial);
      try {
        const res = await api.patchPrefs(partial);
        store.patchPrefsLocal(res.prefs);
      } catch (err) {
        pushToast({ title: t("toast.prefsSaveFailed"), sub: (err as Error).message });
        void store.refreshAll();
      }
    },
    [store, pushToast, t]
  );

  const toggleTheme = useCallback(() => {
    if (!store.getStatus().loaded) return;
    const curTheme = store.getVault().prefs.theme;
    void handleUpdatePrefs({ theme: curTheme === "light" ? "dark" : "light" });
  }, [store, handleUpdatePrefs]);

  // Global keyboard shortcuts
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const activeDialog = document.querySelector("dialog[open]:not([data-closing])");
      const meta = e.metaKey || e.ctrlKey;
      if (meta && e.key.toLowerCase() === "k") {
        if (!activeDialog || activeDialog.classList.contains("cmd-modal")) {
          e.preventDefault();
          setCmdOpen((o) => !o);
        }
        return;
      }
      if (activeDialog) return;
      if (meta && e.key.toLowerCase() === "b") {
        e.preventDefault();
        setRailCollapsed((c) => !c);
      } else if (meta && e.key.toLowerCase() === "i") {
        e.preventDefault();
        handleManageRoots();
      } else if (meta && e.shiftKey && e.key.toLowerCase() === "l") {
        e.preventDefault();
        toggleTheme();
      } else if (e.key === "Escape" && !stage) {
        popDrawer();
      }
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [stage, toggleTheme, handleManageRoots, popDrawer]);

  const currentProject = useMemo(
    () => vault.projects.find((p) => p.id === projectId) || null,
    [vault.projects, projectId]
  );

  // Collapse route + frozen snapshot pairs of the same version into one seamless Dev Route entry:
  // show the live route (green dot) while its dev server is online, and seamlessly fall back to
  // the frozen offline snapshot (ice blue dot) whenever the dev server is offline.
  const visibleArtifacts = useMemo(() => {
    const routes = vault.artifacts.filter((a) => a.kind === "route");
    const snapshots = vault.artifacts.filter((a) => a.kind === "snapshot");
    if (!routes.length || !snapshots.length) return vault.artifacts;

    const matchesPair = (route: Artifact, snap: Artifact) =>
      route.projectId === snap.projectId &&
      ((snap.frozenFromRoute && route.routeUrl && snap.frozenFromRoute === route.routeUrl) ||
        (route.seriesKey === snap.seriesKey && route.version === snap.version));

    const hiddenIds = new Set<string>();
    for (const route of routes) {
      const paired = snapshots.find((s) => !hiddenIds.has(s.id) && matchesPair(route, s));
      if (!paired) continue;
      if (onlineRoutes.isRouteOnline(route)) {
        hiddenIds.add(paired.id);
      } else {
        hiddenIds.add(route.id);
      }
    }
    return hiddenIds.size ? vault.artifacts.filter((a) => !hiddenIds.has(a.id)) : vault.artifacts;
  }, [vault.artifacts, onlineRoutes]);

  const scopedArtifacts = useMemo(() => {
    return visibleArtifacts.filter((a) => {
      if (projectId && a.projectId !== projectId) return false;
      if (folder && a.folder !== folder) return false;
      return true;
    });
  }, [visibleArtifacts, projectId, folder]);

  const stageArtifact = useMemo(
    () =>
      stage?.type === "artifact"
        ? vault.artifacts.find((a) => a.id === stage.id) || null
        : null,
    [stage, vault.artifacts]
  );

  const stageSiblings = useMemo(() => {
    if (!stageArtifact) return [];
    const baseList = visibleArtifacts.some((a) => a.id === stageArtifact.id)
      ? visibleArtifacts
      : [stageArtifact, ...visibleArtifacts.filter((a) => !(a.seriesKey === stageArtifact.seriesKey && a.version === stageArtifact.version))];
    const bySeries = baseList.filter((a) => a.seriesKey === stageArtifact.seriesKey);
    if (stageArtifact.track || bySeries.length > 1) return bySeries;
    return baseList.filter(
      (a) => a.projectId === stageArtifact.projectId && a.folder === stageArtifact.folder
    );
  }, [stageArtifact, visibleArtifacts]);

  const sheetArtifact = useMemo(
    () =>
      sheet?.type === "artifact"
        ? vault.artifacts.find((a) => a.id === sheet.id) || null
        : null,
    [sheet, vault.artifacts]
  );

  useEffect(() => {
    if (!loaded) return;
    if (stage?.type === "artifact" && !stageArtifact) setStage(null);
    if (sheet?.type === "artifact" && !sheetArtifact) {
      setDrawerStack((prev) => prev.filter((d) => !(typeof d === "object" && d.type === "artifact")));
    }
    if (projectDrawerId && !inspectedProject) {
      setDrawerStack((prev) => prev.filter((d) => !(typeof d === "object" && d.type === "project")));
    }
    if (projectId && !currentProject) {
      setProjectId(null);
      setFolder(null);
      closeAllDrawers();
    }
  }, [loaded, stage, stageArtifact, sheet, sheetArtifact, projectId, currentProject, projectDrawerId, inspectedProject, closeAllDrawers]);

  /* ---- Action Handlers ---- */
  const handleLaunchService = useCallback(
    async (svc: ServiceWithLive) => {
      try {
        setBusySvc((b) => ({ ...b, [svc.id]: t("toast.launching") }));
        const res = await api.launchService(svc.id);
        pushToast({ title: `${svc.name} · ${res.terminal}`, sub: res.message }, 4500);
      } catch (err) {
        pushToast({ title: t("toast.launchFailed"), sub: (err as Error).message });
      } finally {
        setBusySvc((b) => {
          const next = { ...b };
          delete next[svc.id];
          return next;
        });
      }
    },
    [pushToast, t]
  );

  const handleRestartService = useCallback(
    async (svc: ServiceWithLive) => {
      try {
        setBusySvc((b) => ({ ...b, [svc.id]: t("toast.restarting") }));
        const res = await api.restartService(svc.id);
        pushToast({ title: t("toast.restartingService", { name: svc.name }), sub: res.message }, 2400);
      } catch (err) {
        pushToast({ title: t("toast.restartFailed"), sub: (err as Error).message });
      } finally {
        window.setTimeout(() => {
          setBusySvc((b) => {
            const next = { ...b };
            delete next[svc.id];
            return next;
          });
        }, 900);
      }
    },
    [pushToast, t]
  );

  const handleStopService = useCallback(
    async (svc: ServiceWithLive) => {
      try {
        setBusySvc((b) => ({ ...b, [svc.id]: t("toast.stopping") }));
        const res = await api.stopService(svc.id);
        if (res.telemetry) store.setTelemetry(res.telemetry);
        else void refreshPorts();
        if (!res.ok) throw new Error(t("toast.processStillRunning"));
        const isWin = vault.platform === "win32";
        const cmd = svc.pid
          ? t("toast.stopCmdDetail", {
              cmd: isWin
                ? res.signal === "SIGKILL"
                  ? "taskkill /F /T /PID"
                  : "taskkill /T /PID"
                : res.signal === "SIGKILL"
                ? "kill -9"
                : "kill -TERM",
              pid: svc.pid,
              port: svc.port,
            })
          : undefined;
        pushToast(
          {
            tone: "success",
            title: t("toast.serviceStopped", { name: svc.name }),
            sub: t("toast.portReleased", { port: svc.port }),
            command: cmd,
          },
          3600
        );
      } catch (err) {
        void refreshPorts();
        pushToast({ tone: "error", title: t("toast.stopFailed"), sub: (err as Error).message });
      } finally {
        setBusySvc((b) => {
          const next = { ...b };
          delete next[svc.id];
          return next;
        });
      }
    },
    [store, vault.platform, refreshPorts, pushToast, t]
  );

  const handleOpenServiceStage = useCallback(
    (svc: ServiceWithLive) => {
      if (svc.status !== "online") {
        pushToast({
          title: t("toast.portNotRunning", { port: svc.port }),
          sub: t("toast.launchBeforePreview"),
          actionLabel: t("common.launchTerminal", { terminal }),
          onAction: () => void handleLaunchService(svc),
        });
        return;
      }
      closeAllDrawers();
      setStage({ type: "service", id: svc.id });
    },
    [terminal, pushToast, handleLaunchService, closeAllDrawers, t]
  );

  const handleAdoptPort = useCallback(
    async (u: UnmanagedPort, target: string | { projectId?: string; projectName?: string }) => {
      try {
        const res = await api.adoptPort(u.port, target);
        if (res.project) store.upsertProject(res.project);
        store.adoptPortLocal(u.port, res.service);
        pushToast(
          {
            title: t("toast.portAdopted", { port: u.port }),
            sub: t("toast.portAdoptedSub", { name: u.processName }),
          },
          2400
        );
      } catch (err) {
        pushToast({ title: t("toast.adoptFailed"), sub: (err as Error).message });
      }
    },
    [store, pushToast, t]
  );

  const handleToggleStar = useCallback(
    async (art: Artifact) => {
      const nextStarred = !art.starred;
      store.patchArtifactLocal(art.id, { starred: nextStarred });
      try {
        const res = await api.patchArtifact(art.id, { starred: nextStarred });
        store.upsertArtifact(res.artifact);
      } catch (err) {
        store.patchArtifactLocal(art.id, { starred: art.starred });
        pushToast({ title: t("toast.starUpdateFailed"), sub: (err as Error).message });
      }
    },
    [store, pushToast, t]
  );

  const handlePatchArtifact = useCallback(
    async (id: string, body: Partial<Artifact>) => {
      store.patchArtifactLocal(id, body);
      try {
        const res = await api.patchArtifact(id, body);
        store.upsertArtifact(res.artifact);
      } catch (err) {
        void store.refreshAll();
        pushToast({ title: t("toast.saveChangesFailed"), sub: (err as Error).message });
      }
    },
    [store, pushToast, t]
  );

  const handleArchiveArtifact = useCallback(
    async (art: Artifact) => {
      const prevStage = art.stage;
      store.patchArtifactLocal(art.id, { stage: "archived" });
      try {
        const res = await api.patchArtifact(art.id, { stage: "archived" });
        store.upsertArtifact(res.artifact);
        setDrawerStack((prev) => prev.filter((d) => !(typeof d === "object" && d.type === "artifact" && d.id === art.id)));
        pushToast(
          {
            archiveId: art.id,
            title: t("toast.archivedTitle", { title: art.title }),
            sub: t("toast.archivedSub"),
            actionLabel: t("common.undo"),
            onAction: async () => {
              const targetStage = prevStage === "archived" ? "iterating" : prevStage;
              store.patchArtifactLocal(art.id, { stage: targetStage });
              try {
                const restored = await api.patchArtifact(art.id, { stage: targetStage });
                store.upsertArtifact(restored.artifact);
              } catch (err) {
                void store.refreshAll();
                pushToast({ title: t("toast.unarchiveFailed"), sub: (err as Error).message });
              }
            },
          },
          4800
        );
      } catch (err) {
        store.patchArtifactLocal(art.id, { stage: prevStage });
        pushToast({ title: t("toast.archiveFailed"), sub: (err as Error).message });
      }
    },
    [store, pushToast, t]
  );

  const handleRestoreArtifact = useCallback(
    async (art: Artifact) => {
      try {
        const { artifact } = await api.patchArtifact(art.id, { stage: "iterating" });
        store.upsertArtifact(artifact);
        pushToast(
          {
            archiveId: art.id,
            title: t("toast.restoredTitle", { title: artifact.title }),
            sub: t("toast.restoredSub"),
          },
          2400
        );
      } catch (err) {
        pushToast({ title: t("toast.restoreFailed"), sub: (err as Error).message });
      }
    },
    [store, pushToast, t]
  );

  const handleHideArtifact = useCallback(
    async (art: Artifact) => {
      try {
        const { rule } = await api.addIgnoreRule("file", art.sourcePath);
        const removed = store.addIgnoreRuleLocal(rule, art.id);
        setDrawerStack((prev) => prev.filter((d) => !(typeof d === "object" && d.type === "artifact" && d.id === art.id)));
        setStage((cur) => (cur?.id === art.id ? null : cur));
        pushToast(
          {
            title: t("toast.hiddenTitle", { title: art.title }),
            sub: t("toast.hiddenSub"),
            actionLabel: t("common.undo"),
            onAction: async () => {
              try {
                await api.deleteIgnoreRule(rule.id);
                store.removeIgnoreRuleLocal(rule.id, removed);
              } catch (err) {
                void store.refreshAll();
                pushToast({ title: t("toast.restoreFailed"), sub: (err as Error).message });
              }
            },
          },
          5500
        );
      } catch (err) {
        pushToast({ title: t("toast.hideFailed"), sub: (err as Error).message });
      }
    },
    [store, pushToast, t]
  );

  const handleIgnoreArtifactDir = useCallback(
    async (art: Artifact) => {
      try {
        const { rule } = await api.addIgnoreRule("dir", art.sourceDir);
        const removed = store.addIgnoreRuleLocal(rule, art.id);
        setDrawerStack((prev) => prev.filter((d) => !(typeof d === "object" && d.type === "artifact" && d.id === art.id)));
        setStage((cur) => (cur?.id === art.id ? null : cur));
        pushToast(
          {
            title: t("toast.ignoredDirTitle"),
            sub: art.sourceDir,
            actionLabel: t("common.undo"),
            onAction: async () => {
              try {
                await api.deleteIgnoreRule(rule.id);
                store.removeIgnoreRuleLocal(rule.id, removed);
              } catch (err) {
                void store.refreshAll();
                pushToast({ title: t("toast.restoreFailed"), sub: (err as Error).message });
              }
            },
          },
          5500
        );
      } catch (err) {
        pushToast({ title: t("toast.ignoreDirFailed"), sub: (err as Error).message });
      }
    },
    [store, pushToast, t]
  );

  const handleFreezeArtifact = useCallback(
    async (id: string) => {
      if (freezing.includes(id)) return;
      const route = store.getVault().artifacts.find((a) => a.id === id)?.kind === "route";
      setFreezing((prev) => [...prev, id]);
      try {
        const { artifact } = await (route ? api.freezeRoute(id) : api.freezeArtifact(id));
        store.upsertArtifact(artifact);
        setDrawerStack((prev) =>
          prev.map((d) => (typeof d === "object" && d.type === "artifact" && d.id === id ? { ...d, id: artifact.id } : d))
        );
        if (route) {
          pushToast(
            {
              title: t("toast.routeFrozenTitle"),
              actionLabel: t("toast.previewSnapshot"),
              onAction: () => {
                closeAllDrawers();
                setStage({ type: "artifact", id: artifact.id });
              },
            },
            6000
          );
          return;
        }
        pushToast(
          {
            title: t("toast.artifactFrozenTitle", { title: artifact.title }),
            sub: t("toast.artifactFrozenSub", { dir: artifact.vaultRelDir }),
          },
          2400
        );
      } catch (err) {
        pushToast({ title: t("toast.freezeFailed"), sub: (err as Error).message });
      } finally {
        setFreezing((prev) => prev.filter((x) => x !== id));
      }
    },
    [freezing, store, pushToast, t]
  );

  const handleKillUnmanaged = useCallback(
    async (u: UnmanagedPort) => {
      if (killingPorts[u.id]) return;
      setKillingPorts((prev) => ({ ...prev, [u.id]: true }));
      try {
        const res = await api.killPort(u.pid, u.port);
        if (res.telemetry) store.setTelemetry(res.telemetry);
        else await refreshPorts();
        if (!res.ok) throw new Error(t("toast.processStillRunning"));
        const isWin = vault.platform === "win32";
        const sigCmd =
          res.signal === "SIGKILL"
            ? t(isWin ? "toast.killSigkillWin" : "toast.killSigkill", { pid: u.pid, port: u.port })
            : res.signal === "ALREADY_EXITED"
            ? t("toast.killAlreadyExited", { pid: u.pid, port: u.port })
            : t(isWin ? "toast.killSigtermWin" : "toast.killSigterm", { pid: u.pid, port: u.port });
        const metaParts = [
          u.cwd ? shortenHomePath(u.cwd) : "",
          u.uptime ? t("toast.runningDuration", { uptime: u.uptime }) : "",
          u.memoryMB ? t("toast.freedMemory", { mb: u.memoryMB }) : "",
        ].filter(Boolean);
        pushToast(
          {
            tone: "success",
            title: t("toast.portKilledTitle", { port: u.port, name: u.processName }),
            sub: metaParts.join(" · ") || undefined,
            command: sigCmd,
          },
          3600
        );
      } catch (err) {
        void refreshPorts();
        pushToast({ tone: "error", title: t("toast.killFailed"), sub: (err as Error).message });
      } finally {
        setKillingPorts((prev) => {
          const next = { ...prev };
          delete next[u.id];
          return next;
        });
      }
    },
    [killingPorts, store, vault.platform, refreshPorts, pushToast, t]
  );

  const handleOpenStageArtifact = useCallback((id: string) => {
    closeAllDrawers();
    setStage({ type: "artifact", id });
  }, [closeAllDrawers]);

  const handleInspectArtifact = useCallback((id: string) => {
    openDrawer({ type: "artifact", id, aboveStage: false });
  }, [openDrawer]);

  // A new workspace can mount before the previous scan completes.
  const pendingRescan = useRef<Promise<void> | null>(null);
  const handleRescan = useCallback(() => {
    if (pendingRescan.current) return pendingRescan.current;
    pendingRescan.current = api.rescanWatchRoots()
      .then((snap) => {
        store.applyArtifactsPayload(snap);
        pushToast({ title: t("toast.rescanDone") }, 1600);
      })
      .catch((err: Error) => pushToast({ title: t("toast.rescanFailed"), sub: err.message }))
      .finally(() => { pendingRescan.current = null; });
    return pendingRescan.current;
  }, [store, pushToast, t]);

  const handleSyncArtifact = useCallback(
    async (id: string) => {
      try {
        const res = await api.syncArtifact(id);
        store.upsertArtifact(res.artifact);
        setDrawerStack((prev) =>
          prev.map((d) => (typeof d === "object" && d.type === "artifact" && d.id === id ? { ...d, id: res.artifact.id } : d))
        );
        setStage((cur) => (cur?.type === "artifact" && cur.id === id ? { ...cur, id: res.artifact.id } : cur));
        pushToast(
          {
            title: t("toast.syncDoneTitle", { version: res.artifact.version }),
            sub: t("toast.syncDoneSub"),
          },
          2400
        );
      } catch (err) {
        pushToast({ title: t("toast.syncFailed"), sub: (err as Error).message });
      }
    },
    [store, pushToast, t]
  );

  const handleDeleteArtifact = useCallback(
    async (id: string) => {
      try {
        await api.deleteArtifact(id);
        store.removeArtifactLocal(id);
        setDrawerStack((prev) => prev.filter((d) => !(typeof d === "object" && d.type === "artifact" && d.id === id)));
        setStage((cur) => (cur?.id === id ? null : cur));
        pushToast({ title: t("toast.artifactDeleted") }, 2400);
      } catch (err) {
        pushToast({ title: t("toast.deleteFailed"), sub: (err as Error).message });
      }
    },
    [store, pushToast, t]
  );

  const handlePatchServiceNotes = useCallback(
    async (id: string, notes: string) => {
      try {
        const res = await api.patchService(id, { notes });
        if (res.service) store.upsertServiceLocal(res.service);
      } catch (err) {
        void store.refreshAll();
        pushToast({ title: t("toast.notesSaveFailed"), sub: (err as Error).message });
      }
    },
    [store, pushToast, t]
  );

  const handleDeleteService = useCallback(
    async (id: string) => {
      try {
        await api.deleteService(id);
        store.removeServiceLocal(id);
        setDrawerStack((prev) => prev.filter((d) => !(typeof d === "object" && d.type === "service" && d.id === id)));
        pushToast({ title: t("toast.serviceDeleted") }, 2400);
      } catch (err) {
        void store.refreshAll();
        pushToast({ title: t("toast.serviceDeleteFailed"), sub: (err as Error).message });
      }
    },
    [store, pushToast, t]
  );

  const handleClearPorts = useCallback(
    async (ports: UnmanagedPort[]) => {
      try {
        const res = await api.killBatch(ports);
        if (res.telemetry) store.setTelemetry(res.telemetry);
        else await refreshPorts();
        const killed = res.killed ?? [];
        const killedPids = new Set(killed.map((k) => k.pid));
        const totalMem = ports
          .filter((p) => (killedPids.size ? killedPids.has(p.pid) : true))
          .reduce((sum, p) => sum + (p.memoryMB || 0), 0);
        const portList = killed.length ? killed.map((k) => `:${k.port}`) : ports.map((p) => `:${p.port}`);
        const portPreview =
          portList.slice(0, 4).join(", ") +
          (portList.length > 4 ? t("toast.moreCountSuffix", { count: portList.length }) : "");
        const pidList = killed.length
          ? killed.map((k) => String(k.pid))
          : [...new Set(ports.map((p) => String(p.pid)))];
        const pidPreview = pidList.slice(0, 4).join(" ") + (pidList.length > 4 ? ` …(+${pidList.length - 4})` : "");
        const hasForced = killed.some((k) => k.signal === "SIGKILL");
        const subParts = [
          t("toast.releasedPorts", { ports: portPreview }),
          totalMem ? t("toast.totalMemory", { mb: totalMem }) : "",
          res.failed ? t("toast.failedCount", { count: res.failed }) : "",
        ].filter(Boolean);
        const isWin = vault.platform === "win32";
        pushToast(
          {
            tone: res.failed ? "default" : "success",
            title: t(res.stopped === 1 ? "toast.clearedLooseTitleOne" : "toast.clearedLooseTitle", {
              count: res.stopped,
            }),
            sub: subParts.join(" · "),
            command: isWin
              ? t("toast.clearedLooseCmdWin", {
                  pids: pidPreview,
                  stopped: res.stopped,
                  total: res.stopped + res.failed,
                })
              : t("toast.clearedLooseCmd", {
                  sig: hasForced ? "-9" : "-TERM",
                  pids: pidPreview,
                  stopped: res.stopped,
                  total: res.stopped + res.failed,
                }),
          },
          3600
        );
      } catch (err) {
        void refreshPorts();
        pushToast({ tone: "error", title: t("toast.clearFailed"), sub: (err as Error).message });
      }
    },
    [store, vault.platform, refreshPorts, pushToast, t]
  );

  const serviceActions: ServiceActions = useMemo(
    () => ({
      platform: vault.platform,
      terminal,
      projects: vault.projects,
      busyIds: busySvc,
      killingPortIds: killingPorts,
      onLaunch: handleLaunchService,
      onStop: handleStopService,
      onOpenStage: handleOpenServiceStage,
      onRestart: handleRestartService,
      onAdopt: handleAdoptPort,
      onKill: handleKillUnmanaged,
      onNewProject: () => setNewProjectOpen(true),
      onRevealPath: (targetPath) =>
        void api
          .revealInFinder(targetPath)
          .catch((err) => pushToast({ tone: "error", title: t("toast.openDirFailed"), sub: (err as Error).message })),
      onOpenUrl: (url) => void api.openExternalUrl(url).catch(() => window.open(url, "_blank")),
      onInspect: (id) => {
        pushDrawer({ type: "service", id, aboveStage: false });
      },
      onInspectProject: (pid) => {
        pushDrawer({ type: "project", projectId: pid });
      },
    }),
    [
      vault.platform,
      terminal,
      vault.projects,
      busySvc,
      killingPorts,
      handleLaunchService,
      handleStopService,
      handleOpenServiceStage,
      handleRestartService,
      handleAdoptPort,
      handleKillUnmanaged,
      pushDrawer,
      pushToast,
      t,
    ]
  );

  const handleAutoCloseStage = useCallback(() => setStage(null), []);
  const handleAutoCloseDrawer = useCallback(() => {
    setDrawerStack((prev) => prev.filter((d) => !(typeof d === "object" && d.type === "service")));
  }, []);

  if (loadError) {
    return (
      <div style={{ padding: 48, textAlign: "center" }}>
        <h2 style={{ marginBottom: 8 }}>{t("app.connectErrorTitle")}</h2>
        <p style={{ color: "var(--muted)", marginBottom: 16 }}>{loadError}</p>
        <button className="btn primary" onClick={() => void store.refreshAll()}>
          {t("app.retryConnect")}
        </button>
      </div>
    );
  }

  if (!loaded) {
    return (
      <div style={{ height: "100vh", display: "grid", placeItems: "center", color: "var(--muted)" }}>
        {t("app.connecting")}
      </div>
    );
  }

  return (
    <>
      <div
        className={`app-shell ${railCollapsed ? "rail-collapsed" : ""} ${mobileRailOpen ? "mobile-rail-open" : ""} ${resizing ? "is-resizing" : ""}`}
        data-archive-feedback={toasts.some((toast) => toast.archiveId) || undefined}
        style={{ "--rail-w": `${rail.railWidth}px` } as React.CSSProperties}
      >
        <div className="mobile-rail-backdrop" onClick={() => setMobileRailOpen(false)} />

        <SidebarSlot
          {...rail}
          timeGrouped={timeGrouped}
          onToggleTimeGrouped={() => setTimeGrouped((value) => !value)}
          hoveredFolderKey={hoveredFolderKey}
          onHoverFolder={handleHoverFolder}
          onOpenImportHub={handleManageRoots}
          onInspectProject={(pid) => {
            setMobileRailOpen(false);
            openDrawer({ type: "project", projectId: pid });
          }}
          platform={vault.platform}
          onRadar={() => {
            setMobileRailOpen(false);
            openDrawer("radar");
          }}
          projectId={projectId}
          folder={folder}
          projects={vault.projects}
          artifacts={visibleArtifacts}
          seriesColors={vault.seriesColors}
          customColors={vault.customColors}
          prefs={vault.prefs}
          onSelectAll={() => {
            setProjectId(null);
            setFolder(null);
            setMobileRailOpen(false);
          }}
          onSelectProject={(pid) => {
            setProjectId(pid);
            setFolder(null);
            setMobileRailOpen(false);
          }}
          onSelectFolder={(pid, f) => {
            setProjectId(pid);
            setFolder(f);
            setMobileRailOpen(false);
          }}
          onOpenCmd={() => setCmdOpen(true)}
          onCollapse={() => {
            if (window.innerWidth <= 820) setMobileRailOpen(false);
            else setRailCollapsed(true);
          }}
          onToggleTheme={toggleTheme}
          onUpdatePrefs={(p) => void handleUpdatePrefs(p)}
        />

        <section className="workspace">
          <header className="topbar">
            <button
              type="button"
              className="icon-btn topbar-expand-rail"
              onClick={() => {
                if (window.innerWidth <= 820) setMobileRailOpen((o) => !o);
                else setRailCollapsed(false);
              }}
              title={t("nav.expandSidebarTitle", { shortcut: formatShortcut(vault.platform, { meta: true, key: "B" }) })}
              aria-label={t("nav.expandSidebar")}
            >
              <svg width="15" height="15" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.45" strokeLinecap="round">
                <rect x="2" y="2.5" width="12" height="11" rx="2" />
                <path d="M6 2.5v11" />
              </svg>
            </button>

            <div className="breadcrumb">
              {currentProject ? (
                <>
                  <button
                    type="button"
                    className="crumb-btn"
                    onClick={() => {
                      setProjectId(null);
                      setFolder(null);
                    }}
                  >
                    {t("common.all")}
                  </button>
                  <span className="crumb-sep">/</span>
                  {folder ? (
                    <>
                      <button type="button" className="crumb-btn" onClick={() => setFolder(null)}>
                        {currentProject.name}
                      </button>
                      <span className="crumb-sep">/</span>
                      <span className="crumb-current mono">{folder}</span>
                    </>
                  ) : (
                    <span className="crumb-current">{currentProject.name}</span>
                  )}
                </>
              ) : (
                <span className="crumb-current">{t("nav.allExplorations")}</span>
              )}
            </div>

            <div className="topbar-actions">
              {currentProject && (
                <button className="btn" onClick={() => openDrawer({ type: "project", projectId: currentProject.id })}>
                  {t("project.title")}
                </button>
              )}
            </div>
          </header>

          <main className="view-scroll">
            <div className="view-inner view-enter" key={`${projectId || "all"}-${folder || ""}`}>
              <VaultView
                artifacts={scopedArtifacts}
                projects={vault.projects}
                theme={vault.prefs.theme}
                mode={viewMode}
                onChangeMode={setViewMode}
                inFolder={Boolean(folder)}
                timeGrouped={timeGrouped}
                hoveredFolderKey={hoveredFolderKey}
                onHoverFolder={handleHoverFolder}
                seriesColors={vault.seriesColors}
                customColors={vault.customColors}
                routeOnline={onlineRoutes.isRouteOnline}
                onSetSeriesColor={handleSetSeriesColor}
                onAddCustomColor={handleAddCustomColor}
                onDeleteCustomColor={handleDeleteCustomColor}
                onOpenStage={handleOpenStageArtifact}
                onInspect={handleInspectArtifact}
                onToggleStar={handleToggleStar}
                onArchiveArtifact={handleArchiveArtifact}
                onRestoreArtifact={handleRestoreArtifact}
                onRescan={handleRescan}
                onManageRoots={handleManageRoots}
                onImport={requestImport}
              />
            </div>
          </main>
        </section>
      </div>

      <ProjectDetailSheetSlot
        open={!!inspectedProject}
        covered={projectCovered}
        stackDepth={projectIdx > 0 ? projectIdx : 0}
        backLabel={projectBackLabel}
        onBack={projectIdx > 0 ? popDrawer : undefined}
        project={inspectedProject}
        actions={serviceActions}
        onClose={closeAllDrawers}
        onAdd={() => inspectedProject && setServiceForm({ projectId: inspectedProject.id })}
        onError={(title) => pushToast({ title })}
      />

      <PortRadarSheetSlot
        open={radarOpen}
        covered={radarCovered}
        actions={serviceActions}
        scanning={scanningPorts}
        onRefresh={() => void refreshPorts()}
        onClose={closeAllDrawers}
        onClear={handleClearPorts}
        onNotify={(title) => pushToast({ title }, 1500)}
      />

      <ImmersiveStageSlot
        stage={stage}
        stageArtifact={stageArtifact}
        stageSiblings={stageSiblings}
        sheetAboveStage={Boolean(sheet?.aboveStage)}
        routeOnline={onlineRoutes.isRouteOnline}
        busySvc={busySvc}
        onAutoCloseService={handleAutoCloseStage}
        onLaunchService={(svc) => void handleLaunchService(svc)}
        onOpenNewServiceForRoute={(art) => setServiceForm({ projectId: art.projectId, port: art.routePort })}
        onClose={() => {
          setStage(null);
          if (sheet?.aboveStage) closeAllDrawers();
        }}
        onSelectVersion={(id) => {
          setStage({ type: "artifact", id });
          if (sheet?.aboveStage) openDrawer({ type: "artifact", id, aboveStage: true });
        }}
        onToggleSheet={() => {
          if (!stage) return;
          if (sheet?.aboveStage) closeAllDrawers();
          else openDrawer({ ...stage, aboveStage: true });
        }}
        onOpenExternal={(url) => void api.openExternalUrl(url).catch(() => window.open(url, "_blank"))}
        onCopyUrl={(url) => {
          void navigator.clipboard?.writeText(url).catch(() => {});
          pushToast({ title: t("toast.copiedLocalUrl"), sub: url }, 1800);
        }}
      />

      <DetailSheetSlot
        sheet={sheet}
        stackDepth={sheetIdx > 0 ? sheetIdx : 0}
        backLabel={sheetBackLabel}
        onBack={sheetIdx > 0 ? popDrawer : undefined}
        sheetArtifact={sheetArtifact}
        hasOfflineCopy={Boolean(
          sheetArtifact?.kind === "route" &&
          vault.artifacts.some(
            (s) =>
              s.kind === "snapshot" &&
              s.projectId === sheetArtifact.projectId &&
              ((s.frozenFromRoute && sheetArtifact.routeUrl && s.frozenFromRoute === sheetArtifact.routeUrl) ||
                (s.seriesKey === sheetArtifact.seriesKey && s.version === sheetArtifact.version))
          )
        )}
        projects={vault.projects}
        terminal={terminal}
        busySvc={busySvc}
        routeOnline={onlineRoutes.isRouteOnline}
        freezing={freezing}
        onAutoCloseService={handleAutoCloseDrawer}
        onEditService={(edit) => setServiceForm({ projectId: edit.projectId, edit })}
        onClose={closeAllDrawers}
        onPatchArtifact={(id, body) => void handlePatchArtifact(id, body)}
        onSyncArtifact={(id) => void handleSyncArtifact(id)}
        onFreezeArtifact={(id) => void handleFreezeArtifact(id)}
        onHideArtifact={(art) => void handleHideArtifact(art)}
        onIgnoreArtifactDir={(art) => void handleIgnoreArtifactDir(art)}
        onDeleteArtifact={(id) => void handleDeleteArtifact(id)}
        onOpenArtifactStage={handleOpenStageArtifact}
        onRevealPath={(targetPath) =>
          void api
            .revealInFinder(targetPath)
            .catch((err) => pushToast({ title: t("toast.openPathFailed"), sub: (err as Error).message }))
        }
        onPatchServiceNotes={(id, notes) => void handlePatchServiceNotes(id, notes)}
        onDeleteService={(id) => void handleDeleteService(id)}
        onLaunchService={(s) => void handleLaunchService(s)}
        onRestartService={(s) => void handleRestartService(s)}
        onStopService={(s) => void handleStopService(s)}
        onOpenServiceStage={handleOpenServiceStage}
      />

      <ImportHubModal
        open={importHub.open}
        initialTab={importHub.tab}
        watchRoots={vault.watchRoots}
        ignoreRules={vault.ignoreRules}
        projects={vault.projects}
        defaultProjectId={projectId}
        defaultFolder={folder}
        vaultDir={vault.prefs.vaultDir}
        platform={vault.platform}
        onClose={closeImportHub}
        onRootsChanged={store.refreshAll}
        onCreateProject={() => {
          closeImportHub();
          setAfterProject("import");
          setNewProjectOpen(true);
        }}
        onImported={(art) => {
          store.upsertArtifact(art);
          setProjectId(art.projectId);
          setFolder(art.folder);
          pushToast({
            title: t("toast.importedTitle", { title: art.title }),
            sub: t("toast.importedSub", { dir: art.vaultRelDir }),
            actionLabel: t("common.open"),
            onAction: () => setStage({ type: "artifact", id: art.id }),
          });
        }}
        onImportError={(msg) => pushToast({ title: t("toast.importFailed"), sub: msg })}
        onWatchError={(msg) => pushToast({ title: t("toast.watchRootsFailed"), sub: msg })}
      />

      <NewProjectModal
        open={newProjectOpen}
        onClose={() => {
          setNewProjectOpen(false);
          setAfterProject(null);
        }}
        onCreate={async (name, repo, desc) => {
          const res = await api.createProject({ name, repo, description: desc });
          store.upsertProject(res.project);
          setProjectId(res.project.id);
          if (afterProject === "import") requestImport();
          if (afterProject === "service") setServiceForm({ projectId: res.project.id });
          setFolder(null);
        }}
      />

      <NewServiceModal
        open={!!serviceForm}
        projects={vault.projects}
        defaultProjectId={serviceForm?.projectId ?? null}
        initialPort={serviceForm?.port}
        edit={serviceForm?.edit}
        onClose={() => setServiceForm(null)}
        onCreate={async (body) => {
          const res = serviceForm?.edit
            ? await api.patchService(serviceForm.edit.id, body)
            : await api.createService(body);
          if (res.service) store.upsertServiceLocal(res.service);
          pushToast({ title: t("toast.serviceSaved", { name: body.name, port: body.port }) }, 2400);
        }}
      />

      <CommandPaletteSlot
        open={cmdOpen}
        artifacts={visibleArtifacts}
        theme={vault.prefs.theme}
        onClose={() => setCmdOpen(false)}
        onOpenArtifact={handleOpenStageArtifact}
        onInspectService={(id) => {
          openDrawer({ type: "service", id, aboveStage: false });
        }}
        onImport={requestImport}
        onOpenRadar={() => openDrawer("radar")}
        onOpenWatchRoots={handleManageRoots}
        onNewService={() => {
          if (vault.projects.length) setServiceForm({ projectId });
          else {
            setAfterProject("service");
            setNewProjectOpen(true);
          }
        }}
        onToggleTheme={toggleTheme}
      />

      {toasts.length > 0 && (
        <Suspense fallback={null}>
          <ToastStack toasts={toasts} onDismiss={dismissToast} />
        </Suspense>
      )}
    </>
  );
}

export function App() {
  const { locale } = useI18n();
  return (
    <ErrorBoundary locale={locale}>
      <MyonStoreProvider>
        <AppContent />
      </MyonStoreProvider>
    </ErrorBoundary>
  );
}
