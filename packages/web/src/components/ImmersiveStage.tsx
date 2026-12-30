import { useEffect, useLayoutEffect, useRef, useState } from "react";
import type { Artifact, ServiceWithLive } from "@myon/shared";
import { useI18n, type TranslationKey } from "../i18n";
import { useVault } from "../state/store";
import { formatShortcut } from "../utils/platform";
import { SegmentedControl } from "./SegmentedControl";
import { Tooltip } from "./Tooltip";

export type StageViewport = "full" | "1440" | "1720" | "390";

interface Props {
  open: boolean;
  artifact: Artifact | null;
  siblings: Artifact[];
  service: ServiceWithLive | null;
  sheetOpen: boolean;
  routeOnline: boolean;
  recipe?: ServiceWithLive;
  launching: boolean;
  onLaunch: () => void;
  onClose: () => void;
  onSelectVersion: (artifactId: string) => void;
  onToggleSheet: () => void;
  onOpenExternal: (url: string) => void;
  onCopyUrl: (url: string) => void;
}

const STAGE_LABEL_KEY: Record<Artifact["stage"], TranslationKey> = {
  final: "detail.stage.final",
  iterating: "detail.stage.iterating",
  explore: "detail.stage.explore",
  archived: "detail.stage.archived",
};

export function resolvePreviewUrl(localUrl: string, previewOrigin: string) {
  const isPreviewPath = localUrl.startsWith("/live/") || localUrl.startsWith("/vault/");
  return new URL(localUrl, previewOrigin && isPreviewPath ? previewOrigin : window.location.origin).href;
}

