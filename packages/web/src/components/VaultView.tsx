import { Fragment, memo, useCallback, useDeferredValue, useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import type { Artifact, CustomColorSlot, Project, ThemeMode, TrackColor } from "@myon/shared";
import { translate, useI18n } from "../i18n";
import { SegmentedControl } from "./SegmentedControl";
import { EXTENDED_COLOR_PRESETS, getAllColorSlots, resolveColorCss } from "./colorPalette";
import { ProjectMark } from "./ProjectIcon";
import { Tooltip } from "./Tooltip";

interface Props {
  artifacts: Artifact[];
  projects: Project[];
  theme: ThemeMode;
  mode: ViewMode;
  onChangeMode: (mode: ViewMode) => void;
  inFolder: boolean;
  timeGrouped: boolean;
  hoveredFolderKey: string | null;
  onHoverFolder: (key: string | null, source?: HTMLElement) => void;
  seriesColors: Record<string, TrackColor>;
  customColors: CustomColorSlot[];
  routeOnline: (a: Artifact) => boolean;
  onSetSeriesColor: (seriesKey: string, color: TrackColor | null) => void | Promise<void>;
  onAddCustomColor: (hex: string, assignSeriesKey?: string) => void | Promise<void>;
  onDeleteCustomColor: (id: string) => void | Promise<void>;
  onOpenStage: (id: string) => void;
  onInspect: (id: string) => void;
  onToggleStar: (art: Artifact) => void | Promise<void>;
  onArchiveArtifact: (art: Artifact) => void | Promise<void>;
  onRestoreArtifact: (art: Artifact) => void | Promise<void>;
  onRescan: () => void | Promise<void>;
  onManageRoots: () => void;
  onImport: () => void;
}

type FilterKey = "all" | "starred" | "final" | "archived" | `color:${TrackColor}`;

function AssetKind({ artifact, online }: { artifact: Artifact; online: boolean }) {
  const { t } = useI18n();
  const isLiveRoute = artifact.kind === "route";
  const isFrozenRoute = artifact.kind === "snapshot";
  const isRouteLike = isLiveRoute || isFrozenRoute;
  const label = isRouteLike ? t("vault.kind.route") : t("vault.kind.html");
  const routeClass = isFrozenRoute
    ? " is-route-frozen"
    : isLiveRoute
    ? online
      ? " is-route-online"
      : " is-route-offline"
    : "";
  const beaconClass = isFrozenRoute ? "beacon frozen" : online ? "beacon live" : "beacon";
  const node = (
    <span className={`asset-kind${routeClass}`}>
      {isRouteLike && <span className={beaconClass} />}
      {label}
    </span>
  );
  if (!isRouteLike) return node;
  const tipLabel = isFrozenRoute
    ? t("vault.kind.routeFrozenTip")
    : t(online ? "vault.kind.routeOnlineTip" : "vault.kind.routeOfflineTip", {
        port: artifact.routePort ?? "",
      });
  return (
    <Tooltip label={tipLabel} side="top">
      {node}
    </Tooltip>
  );
}

function isFinalVersion(version: string): boolean {
  return /^final$/i.test(version.trim());
}

function parseVersionNumber(version: string): number | null {
  const m = /^v(\d+)(?:\.\d+)?$/i.exec(version.trim());
  return m ? Number(m[1]) : null;
}

function VersionChips({
  artifact,
  showLatest = false,
  displayVersion,
  versionPosition = "start",
}: {
  artifact: Artifact;
  showLatest?: boolean;
  displayVersion?: string;
  versionPosition?: "start" | "end";
}) {
  const { t } = useI18n();
  const verFinal = isFinalVersion(artifact.version);
  const stageFinal = artifact.stage === "final" || verFinal;
  const verText = verFinal ? displayVersion || "v1" : artifact.version;
  const verChip = <span className="meta-chip ver-chip mono">{verText}</span>;
  const statusChips = (
    <>
      {stageFinal ? <span className="meta-chip final-chip">{t("vault.filter.final")}</span> : null}
      {showLatest ? <span className="meta-chip latest-chip">{t("vault.latest")}</span> : null}
    </>
  );

  return (
    <span className="chip-group">
      {versionPosition === "end" ? (
        <>
          {artifact.defaultHash ? <span className="route-port-tag mono">{artifact.defaultHash}</span> : null}
          {statusChips}
          {verChip}
        </>
      ) : (
        <>
          {verChip}
          {statusChips}
          {artifact.defaultHash ? <span className="route-port-tag mono">{artifact.defaultHash}</span> : null}
        </>
      )}
    </span>
  );
}

// Match the server's generated descriptions regardless of the UI locale.
const locationPrefix = translate("zh-CN", "vault.origin.location") + " ";
const routePrefix = translate("zh-CN", "vault.origin.liveRoute");

function extractHighlights(artifact: Artifact): string[] {
  if (artifact.states?.length) {
    return artifact.states.map((s) => s.label).slice(0, 6);
  }
  if (artifact.tags.length) {
    return artifact.tags.slice(0, 6);
  }
  const raw = (artifact.description || "")
    .replace(/^(?:v\d+(?:\.\d+)*|终版定稿|初探|实时链接)\s*[:：·\-—]\s*/i, "")
    .trim();
  if (!raw || raw.startsWith(locationPrefix) || raw.startsWith(routePrefix)) return [];
  const parts = raw
    .split(/[、·+；;，,]/g)
    .map((s) => s.replace(/[（(][^）)]*[）)]/g, "").trim())
    .filter((s) => s.length >= 2 && s.length <= 18);
  const unique = [...new Set(parts)];
  return unique.length >= 2 ? unique.slice(0, 5) : [];
}

