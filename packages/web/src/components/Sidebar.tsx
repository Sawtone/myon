import { useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import type { Artifact, CustomColorSlot, LocalePref, MyonPrefs, Project, ServiceWithLive, TrackColor } from "@myon/shared";
import { useI18n } from "../i18n";
import { formatShortcut, getTerminalOptions, resolvePlatformTerminal } from "../utils/platform";
import { resolveColorCss } from "./colorPalette";
import { ProjectMark } from "./ProjectIcon";
import { Tooltip } from "./Tooltip";

interface Props {
  platform: string;
  looseCount: number;
  onRadar: () => void;
  onInspectProject: (projectId: string) => void;
  onOpenImportHub: () => void;
  timeGrouped: boolean;
  onToggleTimeGrouped: () => void;
  hoveredFolderKey: string | null;
  onHoverFolder: (key: string | null, source?: HTMLElement) => void;
  railWidth: number;
  onResizeStart: React.PointerEventHandler<HTMLDivElement>;
  onResizeWidth: (width: number) => void;
  onResetWidth: () => void;
  projectId: string | null;
  folder: string | null;
  projects: Project[];
  artifacts: Artifact[];
  seriesColors: Record<string, TrackColor>;
  customColors: CustomColorSlot[];
  artifactCount: number;
  services: ServiceWithLive[];
  prefs: MyonPrefs;
  onSelectAll: () => void;
  onSelectProject: (projectId: string) => void;
  onSelectFolder: (projectId: string, folder: string) => void;
  onNewFolder?: (projectId: string) => void;
  onNewProject?: () => void;
  onOpenCmd: () => void;
  onCollapse: () => void;
  onToggleTheme: () => void;
  onUpdatePrefs: (partial: Partial<MyonPrefs>) => void;
}

interface FolderMeta {
  count: number;
  latestAt: string;
  latestTitle: string;
  hasFinal: boolean;
  hasRoute: boolean;
  trackColor?: TrackColor;
}

interface HoverCardState {
  project: Project;
  folder: string;
  meta: FolderMeta;
  top: number;
  left: number;
}

export function Sidebar({
  platform,
  looseCount,
  onRadar,
  onInspectProject,
  onOpenImportHub,
  timeGrouped,
  onToggleTimeGrouped,
  hoveredFolderKey,
  onHoverFolder,
  railWidth,
  onResizeStart,
  onResizeWidth,
  onResetWidth,
  projectId,
  folder,
  projects,
  artifacts,
  seriesColors,
  customColors,
  artifactCount,
  services,
  prefs,
  onSelectAll,
  onSelectProject,
  onSelectFolder,
  onOpenCmd,
  onCollapse,
  onToggleTheme,
  onUpdatePrefs,
}: Props) {
  const { t, formatCompactTime, formatClockLabel } = useI18n();
  const [railRowMode, setRailRowMode] = useState<"single" | "double">(() => {
    try {
      return localStorage.getItem("myon:railRowMode") === "single" ? "single" : "double";
    } catch {
      return "double";
    }
  });
  useEffect(() => {
    try {
      localStorage.setItem("myon:railRowMode", railRowMode);
    } catch { /* Keep the in-memory preference. */ }
  }, [railRowMode]);

  const [expandedProjects, setExpandedProjects] = useState(() => new Set(projects.map((p) => p.id)));
  const knownProjects = useRef(expandedProjects);
  useEffect(() => {
    const previous = knownProjects.current;
    const ids = new Set(projects.map((p) => p.id));
    if (ids.size === previous.size && projects.every((p) => previous.has(p.id))) return;
    knownProjects.current = ids;
    setExpandedProjects((current) => new Set([...ids].filter((id) => current.has(id) || !previous.has(id))));
  }, [projects]);

  function setProjectOpen(id: string, open: boolean) {
    setExpandedProjects((current) => {
      const next = new Set(current);
      if (open) next.add(id);
      else next.delete(id);
      return next;
    });
  }

  const sidebarProjects = useMemo(
    () => projects.filter((p) => !p.serviceOnly || p.folders.length > 0),
    [projects]
  );
  const anyProjectOpen = sidebarProjects.some((p) => expandedProjects.has(p.id));
  const toggleAllProjects = () => {
    setExpandedProjects(anyProjectOpen ? new Set() : new Set(sidebarProjects.map((p) => p.id)));
  };

  const railRef = useRef<HTMLElement>(null);
  const [prefsOpen, setPrefsOpen] = useState(false);
  const [vaultCopied, setVaultCopied] = useState(false);
  const copyTimerRef = useRef<number | null>(null);
  const [hoverCard, setHoverCard] = useState<HoverCardState | null>(null);
  const hoverTimerRef = useRef<number | null>(null);
  const searchShortcut = formatShortcut(platform, { meta: true, key: "K" });
  const liveCount = new Set(services.filter((s) => s.status === "online").map((s) => s.port)).size;
  const conflicts = new Set(services.filter((s) => s.status === "conflict").map((s) => s.port)).size;
  const radarStatus = conflicts
    ? t(conflicts === 1 ? "nav.radarConflictSuffixOne" : "nav.radarConflictSuffix", { count: conflicts })
    : looseCount
    ? t("nav.radarLooseSuffix", { count: looseCount })
    : "";

  const folderMetaMap = useMemo(() => {
    const map = new Map<string, FolderMeta>();
    for (const a of artifacts) {
      const key = `${a.projectId}::${a.folder}`;
      const cur = map.get(key);
      const color = seriesColors[a.seriesKey];
      if (!cur) {
        map.set(key, {
          count: 1,
          latestAt: a.updatedAt,
          latestTitle: a.title,
          hasFinal: a.stage === "final",
          hasRoute: a.kind === "route" || a.kind === "snapshot",
          trackColor: color,
        });
      } else {
        cur.count += 1;
        if (a.updatedAt > cur.latestAt) {
          cur.latestAt = a.updatedAt;
          cur.latestTitle = a.title;
        }
        if (a.stage === "final") cur.hasFinal = true;
        if (a.kind === "route" || a.kind === "snapshot") cur.hasRoute = true;
        if (!cur.trackColor && color) cur.trackColor = color;
      }
    }
    return map;
  }, [artifacts, seriesColors]);

  useEffect(() => {
    return () => {
      if (hoverTimerRef.current !== null) window.clearTimeout(hoverTimerRef.current);
      if (copyTimerRef.current !== null) window.clearTimeout(copyTimerRef.current);
    };
  }, []);

  useEffect(() => {
    if (!prefsOpen) return;
    const onDocClick = (e: MouseEvent) => {
      const el = e.target as HTMLElement;
      if (!el.closest("#prefsPopover") && !el.closest("#btnPrefsToggle")) {
        setPrefsOpen(false);
      }
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        setPrefsOpen(false);
        document.getElementById("btnPrefsToggle")?.focus();
      }
    };
    document.addEventListener("click", onDocClick);
    document.addEventListener("keydown", onKeyDown);
    return () => {
      document.removeEventListener("click", onDocClick);
      document.removeEventListener("keydown", onKeyDown);
    };
  }, [prefsOpen]);

  async function copyVaultPath(event: React.MouseEvent<HTMLButtonElement>) {
    const button = event.currentTarget;
    try {
      await navigator.clipboard.writeText(prefs.vaultDir);
    } catch {
      return;
    }
    if (!button.isConnected) return;
    if (copyTimerRef.current !== null) window.clearTimeout(copyTimerRef.current);
    setVaultCopied(true);
    copyTimerRef.current = window.setTimeout(() => setVaultCopied(false), 1800);
  }

  function hideFolderHover() {
    if (hoverTimerRef.current !== null) window.clearTimeout(hoverTimerRef.current);
    hoverTimerRef.current = null;
    setHoverCard(null);
  }

  function leaveFolder() {
    if (hoverTimerRef.current !== null) window.clearTimeout(hoverTimerRef.current);
    // Keep the portal mounted while crossing the gap between adjacent rows.
    if (hoverCard) hoverTimerRef.current = window.setTimeout(hideFolderHover, 60);
  }

  function showFolderHover(el: HTMLElement, project: Project, folder: string, meta?: FolderMeta) {
    if (!meta) return hideFolderHover();
    if (hoverTimerRef.current !== null) window.clearTimeout(hoverTimerRef.current);
    hoverTimerRef.current = window.setTimeout(() => {
      const rect = el.getBoundingClientRect();
      const top = Math.max(12, Math.min(rect.top - 8, window.innerHeight - 144));
      const railRight = railRef.current?.getBoundingClientRect().right ?? rect.right;
      const left = railRight + 8;
      setHoverCard({ project, folder, meta, top, left });
    }, hoverCard ? 40 : 180);
  }

  return (
    <aside ref={railRef} className="rail" aria-label={t("nav.primaryNav")}>
      <div className="rail-head">
        <button type="button" className="brand" onClick={onSelectAll}>
          <span className="brand-mark" aria-hidden="true">
            <svg width="21" height="18" viewBox="12 18 104 88">
              <path d="M23 90 C23 44 35 28 48 28 C61 28 63 72 72 72" fill="none" stroke="currentColor" strokeWidth="14.5" strokeLinecap="round" />
              <path d="M62 86 C68 57 76 42 86.5 42 C96 42 101 56 102 70" fill="none" stroke="currentColor" strokeOpacity="0.42" strokeWidth="14.5" strokeLinecap="round" />
              <circle cx="101.5" cy="90" r="8.4" fill="currentColor" fillOpacity="0.82" />
            </svg>
          </span>
          <span className="brand-name">Myon</span>
        </button>
        <div className="rail-head-tools">
          <Tooltip label={t("cmd.ariaLabel")} shortcut={searchShortcut} side="bottom">
            <button
              type="button"
              className="icon-btn"
              onClick={onOpenCmd}
              aria-label={t("cmd.ariaLabel")}
            >
              <svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.55" strokeLinecap="round">
                <circle cx="7.2" cy="7.2" r="4.6" />
                <path d="M10.8 10.8l3.1 3.1" />
              </svg>
            </button>
          </Tooltip>
          <Tooltip label={t("nav.toggleTheme")} shortcut={formatShortcut(platform, { meta: true, shift: true, key: "L" })} side="bottom">
            <button
              type="button"
              className="icon-btn"
              onClick={onToggleTheme}
              aria-label={t("nav.toggleTheme")}
            >
              {prefs.theme === "dark" ? (
                <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                  <circle cx="12" cy="12" r="4" />
                  <path d="M12 2v2" />
                  <path d="M12 20v2" />
                  <path d="m4.93 4.93 1.41 1.41" />
                  <path d="m17.66 17.66 1.41 1.41" />
                  <path d="M2 12h2" />
                  <path d="M20 12h2" />
                  <path d="m6.34 17.66-1.41 1.41" />
                  <path d="m19.07 4.93-1.41 1.41" />
                </svg>
              ) : (
                <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                  <path d="M20.985 12.486a9 9 0 1 1-9.473-9.472c.405-.022.617.46.402.803a6 6 0 0 0 8.268 8.268c.344-.215.825-.004.803.401" />
                </svg>
              )}
            </button>
          </Tooltip>
          <Tooltip label={t("nav.collapseSidebar")} shortcut={formatShortcut(platform, { meta: true, key: "B" })} side="bottom">
            <button
              type="button"
              className="icon-btn"
              onClick={onCollapse}
              aria-label={t("nav.collapseSidebar")}
            >
              <svg width="14.5" height="14.5" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.45" strokeLinecap="round">
                <rect x="2" y="2.5" width="12" height="11" rx="2" />
                <path d="M6 2.5v11" />
              </svg>
            </button>
          </Tooltip>
        </div>
      </div>

      <nav className="rail-nav-primary" aria-label={t("nav.workspaceNav")}>
        <div className={`rail-glide ${!projectId ? "visible" : ""}`} aria-hidden="true" />
        <button type="button" className={`nav-item ${!projectId ? "active" : ""}`} onClick={onSelectAll}>
          <svg className="nav-ico" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.45" strokeLinecap="round" strokeLinejoin="round">
            <rect x="2" y="2.5" width="12" height="11" rx="2" />
            <path d="M2 6h12M6.5 6v7.5" />
          </svg>
          <span className="nav-label">{t("nav.allExplorations")}</span>
          <span className="count-quiet tabular">{artifactCount}</span>
        </button>
      </nav>

      <div className="rail-scroll" onScroll={hideFolderHover}>
        <div>
          <div className="rail-sec-head">
            <span>{t("nav.projects")}</span>
            {sidebarProjects.length > 0 && (
              <div className="rail-sec-tools">
                <Tooltip label={t(railRowMode === "double" ? "nav.rowModeToSingle" : "nav.rowModeToDouble")} side="right">
                  <button
                    type="button"
                    className={`rail-sec-action${railRowMode === "double" ? " is-active" : ""}`}
                    onClick={() => setRailRowMode((mode) => (mode === "double" ? "single" : "double"))}
                    aria-label={t("nav.rowModeAria")}
                    aria-pressed={railRowMode === "double"}
                  >
                    <svg width="12.5" height="12.5" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round">
                      {railRowMode === "double" ? (
                        <>
                          <path d="M2.5 3.5h11M2.5 9.5h11" />
                          <path d="M2.5 6.5h7M2.5 12.5h7" strokeOpacity="0.55" />
                        </>
                      ) : (
                        <path d="M2.5 4h11M2.5 8h11M2.5 12h11" />
                      )}
                    </svg>
                  </button>
                </Tooltip>
                <Tooltip label={t(anyProjectOpen ? "nav.collapseAllProjects" : "nav.expandAllProjects")} side="right">
                  <button
                    type="button"
                    className="rail-sec-action"
                    aria-label={t(anyProjectOpen ? "nav.collapseAllProjects" : "nav.expandAllProjects")}
                    onClick={toggleAllProjects}
                  >
                    <svg width="12.5" height="12.5" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.55" strokeLinecap="round" strokeLinejoin="round">
                      {anyProjectOpen ? (
                        <>
                          <path d="m4.5 3.5 3.5 3 3.5-3" />
                          <path d="m4.5 12.5 3.5-3 3.5 3" />
                        </>
                      ) : (
                        <>
                          <path d="m4.5 6 3.5-3 3.5 3" />
                          <path d="m4.5 10 3.5 3 3.5-3" />
                        </>
                      )}
                    </svg>
                  </button>
                </Tooltip>
              </div>
            )}
          </div>
          {sidebarProjects.map((p) => {
            const isCurrent = projectId === p.id;
            const isOpen = expandedProjects.has(p.id);
            const toggleLabel = t(isOpen ? "nav.collapseProject" : "nav.expandProject");

            return (
              <div className="tree-project" key={p.id}>
                <div className={`tree-row ${isCurrent && !folder ? "active" : ""}`}>
                  <Tooltip label={toggleLabel} side="right">
                    <button
                      type="button"
                      className="tree-chevron"
                      aria-expanded={isOpen}
                      aria-label={toggleLabel}
                      onClick={() => setProjectOpen(p.id, !isOpen)}
                    >
                      <svg width="12" height="12" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round">
                        <path d="m6 4 4 4-4 4" />
                      </svg>
                    </button>
                  </Tooltip>
                  <button
                    type="button"
                    className="tree-project-name"
                    onClick={() => {
                      setProjectOpen(p.id, true);
                      onSelectProject(p.id);
                    }}
                  >
                    <ProjectMark project={p} />
                    <span className="tree-name">{p.name}</span>
                  </button>
                  <div className="tree-row-trailing">
                    <Tooltip label={t("nav.openProjectDetail", { name: p.name })} side="right">
                      <button
                        type="button"
                        className="tree-proj-detail-btn"
                        aria-label={t("nav.openProjectDetailAria", { name: p.name })}
                        onClick={() => onInspectProject(p.id)}
                      >
                        <svg width="13.5" height="13.5" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.45" strokeLinecap="round" strokeLinejoin="round">
                          <path d="M3 4.5h10M3 8h6M3 11.5h4" />
                          <path d="M11.5 9.2l2.5 1.8-2.5 1.8V9.2z" fill="currentColor" stroke="none" />
                        </svg>
                      </button>
                    </Tooltip>
                  </div>
                </div>

                <div className={`accordion ${isOpen ? "open" : ""}`} inert={!isOpen}>
                  <div className="accordion-inner">
                    <div className="tree-folders">
                      {p.folders.map((f) => {
                        const key = `${p.id}::${f}`;
                        const meta = folderMetaMap.get(key);
                        const double = railRowMode === "double";
                        const colorCss = resolveColorCss(meta?.trackColor, customColors);
                        return (
                          <button
                            key={f}
                            className={`tree-folder-row${isCurrent && folder === f ? " active" : ""}${double ? " is-double" : ""}${hoveredFolderKey === key ? " is-linked" : ""}`}
                            onClick={(e) => {
                              hideFolderHover();
                              onHoverFolder(null, e.currentTarget);
                              onSelectFolder(p.id, f);
                            }}
                            onMouseEnter={(e) => {
                              onHoverFolder(key, e.currentTarget);
                              showFolderHover(e.currentTarget, p, f, meta);
                            }}
                            onMouseLeave={(e) => {
                              onHoverFolder(null, e.currentTarget);
                              leaveFolder();
                            }}
                            onFocus={(e) => showFolderHover(e.currentTarget, p, f, meta)}
                            onBlur={leaveFolder}
                          >
                            {colorCss ? (
                              <span
                                className="folder-track-dot"
                                style={{ background: colorCss }}
                                aria-hidden="true"
                              />
                            ) : (
                              <svg width="12" height="12" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.4">
                                <path d="M2 4.5a1.5 1.5 0 0 1 1.5-1.5h3l1.4 1.6h4.6A1.5 1.5 0 0 1 14 6.1v5.4a1.5 1.5 0 0 1-1.5 1.5h-9A1.5 1.5 0 0 1 2 11.5z" />
                              </svg>
                            )}
                            {double ? (
                              <span className="tree-name">
                                <span className="folder-title">{meta?.latestTitle || f}</span>
                                <span className="folder-subslug mono">{f}</span>
                              </span>
                            ) : (
                              <span className="tree-name mono">{f}</span>
                            )}
                            {meta ? (
                              <span className="folder-right-meta tabular">
                                <span className="folder-age">{formatCompactTime(meta.latestAt)}</span>
                                <span className="folder-ver-count">{t("vault.verShort", { count: meta.count })}</span>
                              </span>
                            ) : null}
                          </button>
                        );
                      })}
                    </div>
                  </div>
                </div>
              </div>
            );
          })}
        </div>
      </div>

      {hoverCard && createPortal(
        <div
          className="folder-hover-card"
          role="tooltip"
          style={{ top: hoverCard.top, left: hoverCard.left }}
        >
          <div className="fhc-title">{hoverCard.meta.latestTitle}</div>
          <div className="fhc-row">
            <ProjectMark project={hoverCard.project} />
            <span className="fhc-proj-name">{hoverCard.project.name}</span>
            <span className="mono fhc-folder">/ {hoverCard.folder}</span>
          </div>
          <div className="fhc-row">
            <span className="fhc-ico">
              <svg width="12.5" height="12.5" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round">
                <circle cx="8" cy="8" r="5.5" />
                <path d="M8 5v3.2l2.1 1.3" />
              </svg>
            </span>
            <span>
              {t("time.updatedAt", {
                time: formatClockLabel(hoverCard.meta.latestAt) || t("time.unknown"),
              })}
            </span>
          </div>
          <div className="fhc-row">
            <span className="fhc-ico">
              <svg width="12.5" height="12.5" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round">
                <path d="M8 2.5L2.5 5.5 8 8.5l5.5-3L8 2.5z" />
                <path d="M2.5 8.5L8 11.5l5.5-3" />
                <path d="M2.5 11.3L8 14.3l5.5-3" />
              </svg>
            </span>
            <span>
              {t(hoverCard.meta.count === 1 ? "nav.hoverVersionsOne" : "nav.hoverVersions", { count: hoverCard.meta.count })}
              {hoverCard.meta.hasFinal ? t("nav.hoverHasFinal") : ""}
              {hoverCard.meta.hasRoute ? ` · ${t("vault.kind.route")}` : ""}
            </span>
          </div>
        </div>,
        document.body,
      )}

      <div className="rail-foot">
        <Tooltip label={t("radar.title")} side="top">
          <button
            className={`foot-status port-radar ${conflicts ? "has-conflict" : looseCount ? "has-loose" : liveCount ? "is-live" : "is-idle"}`}
            onClick={onRadar}
            aria-label={t("nav.radarAria", { live: liveCount, conflicts, loose: looseCount })}
          >
            <span className="radar-grp is-primary tabular">
              <span className={`beacon ${conflicts ? "danger" : liveCount ? "live" : ""}`} />
              <span>{t("nav.radarActive", { count: liveCount })}</span>
            </span>
            {radarStatus ? (
              <span className="radar-grp is-secondary tabular">
                <span className={`beacon ${conflicts ? "danger" : "warn"}`} />
                <span>{radarStatus}</span>
              </span>
            ) : null}
          </button>
        </Tooltip>

        <Tooltip label={t("nav.importDirectoryAria")} shortcut={formatShortcut(platform, { meta: true, key: "I" })} side="top">
          <button
            type="button"
            className="icon-btn"
            onClick={onOpenImportHub}
            aria-label={t("nav.importDirectoryAria")}
          >
            <svg width="14.5" height="14.5" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.45" strokeLinecap="round" strokeLinejoin="round">
              <path d="M2 4.5A1.5 1.5 0 0 1 3.5 3h3l1.4 1.6h4.6A1.5 1.5 0 0 1 14 6.1v5.4a1.5 1.5 0 0 1-1.5 1.5h-9A1.5 1.5 0 0 1 2 11.5z" />
              <path d="M8 7v3.6M6.2 8.8h3.6" />
            </svg>
          </button>
        </Tooltip>

        <Tooltip label={t("prefs.toggleTitle")} side="top" disabled={prefsOpen}>
          <button
            type="button"
            id="btnPrefsToggle"
            aria-haspopup="dialog"
            aria-expanded={prefsOpen}
            aria-controls="prefsPopover"
            className="icon-btn"
            onClick={(e) => {
              e.stopPropagation();
              setPrefsOpen((o) => !o);
            }}
            aria-label={t("prefs.title")}
          >
            <svg width="14.5" height="14.5" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.45" strokeLinecap="round">
              <path d="M2.5 5h7M12.5 5h1M2.5 11h1M6.5 11h7" />
              <circle cx="11" cy="5" r="1.5" />
              <circle cx="5" cy="11" r="1.5" />
            </svg>
          </button>
        </Tooltip>

        <div id="prefsPopover" className={`prefs-popover ${prefsOpen ? "open" : ""}`} role="dialog" aria-label={t("prefs.title")} inert={!prefsOpen}>
          <div className="prefs-head">{t("prefs.title")}</div>
          <div className="pref-row-inline">
            <label htmlFor="prefTerminal">{t("prefs.terminal")}</label>
            <select
              id="prefTerminal"
              className="select pref-select"
              value={resolvePlatformTerminal(prefs.terminal, platform)}
              onChange={(e) => onUpdatePrefs({ terminal: e.target.value as MyonPrefs["terminal"] })}
            >
              {getTerminalOptions(platform).map((terminal) => (
                <option key={terminal} value={terminal}>{terminal}</option>
              ))}
            </select>
          </div>
          <div className="pref-row-inline">
            <label htmlFor="prefLaunchMode">{t("prefs.launchMode")}</label>
            <select
              id="prefLaunchMode"
              className="select pref-select"
              value={prefs.launchMode}
              onChange={(e) => onUpdatePrefs({ launchMode: e.target.value as MyonPrefs["launchMode"] })}
            >
              <option value="assist">{t("prefs.launchAssist")}</option>
              <option value="auto">{t("prefs.launchAuto")}</option>
            </select>
          </div>
          <div className="pref-row-inline">
            <label htmlFor="prefLocale">{t("prefs.language")}</label>
            <select
              id="prefLocale"
              className="select pref-select"
              value={prefs.locale ?? "auto"}
              onChange={(e) => onUpdatePrefs({ locale: e.target.value as LocalePref })}
            >
              <option value="auto">{t("prefs.languageAuto")}</option>
              <option value="zh-CN">{t("prefs.languageZhCN")}</option>
              <option value="en">{t("prefs.languageEn")}</option>
            </select>
          </div>
          <div className="pref-row-inline">
            <label htmlFor="prefTimeGrouping">{t("prefs.timeGrouping")}</label>
            <button
              id="prefTimeGrouping"
              type="button"
              role="switch"
              aria-checked={timeGrouped}
              className={`pref-switch ${timeGrouped ? "on" : ""}`}
              onClick={onToggleTimeGrouped}
            />
          </div>
          <div className="pref-vault-row">
            <span>{t("prefs.vaultDir")}</span>
            <Tooltip label={t("prefs.copyVaultPath")} side="top" disabled={!prefsOpen}>
              <button
                type="button"
                className={`pref-vault-path mono${vaultCopied ? " copied" : ""}`}
                aria-live="polite"
                onClick={copyVaultPath}
              >
                {vaultCopied ? t("prefs.copiedVaultPath") : prefs.vaultDir}
              </button>
            </Tooltip>
          </div>
        </div>
      </div>
      <Tooltip label={t("nav.resizeRailTitle")} side="right">
        <div
          className="rail-resize-handle"
          role="separator"
          tabIndex={0}
          aria-orientation="vertical"
          aria-valuemin={216}
          aria-valuemax={380}
          aria-valuenow={railWidth}
          aria-label={t("nav.resizeRailTitle")}
          onPointerDown={onResizeStart}
          onDoubleClick={onResetWidth}
          onKeyDown={(e) => {
            if (e.key === "ArrowLeft") onResizeWidth(railWidth - 8);
            else if (e.key === "ArrowRight") onResizeWidth(railWidth + 8);
            else if (e.key === "Enter") onResetWidth();
            else return;
            e.preventDefault();
          }}
        />
      </Tooltip>
    </aside>
  );
}