export function ImmersiveStage({
  open,
  artifact,
  siblings,
  service,
  sheetOpen,
  routeOnline, recipe, launching, onLaunch,
  onClose,
  onSelectVersion,
  onToggleSheet,
  onOpenExternal,
  onCopyUrl,
}: Props) {
  const { previewOrigin, platform } = useVault();
  const { t } = useI18n();
  const [viewport, setViewport] = useState<StageViewport>("full");
  const [mini, setMini] = useState(false);
  const [verMenuOpen, setVerMenuOpen] = useState(false);
  const [pendingVersion, setPendingVersion] = useState<string | null>(null);
  const selectVersionRef = useRef(onSelectVersion);
  const [stageDims, setStageDims] = useState<{ w: number; h: number } | null>(null);
  const shellRef = useRef<HTMLDivElement>(null);
  const iframeRef = useRef<HTMLIFrameElement>(null);
  const [previewDocument, setPreviewDocument] = useState<Document | null>(null);

  const iframeSrc = artifact
    ? resolvePreviewUrl(artifact.localUrl, previewOrigin)
    : service
    ? `http://${service.host}:${service.port}${service.path || "/"}`
    : "";

  const displayTitle = artifact
    ? `${artifact.title}${artifact.defaultHash ? " " + artifact.defaultHash : ""}`
    : service
    ? `${service.name} :${service.port}`
    : "";

  const route = artifact?.kind === "route";
  const externalUrl = iframeSrc;

  const sizeText = stageDims
    ? viewport === "full"
      ? t("stage.sizeFull", { w: stageDims.w, h: stageDims.h })
      : t("stage.sizeFixed", { w: stageDims.w })
    : "1:1";

  const prevVersionShortcut = formatShortcut(platform, { meta: true, key: "[" });
  const nextVersionShortcut = formatShortcut(platform, { meta: true, key: "]" });

  const measure = () => {
    const el = shellRef.current;
    if (!el) return;
    const rect = el.getBoundingClientRect();
    setStageDims({ w: Math.round(rect.width), h: Math.round(rect.height) });
  };

  useEffect(() => {
    if (!open) {
      setPendingVersion(null);
      setMini(false);
      setVerMenuOpen(false);
      setViewport("full");
      return;
    }
    const raf = requestAnimationFrame(measure);
    const t = window.setTimeout(measure, 360);
    window.addEventListener("resize", measure);
    return () => {
      cancelAnimationFrame(raf);
      window.clearTimeout(t);
      window.removeEventListener("resize", measure);
    };
  }, [open, viewport]);

  useEffect(() => {
    if (!verMenuOpen) return;
    const onClick = (e: MouseEvent) => {
      if (!(e.target as HTMLElement).closest("#stageVerWrap")) setVerMenuOpen(false);
    };
    document.addEventListener("click", onClick);
    return () => document.removeEventListener("click", onClick);
  }, [verMenuOpen]);

  useEffect(() => {
    if (!open) return;
    const expectedOrigin = previewOrigin ? new URL(previewOrigin).origin : window.location.origin;
    const handleNavigation = (key: string, metaOrCtrl: boolean, event?: KeyboardEvent) => {
      if (key === "Escape") {
        if (verMenuOpen) setVerMenuOpen(false);
        else if (sheetOpen) onToggleSheet();
        else onClose();
      } else if (metaOrCtrl && (key === "[" || key === "]") && artifact && siblings.length > 1) {
        event?.preventDefault();
        const idx = siblings.findIndex((s) => s.id === artifact.id);
        const next = siblings[(idx + (key === "]" ? 1 : -1) + siblings.length) % siblings.length];
        switchVersionSmooth(next.id);
      }
    };
    const onKey = (e: KeyboardEvent) => {
      if (document.querySelector("dialog[open]:not([data-closing])")) return;
      const target = e.target as HTMLElement | null;
      const inField = Boolean(
        target?.isContentEditable ||
        (target?.tagName && ["INPUT", "TEXTAREA", "SELECT"].includes(target.tagName))
      );
      const metaOrCtrl = e.metaKey || e.ctrlKey;
      if (e.currentTarget === previewDocument && (inField || !(e.key === "Escape" || metaOrCtrl))) return;
      if (!inField && !metaOrCtrl && !e.altKey && e.key.toLowerCase() === "h") {
        setMini((m) => !m);
      } else if (!inField && !metaOrCtrl && !e.altKey && e.key.toLowerCase() === "i") {
        onToggleSheet();
      } else {
        handleNavigation(e.key, metaOrCtrl, e);
      }
    };
    const onMessage = (event: MessageEvent<unknown>) => {
      if (event.origin !== expectedOrigin || !event.source || event.source !== iframeRef.current?.contentWindow) return;
      const data = event.data;
      if (
        !data || typeof data !== "object" || Array.isArray(data) ||
        !("type" in data) || data.type !== "myon:stage-key" ||
        !("key" in data) || (data.key !== "Escape" && data.key !== "[" && data.key !== "]") ||
        !("metaOrCtrl" in data) || typeof data.metaOrCtrl !== "boolean"
      ) return;
      if (document.querySelector("dialog[open]:not([data-closing])")) return;
      handleNavigation(data.key, data.metaOrCtrl);
    };
    window.addEventListener("message", onMessage);
    document.addEventListener("keydown", onKey);
    previewDocument?.addEventListener("keydown", onKey);
    return () => {
      window.removeEventListener("message", onMessage);
      document.removeEventListener("keydown", onKey);
      previewDocument?.removeEventListener("keydown", onKey);
    };
  }, [open, sheetOpen, verMenuOpen, artifact, siblings, previewDocument, previewOrigin, onClose, onToggleSheet]);

  useEffect(() => {
    if (!open || !iframeSrc || (route && !routeOnline)) setPreviewDocument(null);
  }, [open, iframeSrc, route, routeOnline]);

  // The drawer can close during the fade. Use the latest selection callback when it finishes.
  useLayoutEffect(() => {
    selectVersionRef.current = onSelectVersion;
  }, [onSelectVersion]);

  useLayoutEffect(() => {
    if (!open || pendingVersion === null) return;
    let frame: number | undefined;
    const timer = window.setTimeout(() => {
      selectVersionRef.current(pendingVersion);
      frame = requestAnimationFrame(() => setPendingVersion(null));
    }, 120);
    return () => {
      window.clearTimeout(timer);
      if (frame !== undefined) cancelAnimationFrame(frame);
    };
  }, [open, pendingVersion]);

  const switchVersionSmooth = (nextId: string) => {
    setVerMenuOpen(false);
    if (nextId !== artifact?.id) setPendingVersion(nextId);
  };

  return (
    <section className={`stage-overlay ${open ? "open" : ""}`} aria-label={t("stage.ariaLabel")}>
      <div className={`stage-viewport-wrap ${viewport === "full" ? "mode-full" : "mode-canvas"}`}>
        <div
          ref={shellRef}
          className="stage-frame-shell"
          style={{ width: viewport === "full" ? "100%" : `${viewport}px` }}
        >
          {open && route && !routeOnline ? (
            <div className="empty-state offline-route">
              <strong>
                {artifact.title} · :{artifact.routePort}{" "}
                {recipe?.status === "conflict" ? t("stage.portConflict") : t("common.offline")}
              </strong>
              {recipe?.status === "conflict" ? (
                <span>{recipe.conflictOwner}</span>
              ) : (
                <button className="btn primary" disabled={launching} onClick={onLaunch}>
                  {launching
                    ? t("toast.launching")
                    : recipe
                    ? t("stage.launchService")
                    : t("modals.newService.addTitle")}
                </button>
              )}
            </div>
          ) : open && iframeSrc ? (
            <iframe ref={iframeRef} className={`stage-iframe ${pendingVersion ? "fading" : ""}`} src={iframeSrc} title={displayTitle}
              onLoad={(event) => {
                try {
                  setPreviewDocument(previewOrigin ? null : event.currentTarget.contentDocument);
                } catch {
                  setPreviewDocument(null);
                }
              }} />
          ) : null}
        </div>
      </div>

      <div className={`stage-capsule ${mini ? "collapsed" : ""} ${sheetOpen ? "drawer-shifted" : ""}`}>
        {mini ? (
          <>
            <Tooltip label={t("stage.expandTitle")} shortcut="H" side="top">
              <button type="button" className="cap-btn" onClick={() => setMini(false)} aria-label={t("stage.expandTitle")}>
                <svg width="13" height="13" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round">
                  <path d="M4 10l4-4 4 4" />
                </svg>
                <span>{t("stage.expand")}</span>
              </button>
            </Tooltip>
            <span className="cap-div cap-div-mini" />
            <Tooltip label={t("stage.exitTitle")} shortcut="Esc" side="top">
              <button type="button" className="cap-btn" onClick={onClose} aria-label={t("stage.exitTitle")}>
                <svg width="12.5" height="12.5" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.65" strokeLinecap="round">
                  <path d="M4 4l8 8M12 4l-8 8" />
                </svg>
                <span>{t("stage.exit")}</span>
              </button>
            </Tooltip>
          </>
        ) : (
          <>
            <Tooltip label={t("stage.backTitle")} shortcut="Esc" side="top">
              <button type="button" className="cap-btn" onClick={onClose} aria-label={t("stage.backTitle")}>
                <svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.65" strokeLinecap="round" strokeLinejoin="round">
                  <path d="M10 3.5L5.5 8l4.5 4.5" />
                </svg>
                <span>{t("stage.back")}</span>
              </button>
            </Tooltip>

            <span className="cap-div cap-hide" />
            <span className="cap-title cap-hide">{displayTitle}</span>

            {artifact && siblings.length > 1 ? (
              <div id="stageVerWrap" className="cap-ver-wrap cap-hide">
                <button
                  type="button"
                  className="cap-ver-btn"
                  onClick={(e) => {
                    e.stopPropagation();
                    setVerMenuOpen((o) => !o);
                  }}
                  title={t("stage.switchVersionTitle", { prev: prevVersionShortcut, next: nextVersionShortcut })}
                >
                  <span>{artifact.version}</span>
                  <svg width="11" height="11" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round">
                    <path d="M4.5 6.5L8 10l3.5-3.5" />
                  </svg>
                </button>
                <div className={`cap-ver-menu ${verMenuOpen ? "open" : ""}`} role="menu">
                  {siblings.map((x) => {
                    const dupVer = siblings.filter((s) => s.version === x.version).length > 1;
                    return (
                      <button
                        key={x.id}
                        type="button"
                        className={`cap-ver-opt ${x.id === artifact.id ? "active" : ""}`}
                        onClick={() => switchVersionSmooth(x.id)}
                      >
                        <span className="mono" style={{ overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                          {dupVer && x.kind !== "snapshot" ? x.fileName.replace(/\.html?$/i, "") : x.version}
                        </span>
                        <span
                          style={{
                            fontSize: 11,
                            opacity: x.id === artifact.id || x.stage === "final" ? 0.95 : 0.72,
                            color: x.id !== artifact.id && x.stage === "final" ? "var(--ok)" : undefined,
                            fontWeight: x.stage === "final" ? 600 : undefined,
                            flexShrink: 0,
                          }}
                        >
                          {x.id === artifact.id ? "✓" : t(STAGE_LABEL_KEY[x.stage])}
                        </span>
                      </button>
                    );
                  })}
                </div>
              </div>
            ) : null}

            <span className="cap-div cap-hide" />

            <SegmentedControl
              className="cap-hide stage-viewport-seg"
              ariaLabel={t("stage.canvasWidthAria")}
              value={viewport}
              onChange={setViewport}
              options={[
                { value: "full", label: t("stage.fullWidth") },
                { value: "1440", label: "1440" },
                { value: "1720", label: "1720" },
                { value: "390", label: "390" },
              ]}
            />

            <span className="cap-scale cap-hide">{sizeText}</span>
            <span className="cap-div cap-hide" />

            <Tooltip label={t("stage.detailsTitle")} shortcut="I" side="top">
              <button
                type="button"
                className={`cap-btn cap-hide ${sheetOpen ? "active" : ""}`}
                onClick={onToggleSheet}
              >
                {t("common.details")}
              </button>
            </Tooltip>

            <Tooltip label={t("stage.copyUrlTitle")} side="top">
              <button
                type="button"
                className="cap-btn cap-hide"
                onClick={() => onCopyUrl(externalUrl)}
                aria-label={t("stage.copyUrlTitle")}
              >
                <svg width="13" height="13" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round">
                  <rect x="5.5" y="5.5" width="8" height="8" rx="1.5" />
                  <path d="M10.5 5.5V3.5a1 1 0 0 0-1-1h-6a1 1 0 0 0-1 1v6a1 1 0 0 0 1 1h2" />
                </svg>
              </button>
            </Tooltip>

            <Tooltip label={t("stage.openExternalTitle")} side="top">
              <button
                type="button"
                className="cap-btn cap-hide"
                onClick={() => onOpenExternal(externalUrl)}
                aria-label={t("stage.openExternalTitle")}
              >
                <svg width="13.5" height="13.5" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round">
                  <path d="M6.5 3.5H3.5v9h9v-3M9.5 2.5h4v4M13.5 2.5L7.5 8.5" />
                </svg>
              </button>
            </Tooltip>

            <Tooltip label={t("stage.collapseTitle")} shortcut="H" side="top">
              <button
                type="button"
                className="cap-btn"
                onClick={() => setMini(true)}
                aria-label={t("stage.collapseToolbarAria")}
              >
                <svg width="13" height="13" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round">
                  <path d="M4 6l4 4 4-4" />
                </svg>
              </button>
            </Tooltip>
          </>
        )}
      </div>
    </section>
  );
}