function formatCleanPath(artifact: Artifact): { display: string; full: string } {
  if (artifact.kind === "route") {
    const full = artifact.routePath || artifact.fileName;
    const display = full.replace(/^\/__myon\//, "");
    return { display, full };
  }
  return { display: artifact.fileName, full: artifact.sourcePath || artifact.fileName };
}

function ColorDotPicker({
  seriesKey,
  color,
  customColors,
  onSelect,
  onAddCustom,
  onDeleteCustom,
  onOpenChange,
}: {
  seriesKey: string;
  color?: TrackColor;
  customColors: CustomColorSlot[];
  onSelect: (next: TrackColor | null) => void | Promise<void>;
  onAddCustom: (hex: string, assignSeriesKey?: string) => void | Promise<void>;
  onDeleteCustom: (id: string) => void | Promise<void>;
  onOpenChange?: (open: boolean) => void;
}) {
  const { t } = useI18n();
  const [open, setOpen] = useState(false);
  const [adding, setAdding] = useState(false);
  const [draftHex, setDraftHex] = useState("#0d9488");
  const [hexInput, setHexInput] = useState("#0d9488");
  const [pos, setPos] = useState<{ top: number; left: number; above: boolean }>({ top: 0, left: 0, above: false });
  const wrapRef = useRef<HTMLSpanElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);
  const colorInputRef = useRef<HTMLInputElement>(null);
  const openTimerRef = useRef<number | null>(null);
  const closeTimerRef = useRef<number | null>(null);

  const slots = useMemo(() => getAllColorSlots(customColors), [customColors]);
  const activeCss = resolveColorCss(color, customColors);

  const setOpenSynced = (next: boolean) => {
    setOpen(next);
    onOpenChange?.(next);
  };

  const clearTimers = () => {
    if (openTimerRef.current !== null) {
      window.clearTimeout(openTimerRef.current);
      openTimerRef.current = null;
    }
    if (closeTimerRef.current !== null) {
      window.clearTimeout(closeTimerRef.current);
      closeTimerRef.current = null;
    }
  };

  const computePos = (expanded: boolean) => {
    const el = triggerRef.current;
    if (!el) return;
    const rect = el.getBoundingClientRect();
    const estWidth = expanded ? 226 : Math.max(176, slots.length * 25 + 48);
    const estHeight = expanded ? 136 : 40;
    const spaceBelow = window.innerHeight - rect.bottom;
    const above = spaceBelow < estHeight + 16;
    const top = above ? Math.max(10, rect.top - estHeight - 6) : rect.bottom + 6;
    const left = Math.max(12, Math.min(rect.right - estWidth + 12, window.innerWidth - estWidth - 12));
    setPos({ top, left, above });
  };

  const handleEnter = () => {
    clearTimers();
    if (open) return;
    openTimerRef.current = window.setTimeout(() => {
      openTimerRef.current = null;
      computePos(false);
      setOpenSynced(true);
    }, 30);
  };

  const handleLeave = (e?: React.MouseEvent) => {
    const next = e?.relatedTarget as Node | null | undefined;
    if (next && (wrapRef.current?.contains(next) || menuRef.current?.contains(next))) {
      clearTimers();
      return;
    }
    clearTimers();
    if (adding) return;
    closeTimerRef.current = window.setTimeout(() => {
      closeTimerRef.current = null;
      setOpenSynced(false);
    }, 160);
  };

  useEffect(() => {
    return () => {
      clearTimers();
      onOpenChange?.(false);
    };
  }, []);

  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent) => {
      const target = e.target as Node;
      if (triggerRef.current?.contains(target) || menuRef.current?.contains(target)) return;
      clearTimers();
      setAdding(false);
      setOpenSynced(false);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        clearTimers();
        setAdding(false);
        setOpenSynced(false);
      }
    };
    const onScroll = () => {
      if (adding) return;
      clearTimers();
      setOpenSynced(false);
    };
    document.addEventListener("mousedown", onDown);
    document.addEventListener("keydown", onKey);
    window.addEventListener("scroll", onScroll, true);
    return () => {
      document.removeEventListener("mousedown", onDown);
      document.removeEventListener("keydown", onKey);
      window.removeEventListener("scroll", onScroll, true);
    };
  }, [open, adding]);

  const commitCustomHex = (hex = draftHex) => {
    const clean = hex.trim().startsWith("#") ? hex.trim() : `#${hex.trim()}`;
    if (!/^#[0-9a-fA-F]{6}$/.test(clean)) return;
    onAddCustom(clean.toLowerCase(), seriesKey);
    setAdding(false);
    setOpenSynced(false);
  };

  const popover = open
    ? createPortal(
        <div
          ref={menuRef}
          className={`color-popover ${pos.above ? "is-above" : "is-below"} ${adding ? "is-expanded" : ""}`}
          style={{ top: pos.top, left: pos.left }}
          role="menu"
          aria-label={t("vault.color.choose")}
          onMouseEnter={handleEnter}
          onMouseMove={() => {
            if (closeTimerRef.current !== null) clearTimers();
          }}
          onMouseLeave={handleLeave}
          onClick={(e) => e.stopPropagation()}
        >
          <div className="color-popover-row">
            {slots.map((slot) => {
              const selected = color === slot.id;
              const colorName = slot.labelKey ? t(slot.labelKey) : slot.fallbackLabel || slot.cssColor;
              return (
                <span key={slot.id} className={`swatch-slot ${slot.custom ? "is-custom" : ""}`}>
                  <Tooltip label={colorName} side="top">
                    <button
                      type="button"
                      className={`track-dot-swatch ${selected ? "selected" : ""}`}
                      aria-label={selected ? `${colorName} · ${t("vault.color.clear")}` : colorName}
                      onClick={() => {
                        onSelect(selected ? null : slot.id);
                        setAdding(false);
                        setOpenSynced(false);
                      }}
                    >
                      <span style={{ background: slot.cssColor }} />
                    </button>
                  </Tooltip>
                  {slot.custom ? (
                    <Tooltip label={t("vault.color.deleteCustomTitle")} side="top">
                      <button
                        type="button"
                        className="swatch-del-btn"
                        aria-label={t("vault.color.deleteCustom")}
                        onClick={(e) => {
                          e.stopPropagation();
                          onDeleteCustom(slot.id);
                        }}
                      >
                        ×
                      </button>
                    </Tooltip>
                  ) : null}
                </span>
              );
            })}

            <Tooltip label={adding ? t("vault.color.collapseCustom") : t("vault.color.addCustom")} side="top">
              <button
                type="button"
                className={`track-dot-add ${adding ? "active" : ""}`}
                aria-label={t("vault.color.addCustom")}
                aria-expanded={adding}
                onClick={() => {
                  const next = !adding;
                  setAdding(next);
                  computePos(next);
                }}
              >
                <svg width="10" height="10" viewBox="0 0 12 12" fill="none" stroke="currentColor" strokeWidth="1.65" strokeLinecap="round">
                  <path d="M6 2v8M2 6h8" />
                </svg>
              </button>
            </Tooltip>
          </div>

          {adding ? (
            <div className="custom-palette-tray">
              <div className="custom-swatch-grid">
                {EXTENDED_COLOR_PRESETS.map((preset) => {
                  const presetName = t(preset.labelKey);
                  return (
                    <Tooltip key={preset.hex} label={presetName} side="top">
                      <button
                        type="button"
                        className={`ext-swatch-btn ${draftHex.toLowerCase() === preset.hex ? "selected" : ""}`}
                        aria-label={t("vault.color.addHexAria", { hex: presetName })}
                        onClick={() => commitCustomHex(preset.hex)}
                      >
                        <span style={{ background: preset.hex }} />
                      </button>
                    </Tooltip>
                  );
                })}
              </div>
              <div className="custom-hex-bar">
                <label className="custom-wheel-trigger" title={t("vault.color.openSystemPicker")}>
                  <input
                    ref={colorInputRef}
                    type="color"
                    value={draftHex}
                    onChange={(e) => {
                      setDraftHex(e.target.value);
                      setHexInput(e.target.value);
                    }}
                  />
                  <span style={{ background: draftHex }} />
                </label>
                <input
                  className="custom-hex-input mono"
                  value={hexInput}
                  maxLength={7}
                  spellCheck={false}
                  aria-label={t("vault.color.hexAria")}
                  onChange={(e) => {
                    const v = e.target.value;
                    setHexInput(v);
                    const normalized = v.trim().startsWith("#") ? v.trim() : `#${v.trim()}`;
                    if (/^#[0-9a-fA-F]{6}$/.test(normalized)) setDraftHex(normalized.toLowerCase());
                  }}
                  onKeyDown={(e) => {
                    if (e.key === "Enter") {
                      e.preventDefault();
                      commitCustomHex(hexInput);
                    }
                  }}
                />
                <button
                  type="button"
                  className="custom-color-confirm"
                  title={t("vault.color.confirmAddTitle")}
                  aria-label={t("vault.color.confirmAddAria")}
                  onClick={() => commitCustomHex(hexInput)}
                >
                  <svg width="11" height="11" viewBox="0 0 14 14" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round">
                    <path d="M2.8 7.3L5.6 10.1L11.2 4.1" />
                  </svg>
                </button>
              </div>
            </div>
          ) : null}
        </div>,
        document.body
      )
    : null;

  return (
    <span
      ref={wrapRef}
      className="track-dot-wrap"
      onClick={(e) => e.stopPropagation()}
      onMouseEnter={handleEnter}
      onMouseLeave={handleLeave}
    >
      <button
        ref={triggerRef}
        type="button"
        className={`track-dot-trigger ${activeCss ? "active" : ""} ${open ? "open" : ""}`}
        title={activeCss ? t("vault.color.triggerActiveTitle") : t("vault.color.triggerEmptyTitle")}
        aria-label={activeCss ? t("vault.color.triggerActiveAria") : t("vault.color.triggerEmptyAria")}
        aria-expanded={open}
        onClick={(e) => {
          e.stopPropagation();
          onSelect(activeCss ? null : "blue");
        }}
      >
        <span
          className="track-dot-core"
          style={activeCss ? { background: activeCss, borderColor: activeCss } : undefined}
        />
      </button>
      {popover}
    </span>
  );
}

function RowIconActions({
  onInspect,
  onOpen,
}: {
  onInspect: () => void;
  onOpen: () => void;
}) {
  const { t } = useI18n();
  return (
    <span className="row-icon-actions">
      <Tooltip label={t("vault.viewDetails")} side="top">
        <button
          type="button"
          className="row-ico-btn"
          aria-label={t("vault.viewDetails")}
          onClick={(e) => {
            e.stopPropagation();
            onInspect();
          }}
        >
          <svg width="14" height="14" viewBox="0 0 16 16" fill="currentColor">
            <circle cx="3.5" cy="8" r="1.2" />
            <circle cx="8" cy="8" r="1.2" />
            <circle cx="12.5" cy="8" r="1.2" />
          </svg>
        </button>
      </Tooltip>
      <Tooltip label={t("vault.openPreview")} side="top">
        <button
          type="button"
          className="row-ico-btn primary-hint"
          aria-label={t("vault.openPreview")}
          onClick={(e) => {
            e.stopPropagation();
            onOpen();
          }}
        >
          <svg width="13.5" height="13.5" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.55" strokeLinecap="round" strokeLinejoin="round">
            <path d="M5.5 10.5L11.5 4.5M6.8 4.5h4.7v4.7" />
          </svg>
        </button>
      </Tooltip>
    </span>
  );
}

export type ViewMode = "gallery" | "list" | "timeline";
type CardActions = Pick<Props,
  "onSetSeriesColor" | "onAddCustomColor" | "onDeleteCustomColor" | "onToggleStar" | "onArchiveArtifact" | "onRestoreArtifact"
>;

interface RowProps extends Pick<Props, "onOpenStage" | "onInspect"> {
  artifact: Artifact;
  online: boolean;
  displayVersion?: string;
}

interface FolderLinkProps extends Pick<Props, "onHoverFolder"> {
  linked: boolean;
}

interface CardProps extends RowProps, FolderLinkProps, CardActions, Pick<Props, "theme" | "customColors"> {
  project?: Project;
  trackColor?: TrackColor;
  hoverLocked: boolean;
  setHoverLockedCardId: React.Dispatch<React.SetStateAction<string | null>>;
}

const ArtifactCard = memo(function ArtifactCard({
  artifact: a, project: p, online, displayVersion, theme, trackColor, customColors,
  linked, onHoverFolder, hoverLocked, setHoverLockedCardId, onOpenStage, onInspect, onSetSeriesColor,
  onAddCustomColor, onDeleteCustomColor, onToggleStar, onArchiveArtifact, onRestoreArtifact,
}: CardProps) {
  const { t, formatRelTime } = useI18n();
  const bg = theme === "dark" ? p?.tintDark || "var(--surface-soft)" : p?.tintLight || "var(--surface-soft)";
  const archived = a.stage === "archived";
  const archiveLabel = t(archived ? "vault.restore" : "vault.archive");
  return (
    <article
      className={`artifact-card ${hoverLocked ? "is-hover-locked" : ""}${linked ? " is-linked" : ""}`}
      onMouseEnter={(e) => onHoverFolder(`${a.projectId}::${a.folder}`, e.currentTarget)}
      onMouseLeave={(e) => onHoverFolder(null, e.currentTarget)}
      onClick={() => onOpenStage(a.id)}
    >
      <div
        className="specimen"
        style={
          {
            "--spec-bg": bg,
            "--spec-glow": p?.glow || "transparent",
          } as React.CSSProperties
        }
      >
        <div className="spec-eyebrow">
          <AssetKind artifact={a} online={online} />
          <VersionChips artifact={a} displayVersion={displayVersion} versionPosition="end" />
        </div>
        <div className="spec-body">
          <div className="spec-headline">{a.title}</div>
          {a.description ? <div className="spec-caption">{a.description}</div> : null}
        </div>
        <div className="spec-actions">
          <Tooltip label={archiveLabel} side="top">
            <button
              type="button"
              className="spec-info-btn"
              aria-label={archiveLabel}
              onClick={(e) => {
                e.stopPropagation();
                if (archived) onRestoreArtifact(a);
                else onArchiveArtifact(a);
              }}
            >
              <svg width="13" height="13" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.45" strokeLinecap="round" strokeLinejoin="round">
                {archived ? (
                  <path d="M2.5 2.5v4h4M2.5 6.5a5.5 5.5 0 1 1 .9 5" />
                ) : (
                  <>
                    <rect x="2.2" y="2.8" width="11.6" height="3" rx="1" />
                    <path d="M3.4 5.8v6.2a1.2 1.2 0 0 0 1.2 1.2h6.8a1.2 1.2 0 0 0 1.2-1.2V5.8" />
                    <path d="M6.4 8.8h3.2" />
                  </>
                )}
              </svg>
            </button>
          </Tooltip>
          <Tooltip label={t("common.details")} side="top">
            <button
              type="button"
              className="spec-info-btn"
              aria-label={t("common.details")}
              onClick={(e) => {
                e.stopPropagation();
                onInspect(a.id);
              }}
            >
              <svg width="14" height="14" viewBox="0 0 16 16" fill="currentColor">
                <circle cx="3.5" cy="8" r="1.2" />
                <circle cx="8" cy="8" r="1.2" />
                <circle cx="12.5" cy="8" r="1.2" />
              </svg>
            </button>
          </Tooltip>
        </div>
      </div>
      <div className="card-foot">
        <div className="card-meta-left">
          <ProjectMark project={p} fallbackName={a.projectId} />
          <span className="mono" title={`${p?.name || a.projectId} / ${a.folder}`}>{a.folder}</span>
        </div>
        <div className="card-meta-right">
          <span>{formatRelTime(a.updatedAt)}</span>
          <ColorDotPicker
            seriesKey={a.seriesKey}
            color={trackColor}
            customColors={customColors}
            onSelect={(c) => onSetSeriesColor(a.seriesKey, c)}
            onAddCustom={onAddCustomColor}
            onDeleteCustom={onDeleteCustomColor}
            onOpenChange={(isOpen) =>
              setHoverLockedCardId((cur) => (isOpen ? a.id : cur === a.id ? null : cur))
            }
          />
          <button
            type="button"
            className={`star-btn ${a.starred ? "starred" : ""}`}
            title={t("vault.star")}
            onClick={(e) => {
              e.stopPropagation();
              onToggleStar(a);
            }}
          >
            {a.starred ? "★" : "☆"}
          </button>
        </div>
      </div>
    </article>
  );
});

const ListRow = memo(function ListRow({
  artifact: a, online, displayVersion, onOpenStage, onInspect, linked, onHoverFolder, indented = false, seriesTitle, showLatest = false,
}: RowProps & FolderLinkProps & { indented?: boolean; seriesTitle?: string; showLatest?: boolean }) {
  const { t, formatRelTime } = useI18n();
  const sameAsSeries = Boolean(seriesTitle && a.title === seriesTitle && a.description);
  return (
    <tr
      className={`${indented ? "list-child-row " : ""}${linked ? "is-linked" : ""}`.trim() || undefined}
      onMouseEnter={(e) => onHoverFolder(`${a.projectId}::${a.folder}`, e.currentTarget)}
      onMouseLeave={(e) => onHoverFolder(null, e.currentTarget)}
      onClick={() => onOpenStage(a.id)}
    >
      <td>
        <div className={`list-row-main${indented ? " is-indented" : ""}`}>
          {indented ? (
            <>
              <VersionChips artifact={a} displayVersion={displayVersion} showLatest={showLatest} />
              <span className={sameAsSeries ? "list-child-note" : "list-child-title"}>
                {sameAsSeries ? a.description : a.title}
              </span>
              {a.starred ? <span className="row-star" aria-label={t("vault.star")}>★</span> : null}
            </>
          ) : (
            <div className="list-row-stack">
              <div className="list-row-title">
                <span>{a.title}</span>
                {a.starred ? <span className="row-star" aria-label={t("vault.star")}>★</span> : null}
              </div>
              {a.description ? <div className="hide-narrow list-row-desc">{a.description}</div> : null}
            </div>
          )}
        </div>
      </td>
      <td style={{ whiteSpace: "nowrap" }}>
        {indented ? (
          <AssetKind artifact={a} online={online} />
        ) : (
          <span className="ver-cell">
            <VersionChips artifact={a} displayVersion={displayVersion} showLatest={showLatest} />
            <AssetKind artifact={a} online={online} />
          </span>
        )}
      </td>
      <td className="hide-narrow" style={{ color: "var(--faint)", fontSize: 11.5, whiteSpace: "nowrap" }}>
        {formatRelTime(a.updatedAt)}
      </td>
      <td>
        <div className="service-row-actions">
          <RowIconActions
            onInspect={() => onInspect(a.id)}
            onOpen={() => onOpenStage(a.id)}
          />
        </div>
      </td>
    </tr>
  );
});

interface SeriesRowProps extends FolderLinkProps, RowProps, Pick<Props,
  "customColors" | "onSetSeriesColor" | "onAddCustomColor" | "onDeleteCustomColor"
> {
  groupKey: string;
  project?: Project;
  projectId: string;
  folder: string;
  count: number;
  expanded: boolean;
  onToggle: (key: string) => void;
  seriesKey: string;
  color?: TrackColor;
}

const ListSeriesRow = memo(function ListSeriesRow({
  groupKey, project: p, projectId: pid, folder: folderName, count, expanded, onToggle,
  seriesKey, color, customColors, onSetSeriesColor, onAddCustomColor, onDeleteCustomColor,
  artifact: a, online, displayVersion, onOpenStage, onInspect, linked, onHoverFolder,
}: SeriesRowProps) {
  const { t, formatRelTime } = useI18n();
  const hasHistory = count > 1;
  return (
    <tr
      className={`list-series-row${expanded ? " is-expanded" : ""}${linked ? " is-linked" : ""}`}
      onMouseEnter={(e) => onHoverFolder(groupKey, e.currentTarget)}
      onMouseLeave={(e) => onHoverFolder(null, e.currentTarget)}
      onClick={() => (hasHistory ? onToggle(groupKey) : onOpenStage(a.id))}
    >
      <td>
        <div className="list-row-main">
          {hasHistory ? (
            <span className={`list-expand-btn${expanded ? " expanded" : ""}`} aria-hidden="true">
              <svg width="11" height="11" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
                <path d="m6 4 4 4-4 4" />
              </svg>
            </span>
          ) : (
            <span className="list-expand-spacer" aria-hidden="true" />
          )}
          <ProjectMark project={p} fallbackName={pid} />
          <span className="list-series-title">{a.title}</span>
          {a.starred ? <span className="row-star" aria-label={t("vault.star")}>★</span> : null}
          <span className="mono list-series-folder">{folderName}</span>
        </div>
      </td>
      <td style={{ whiteSpace: "nowrap" }}>
        <span className="ver-cell">
          <VersionChips artifact={a} displayVersion={displayVersion} />
          <AssetKind artifact={a} online={online} />
          {hasHistory ? (
            <span className="list-ver-count tabular">{t("vault.verShort", { count })}</span>
          ) : null}
        </span>
      </td>
      <td className="hide-narrow" style={{ whiteSpace: "nowrap" }}>
        <span className="list-meta-cell">
          <ColorDotPicker
            seriesKey={seriesKey}
            color={color}
            customColors={customColors}
            onSelect={(c) => onSetSeriesColor(seriesKey, c)}
            onAddCustom={onAddCustomColor}
            onDeleteCustom={onDeleteCustomColor}
          />
          <span className="list-time-text">{formatRelTime(a.updatedAt)}</span>
        </span>
      </td>
      <td>
        <div className="service-row-actions">
          <RowIconActions
            onInspect={() => onInspect(a.id)}
            onOpen={() => onOpenStage(a.id)}
          />
        </div>
      </td>
    </tr>
  );
});

interface TimelineRowProps extends RowProps {
  showLatest?: boolean;
  seriesTitle?: string;
  selected?: boolean;
  onSelect?: (id: string) => void;
}

const TimelineRow = memo(function TimelineRow({
  artifact: a, online, displayVersion, onOpenStage, onInspect, showLatest, seriesTitle, selected, onSelect = onOpenStage,
}: TimelineRowProps) {
  const { t, formatRelTime } = useI18n();
  const sameAsSeries = Boolean(seriesTitle && a.title === seriesTitle && a.description);
  return (
    <div
      className={`timeline-row ${a.stage === "final" ? "is-final" : ""}${selected ? " is-selected" : ""}`}
      onClick={() => onSelect(a.id)}
    >
      <div className="timeline-row-main">
        <div className="timeline-row-head">
          <VersionChips artifact={a} displayVersion={displayVersion} showLatest={showLatest} />
          {sameAsSeries ? (
            <span className="timeline-row-inline-note">{a.description}</span>
          ) : (
            <strong className="timeline-row-title">{a.title}</strong>
          )}
          {a.starred ? (
            <span className="row-star" aria-label={t("vault.star")}>★</span>
          ) : null}
          <AssetKind artifact={a} online={online} />
        </div>
        {!sameAsSeries && a.description ? (
          <div className="timeline-row-desc">{a.description}</div>
        ) : null}
      </div>
      <div className="service-row-actions">
        <span className="hide-narrow row-time-text">{formatRelTime(a.updatedAt)}</span>
        <RowIconActions
          onInspect={() => onInspect(a.id)}
          onOpen={() => onOpenStage(a.id)}
        />
      </div>
    </div>
  );
});

function VaultRefreshButton({ onRescan }: Pick<Props, "onRescan">) {
  const { t } = useI18n();
  const [spinning, setSpinning] = useState(false);
  const busy = useRef(false);
  const timer = useRef<number | undefined>(undefined);

  useEffect(() => () => {
    busy.current = false;
    window.clearTimeout(timer.current);
  }, []);

  async function refresh() {
    if (busy.current) return;
    busy.current = true;
    setSpinning(true);
    const start = performance.now();
    try {
      await onRescan();
    } catch {
      // App reports scan failures via the shared toast stack.
    } finally {
      if (busy.current) {
        timer.current = window.setTimeout(() => {
          busy.current = false;
          setSpinning(false);
        }, Math.max(0, 450 - (performance.now() - start)));
      }
    }
  }

  return (
    <Tooltip label={t("vault.rescanTitle")} side="bottom" disabled={spinning}>
      <button
        type="button"
        className={`icon-btn sm vault-refresh-btn${spinning ? " spinning" : ""}`}
        disabled={spinning}
        onClick={refresh}
        aria-label={t("common.refresh")}
      >
        <svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round">
          <path d="M13.2 8a5.2 5.2 0 1 1-1.4-3.55" />
          <path d="M13.2 3v3h-3" />
        </svg>
      </button>
    </Tooltip>
  );
}

export const VaultView = memo(function VaultView({ onRescan, mode, onChangeMode, ...props }: Props) {
  const { t } = useI18n();
  const { artifacts, customColors } = props;
  const searchInputRef = useRef<HTMLInputElement>(null);
  const [query, setQuery] = useState("");
  const deferredQuery = useDeferredValue(query);
  const [filter, setFilter] = useState<FilterKey>("all");
  const allSlots = useMemo(() => getAllColorSlots(customColors), [customColors]);
  const archivedCount = useMemo(() => artifacts.filter((a) => a.stage === "archived").length, [artifacts]);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (!(e.metaKey || e.ctrlKey) || e.altKey || e.shiftKey) return;
      if (e.key.toLowerCase() !== "f") return;
      if (document.querySelector("dialog[open]:not([data-closing])")) return;
      if (document.querySelector(".stage-overlay.open")) return;
      const input = searchInputRef.current;
      if (!input) return;
      e.preventDefault();
      input.focus();
      input.select();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, []);

  useEffect(() => {
    if (filter === "archived" && archivedCount === 0) setFilter("all");
  }, [filter, archivedCount]);

  useEffect(() => {
    if (filter.startsWith("color:")) {
      const colorId = filter.slice(6);
      if (!allSlots.some((s) => s.id === colorId)) setFilter("all");
    }
  }, [filter, allSlots]);

  return (
    <>
      <div className="control-bar">
        <div className="search-wrap">
          <svg width="13.5" height="13.5" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round">
            <circle cx="7.2" cy="7.2" r="4.8" />
            <path d="M11 11l3 3" />
          </svg>
          <input
            ref={searchInputRef}
            className={`search-input${query ? " has-clear" : ""}`}
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Escape") {
                if (query) {
                  e.stopPropagation();
                  setQuery("");
                } else {
                  e.currentTarget.blur();
                }
              }
            }}
            placeholder={t("vault.searchPlaceholder")}
          />
          {query && (
            <button
              type="button"
              className="search-clear"
              aria-label={t("vault.color.clickToClear")}
              onMouseDown={(e) => e.preventDefault()}
              onClick={() => {
                setQuery("");
                searchInputRef.current?.focus();
              }}
            >
              ×
            </button>
          )}
        </div>

        <div className="quiet-pills">
          {(
            [
              ["all", t("vault.filter.all")],
              ["starred", t("vault.filter.starred")],
              ["final", t("vault.filter.final")],
            ] as const
          ).map(([k, label]) => (
            <button
              key={k}
              type="button"
              className={`q-pill ${filter === k ? "active" : ""}`}
              onClick={() => setFilter((cur) => (cur === k ? "all" : k))}
            >
              {label}
            </button>
          ))}

          {(archivedCount > 0 || filter === "archived") && (
            <button
              type="button"
              className={`q-pill q-pill-archived ${filter === "archived" ? "active" : ""}`}
              aria-pressed={filter === "archived"}
              onClick={() => setFilter((cur) => (cur === "archived" ? "all" : "archived"))}
            >
              {t("vault.filter.archived")}
            </button>
          )}

          <span className="color-filter-dots" role="group" aria-label={t("vault.filter.byColor")}>
            {allSlots.map((slot) => {
              const key: FilterKey = `color:${slot.id}`;
              const active = filter === key;
              const colorName = slot.labelKey ? t(slot.labelKey) : slot.fallbackLabel || slot.cssColor;
              return (
                <Tooltip
                  key={slot.id}
                  label={colorName}
                  side="bottom"
                >
                  <button
                    type="button"
                    className={`color-filter-dot ${active ? "active" : ""}`}
                    aria-label={active ? `${colorName} · ${t("vault.filter.clearColor")}` : colorName}
                    aria-pressed={active}
                    onClick={() => setFilter((cur) => (cur === key ? "all" : key))}
                  >
                    <span style={{ background: slot.cssColor }} />
                  </button>
                </Tooltip>
              );
            })}
          </span>
        </div>

        <div className="bar-right">
          <VaultRefreshButton onRescan={onRescan} />
          <SegmentedControl
            ariaLabel={t("vault.viewMode")}
            value={mode}
            onChange={onChangeMode}
            options={[
              { value: "gallery", label: t("vault.mode.gallery") },
              { value: "list", label: t("vault.mode.list") },
              { value: "timeline", label: t("vault.mode.timeline") },
            ]}
          />
        </div>
      </div>

      <VaultResults {...props} mode={mode} filter={filter} deferredQuery={deferredQuery} />
    </>
  );
});

interface ResultsProps extends Omit<Props, "onRescan" | "onChangeMode"> {
  mode: ViewMode;
  filter: FilterKey;
  deferredQuery: string;
}

function newestFirst(a: Artifact, b: Artifact) {
  return a.updatedAt === b.updatedAt ? 0 : a.updatedAt > b.updatedAt ? -1 : 1;
}

function preferHead(a: Artifact, b: Artifact) {
  return Number(Boolean(b.starred)) - Number(Boolean(a.starred)) ||
    Number(b.stage === "final") - Number(a.stage === "final") ||
    newestFirst(a, b);
}

const bucketOrder = ["today", "week", "earlier"] as const;
type TimeBucket = typeof bucketOrder[number];

function bucketByTime<T>(items: T[], today: number | null, updatedAt: (item: T) => string) {
  if (today === null) return null;
  const buckets: Record<TimeBucket, T[]> = { today: [], week: [], earlier: [] };
  const week = today - 6 * 86_400_000;
  for (const item of items) {
    const ts = Date.parse(updatedAt(item));
    buckets[ts >= today ? "today" : ts >= week ? "week" : "earlier"].push(item);
  }
  return buckets;
}

function useLocalMidnight(enabled: boolean) {
  const [today, setToday] = useState(() => new Date().setHours(0, 0, 0, 0));
  useEffect(() => {
    if (!enabled) return;
    const now = new Date();
    setToday(now.setHours(0, 0, 0, 0));
    const next = now.setDate(now.getDate() + 1);
    const timer = window.setTimeout(() => setToday(new Date().setHours(0, 0, 0, 0)), next - Date.now());
    return () => window.clearTimeout(timer);
  }, [enabled, today]);
  return enabled ? today : null;
}

const VaultResults = memo(function VaultResults({
  mode,
  filter,
  deferredQuery,
  artifacts,
  projects,
  theme,
  inFolder,
  timeGrouped,
  hoveredFolderKey,
  onHoverFolder,
  seriesColors,
  customColors,
  routeOnline,
  onSetSeriesColor,
  onAddCustomColor,
  onDeleteCustomColor,
  onOpenStage,
  onInspect,
  onToggleStar,
  onArchiveArtifact,
  onRestoreArtifact,
  onManageRoots,
  onImport,
}: ResultsProps) {
  const { t, formatRelTime, formatClockLabel } = useI18n();
  const [collapsedBuckets, setCollapsedBuckets] = useState<Partial<Record<TimeBucket, boolean>>>({});
  const today = useLocalMidnight(timeGrouped && !inFolder);
  const [collapsedGroups, setCollapsedGroups] = useState<Record<string, boolean>>({});
  const [selectedHeroId, setSelectedHeroId] = useState<string | null>(null);
  const [hoverLockedCardId, setHoverLockedCardId] = useState<string | null>(null);

  const projectMap = useMemo(() => new Map(projects.map((p) => [p.id, p])), [projects]);

  // Give legacy *-final.html drafts a consistent sequential version badge (e.g. v8 after v7).
  const finalVersionFallback = useMemo(() => {
    const maxBySeries = new Map<string, number>();
    for (const a of artifacts) {
      const n = parseVersionNumber(a.version);
      if (n === null) continue;
      const key = a.seriesKey || `${a.projectId}::${a.folder}`;
      const prev = maxBySeries.get(key) ?? 0;
      if (n > prev) maxBySeries.set(key, n);
    }
    const resolved = new Map<string, string>();
    for (const [key, maxN] of maxBySeries) {
      resolved.set(key, `v${maxN + 1}`);
    }
    return resolved;
  }, [artifacts]);

  const resolveDisplayVersion = useCallback(
    (a: Artifact) => {
      if (!isFinalVersion(a.version)) return a.version;
      const key = a.seriesKey || `${a.projectId}::${a.folder}`;
      return finalVersionFallback.get(key) || "v1";
    },
    [finalVersionFallback]
  );

  const filtered = useMemo(() => {
    const q = deferredQuery.trim().toLowerCase();
    return artifacts.filter((a) => {
      if (filter === "archived") {
        if (a.stage !== "archived") return false;
      } else if (!q && a.stage === "archived") return false;
      const seriesColor = seriesColors[a.seriesKey];
      if (filter.startsWith("color:") && seriesColor !== filter.slice(6)) return false;
      if (filter === "starred" && !a.starred) return false;
      if (filter === "final" && a.stage !== "final") return false;
      if (q) {
        const p = projectMap.get(a.projectId);
        const hay = `${a.title} ${a.fileName} ${a.version} ${a.description} ${a.tags.join(" ")} ${p?.name || ""} ${a.folder}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
  }, [artifacts, filter, deferredQuery, projectMap, seriesColors]);

  const stacks = useMemo(() => {
    if (mode !== "gallery" || inFolder) return [];
    const groups = new Map<string, Artifact>();
    for (const a of filtered) {
      const key = a.seriesKey || `${a.projectId}::${a.folder}::${a.id}`;
      const head = groups.get(key);
      if (!head || preferHead(a, head) < 0) groups.set(key, a);
    }
    return [...groups.values()].sort(newestFirst);
  }, [filtered, mode, inFolder]);

  const folderItems = useMemo(() => {
    if (mode !== "gallery" || !inFolder) return [];
    return [...filtered].sort(newestFirst);
  }, [filtered, mode, inFolder]);

  const heroArtifact = useMemo(() => {
    if (!folderItems.length) return null;
    if (selectedHeroId) {
      const found = folderItems.find((a) => a.id === selectedHeroId);
      if (found) return found;
    }
    return (
      folderItems.find((a) => a.kind === "route" && routeOnline(a)) ||
      folderItems.find((a) => a.stage === "final") ||
      folderItems[0]
    );
  }, [folderItems, selectedHeroId, routeOnline]);

  const groupedByFolder = useMemo(() => {
    if (mode === "gallery") return [];
    const map = new Map<string, Artifact[]>();
    for (const a of filtered) {
      const k = `${a.projectId}::${a.folder}`;
      if (!map.has(k)) map.set(k, []);
      map.get(k)!.push(a);
    }
    return [...map.entries()].map(([key, list]) => [key, list.sort(newestFirst)] as const);
  }, [filtered, mode]);

  const stackBuckets = useMemo(
    () => bucketByTime(stacks, today, (a) => a.updatedAt),
    [stacks, today]
  );
  const folderBuckets = useMemo(
    () => bucketByTime(groupedByFolder, today, ([, list]) => list[0]?.updatedAt),
    [groupedByFolder, today]
  );

  function renderBuckets<T>(
    items: T[],
    buckets: Record<TimeBucket, T[]> | null,
    render: (rows: T[]) => React.ReactNode
  ) {
    if (!buckets) return render(items);
    return bucketOrder.map((key) => {
      const rows = buckets[key];
      if (!rows.length) return null;
      const collapsed = !!collapsedBuckets[key];
      return (
        <section className="time-bucket" key={key}>
          <button
            type="button"
            className="time-bucket-head"
            aria-expanded={!collapsed}
            onClick={() => setCollapsedBuckets((prev) => ({ ...prev, [key]: !prev[key] }))}
          >
            <svg width="12" height="12" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round">
              <path d="m6 4 4 4-4 4" />
            </svg>
            {t(`vault.timeBucket.${key}`)}
            <span className="tabular">{rows.length}</span>
          </button>
          {!collapsed && render(rows)}
        </section>
      );
    });
  }

  const toggleGroup = useCallback((key: string) => {
    setCollapsedGroups((cur) => ({ ...cur, [key]: !cur[key] }));
  }, []);

  return (
    <>
      {!filtered.length ? (
        <div className="empty-state">
          <div style={{ fontSize: 15, fontWeight: 600, color: "var(--ink)" }}>
            {artifacts.length ? t("vault.emptyFiltered") : t("vault.emptyAll")}
          </div>
          <div style={{ display: "flex", gap: 8, marginTop: 4 }}>
            <button type="button" className="btn" onClick={onManageRoots}>
              {t("vault.configureWatchRoots")}
            </button>
            <button type="button" className="btn primary" onClick={onImport}>
              {t("vault.manualImport")}
            </button>
          </div>
        </div>
      ) : mode === "gallery" ? (
        inFolder && heroArtifact ? (
          <div className="folder-workspace">
            {(() => {
              const hero = heroArtifact;
              const p = projectMap.get(hero.projectId);
              const bg = theme === "dark" ? p?.tintDark || "var(--surface-soft)" : p?.tintLight || "var(--surface-soft)";
              const online = routeOnline(hero);
              const trackColor = seriesColors[hero.seriesKey];
              const isLatest = folderItems.length > 1 && folderItems[0]?.id === hero.id;
              const highlights = extractHighlights(hero);
              const cleanPath = formatCleanPath(hero);
              const rawClock = folderItems[0] ? formatClockLabel(folderItems[0].updatedAt) : "";
              const latestTimeLabel = rawClock ? t("time.updatedAt", { time: rawClock }) : "";

              return (
                <>
                  <section
                    className="ws-hero-card"
                    style={
                      {
                        "--hero-bg": bg,
                        "--hero-glow": p?.glow || "transparent",
                      } as React.CSSProperties
                    }
                  >
                    <div className="ws-hero-stage">
                      <div className="ws-hero-head">
                        <div className="ws-hero-top">
                          <AssetKind artifact={hero} online={online} />
                          <VersionChips artifact={hero} displayVersion={resolveDisplayVersion(hero)} showLatest={isLatest} />
                        </div>
                        <div className="ws-hero-marks">
                          <ColorDotPicker
                            seriesKey={hero.seriesKey}
                            color={trackColor}
                            customColors={customColors}
                            onSelect={(c) => onSetSeriesColor(hero.seriesKey, c)}
                            onAddCustom={onAddCustomColor}
                            onDeleteCustom={onDeleteCustomColor}
                          />
                          <button
                            type="button"
                            className={`star-btn ${hero.starred ? "starred" : ""}`}
                            title={t("vault.star")}
                            onClick={() => onToggleStar(hero)}
                          >
                            {hero.starred ? "★" : "☆"}
                          </button>
                        </div>
                      </div>

                      <div className="ws-hero-content-row">
                        <div className="ws-hero-copy">
                          <h2 className="ws-hero-title">{hero.title}</h2>
                          {hero.description ? <p className="ws-hero-desc">{hero.description}</p> : null}
                          {highlights.length > 0 ? (
                            <div className="ws-states-row">
                              {highlights.map((kw) => (
                                <span key={kw} className="ws-state-chip">
                                  {kw}
                                </span>
                              ))}
                            </div>
                          ) : null}
                        </div>

                        <div className="ws-hero-cta">
                          <button type="button" className="btn" onClick={() => onInspect(hero.id)}>
                            {t("common.details")}
                          </button>
                          <button type="button" className="btn primary" onClick={() => onOpenStage(hero.id)}>
                            {t("common.open")}
                          </button>
                        </div>
                      </div>
                    </div>

                    <footer className="ws-hero-bar">
                      <span className="ws-bar-item">
                        <span className="ws-bar-key">{hero.kind === "route" ? t("vault.bar.route") : t("vault.bar.file")}</span>
                        <code className="ws-code-pill" title={cleanPath.full}>
                          {cleanPath.display}
                        </code>
                      </span>
                      <span className="ws-bar-sep" aria-hidden="true">·</span>
                      <span className="ws-bar-item tabular">
                        {t(folderItems.length === 1 ? "vault.totalVersionsOne" : "vault.totalVersions", { count: folderItems.length })}
                      </span>
                      <span className="ws-bar-sep" aria-hidden="true">·</span>
                      <span className="ws-bar-item">{t("vault.lastUpdated", { time: formatRelTime(hero.updatedAt) })}</span>
                    </footer>
                  </section>

                  {folderItems.length > 1 ? (
                    <section className="timeline-card">
                      <div className="ws-sec-head">
                        <strong style={{ color: "var(--ink)", fontSize: 13 }}>
                          {t("vault.allVersionHistory", { count: folderItems.length })}
                        </strong>
                        <span className="tabular">{latestTimeLabel}</span>
                      </div>
                      <div className="timeline-track">
                        {folderItems.map((a, idx) => (
                          <TimelineRow
                            key={a.id}
                            artifact={a}
                            online={routeOnline(a)}
                            displayVersion={resolveDisplayVersion(a)}
                            showLatest={idx === 0}
                            selected={a.id === hero.id}
                            onSelect={setSelectedHeroId}
                            onInspect={onInspect}
                            onOpenStage={onOpenStage}
                          />
                        ))}
                      </div>
                    </section>
                  ) : (
                    <div className="ws-solo-hint">
                      <span>{t("vault.soloHint")}</span>
                      <span className="mono" style={{ color: "var(--faint)", flexShrink: 0 }}>
                        {t("vault.verShort", { count: 1 })}
                      </span>
                    </div>
                  )}
                </>
              );
            })()}
          </div>
        ) : renderBuckets(stacks, stackBuckets, (rows) => (
          <div className="artifact-grid">
            {rows.map((a) => (
              <ArtifactCard
                key={a.id}
                artifact={a}
                project={projectMap.get(a.projectId)}
                theme={theme}
                online={routeOnline(a)}
                displayVersion={resolveDisplayVersion(a)}
                linked={hoveredFolderKey === `${a.projectId}::${a.folder}`}
                onHoverFolder={onHoverFolder}
                trackColor={seriesColors[a.seriesKey]}
                hoverLocked={hoverLockedCardId === a.id}
                setHoverLockedCardId={setHoverLockedCardId}
                customColors={customColors}
                onSetSeriesColor={onSetSeriesColor}
                onAddCustomColor={onAddCustomColor}
                onDeleteCustomColor={onDeleteCustomColor}
                onOpenStage={onOpenStage}
                onInspect={onInspect}
                onToggleStar={onToggleStar}
                onArchiveArtifact={onArchiveArtifact}
                onRestoreArtifact={onRestoreArtifact}
              />
            ))}
          </div>
        ))
      ) : mode === "list" ? renderBuckets(groupedByFolder, folderBuckets, (rows) => (
        <div className="surface-list">
          <table className="clean-table">
            <thead>
              <tr>
                <th>{t("vault.table.name")}</th>
                <th>{t("vault.table.version")}</th>
                <th className="hide-narrow">{t("vault.table.updated")}</th>
                <th style={{ textAlign: "right" }}>{t("vault.table.actions")}</th>
              </tr>
            </thead>
            <tbody>
              {rows.map(([key, list]) => {
                const [pid, folderName] = key.split("::");
                const p = projectMap.get(pid);
                if (inFolder) {
                  return list.map((a, idx) => (
                    <ListRow
                      key={a.id}
                      linked={hoveredFolderKey === key}
                      onHoverFolder={onHoverFolder}
                      artifact={a}
                      online={routeOnline(a)}
                      displayVersion={resolveDisplayVersion(a)}
                      showLatest={idx === 0 && list.length > 1}
                      onInspect={onInspect}
                      onOpenStage={onOpenStage}
                    />
                  ));
                }
                const head = list.reduce((best, item) => (preferHead(item, best) < 0 ? item : best), list[0]);
                const expanded = Boolean(collapsedGroups[key]);
                const headSeriesKey = head?.seriesKey || `${pid}::${folderName}`;
                const groupColor = seriesColors[headSeriesKey];

                return (
                  <Fragment key={key}>
                    <ListSeriesRow
                      groupKey={key}
                      linked={hoveredFolderKey === key}
                      onHoverFolder={onHoverFolder}
                      project={p}
                      projectId={pid}
                      folder={folderName}
                      count={list.length}
                      expanded={expanded}
                      onToggle={toggleGroup}
                      seriesKey={headSeriesKey}
                      color={groupColor}
                      customColors={customColors}
                      onSetSeriesColor={onSetSeriesColor}
                      onAddCustomColor={onAddCustomColor}
                      onDeleteCustomColor={onDeleteCustomColor}
                      artifact={head}
                      online={routeOnline(head)}
                      displayVersion={resolveDisplayVersion(head)}
                      onInspect={onInspect}
                      onOpenStage={onOpenStage}
                    />
                    {expanded && list.length > 1
                      ? list.map((a, idx) => (
                          <ListRow
                            key={a.id}
                            indented
                            seriesTitle={head.title}
                            showLatest={idx === 0}
                            linked={hoveredFolderKey === key}
                            onHoverFolder={onHoverFolder}
                            artifact={a}
                            online={routeOnline(a)}
                            displayVersion={resolveDisplayVersion(a)}
                            onInspect={onInspect}
                            onOpenStage={onOpenStage}
                          />
                        ))
                      : null}
                  </Fragment>
                );
              })}
            </tbody>
          </table>
        </div>
      )) : renderBuckets(groupedByFolder, folderBuckets, (rows) => (
        <div className="timeline-stack">
          {rows.map(([key, list]) => {
            const [pid, folderName] = key.split("::");
            const p = projectMap.get(pid);
            const headSeriesKey = list[0]?.seriesKey || `${pid}::${folderName}`;
            const groupColor = seriesColors[headSeriesKey];
            const headTitle = list[0]?.title || folderName;

            if (list.length === 1) {
              const solo = list[0];
              return (
                <div
                  className={`timeline-card is-solo${hoveredFolderKey === key ? " is-linked" : ""}`}
                  key={key}
                  onMouseEnter={(e) => onHoverFolder(key, e.currentTarget)}
                  onMouseLeave={(e) => onHoverFolder(null, e.currentTarget)}
                  onClick={() => onOpenStage(solo.id)}
                >
                  <div className="timeline-card-head">
                    <ProjectMark project={p} fallbackName={pid} />
                    <VersionChips artifact={solo} displayVersion={resolveDisplayVersion(solo)} />
                    <strong className="timeline-card-title">{solo.title}</strong>
                    {solo.starred ? <span className="row-star" aria-label={t("vault.star")}>★</span> : null}
                    <AssetKind artifact={solo} online={routeOnline(solo)} />
                    <span className="mono timeline-card-path">
                      {p?.name || pid} / {folderName}
                    </span>
                    <ColorDotPicker
                      seriesKey={headSeriesKey}
                      color={groupColor}
                      customColors={customColors}
                      onSelect={(c) => onSetSeriesColor(headSeriesKey, c)}
                      onAddCustom={onAddCustomColor}
                      onDeleteCustom={onDeleteCustomColor}
                    />
                    <div className="service-row-actions timeline-solo-actions">
                      <span className="hide-narrow row-time-text">{formatRelTime(solo.updatedAt)}</span>
                      <RowIconActions
                        onInspect={() => onInspect(solo.id)}
                        onOpen={() => onOpenStage(solo.id)}
                      />
                    </div>
                  </div>
                  {solo.description ? (
                    <div className="timeline-solo-desc">{solo.description}</div>
                  ) : null}
                </div>
              );
            }

            return (
              <div
                className={`timeline-card${hoveredFolderKey === key ? " is-linked" : ""}`}
                key={key}
                onMouseEnter={(e) => onHoverFolder(key, e.currentTarget)}
                onMouseLeave={(e) => onHoverFolder(null, e.currentTarget)}
              >
                <div className="timeline-card-head">
                  <ProjectMark project={p} fallbackName={pid} />
                  <strong className="timeline-card-title">{headTitle}</strong>
                  <span className="mono timeline-card-path">
                    {p?.name || pid} / {folderName}
                  </span>
                  <ColorDotPicker
                    seriesKey={headSeriesKey}
                    color={groupColor}
                    customColors={customColors}
                    onSelect={(c) => onSetSeriesColor(headSeriesKey, c)}
                    onAddCustom={onAddCustomColor}
                    onDeleteCustom={onDeleteCustomColor}
                  />
                  <span className="timeline-card-count tabular">
                    {t("vault.versionCount", { count: list.length })}
                  </span>
                </div>
                <div className="timeline-track">
                  {list.map((a, idx) => (
                    <TimelineRow
                      key={a.id}
                      artifact={a}
                      online={routeOnline(a)}
                      displayVersion={resolveDisplayVersion(a)}
                      showLatest={idx === 0}
                      seriesTitle={headTitle}
                      onInspect={onInspect}
                      onOpenStage={onOpenStage}
                    />
                  ))}
                </div>
              </div>
            );
          })}
        </div>
      ))}
    </>
  );
});
