import { useEffect, useRef, useState } from "react";
import type { ServiceWithLive, UnmanagedPort } from "@myon/shared";
import { translate, useI18n, type I18nContextValue } from "../i18n";
import { getFileManagerLabel, shortenCommandPaths, shortenHomePath } from "../utils/platform";
import { ProjectMark } from "./ProjectIcon";
import type { ServiceActions } from "./ServicesView";
import { Tooltip } from "./Tooltip";
import { TwoBeatButton } from "./TwoBeatButton";
import "../styles/port-radar.css";

export interface PortRadarSheetProps {
  open: boolean;
  covered?: boolean;
  actions: ServiceActions;
  services: ServiceWithLive[];
  ports: UnmanagedPort[];
  scanning?: boolean;
  onRefresh?: () => void;
  onClose: () => void;
  onClear: (ports: UnmanagedPort[]) => Promise<void>;
  onNotify?: (title: string) => void;
}

function sortLoosePorts(a: UnmanagedPort, b: UnmanagedPort): number {
  const rank = (p: UnmanagedPort) => {
    if (p.category === "agent_orphan") return 0;
    if (p.sessionContext?.isTemporary) return 1;
    return 2;
  };
  const diff = rank(a) - rank(b);
  if (diff !== 0) return diff;
  return a.port - b.port;
}

type RadarItem = ServiceWithLive | UnmanagedPort;
type Panel = "detail" | "adopt";
type Copy = (value: string, message: string) => void;

// Match the non-exported formatters in ServicesView, including the server's source labels.
const TEMP_DIR_HARNESS = translate("zh-CN", "radar.origin.tempDir");
const LOCAL_TERMINAL_SOURCE = translate("zh-CN", "radar.origin.localTerminal");
const CONTAINER_RUNTIME_SOURCE = translate("zh-CN", "radar.origin.containerRuntime");

function formatCompactCommand(command: string, cwd: string, platform: string): string {
  let out = command.trim();
  if (!out) return "";
  if (cwd && cwd.length > 1) {
    out = out.replaceAll(cwd + "/", "./").replaceAll(cwd, ".");
  }
  out = out
    .replace(/^\/opt\/homebrew\/(?:Cellar\/[^/]+\/[^/]+\/)?bin\//, "")
    .replace(/^\/usr\/(?:local\/)?bin\//, "");
  return shortenCommandPaths(out, platform).replace(/[^\s]+\/node_modules\/\.bin\//g, "");
}

function resolveOriginTag(p: UnmanagedPort, t: I18nContextValue["t"]): { label: string; warn: boolean } {
  if (p.category === "infra") return { label: t("radar.origin.protected"), warn: false };
  const ctx = p.sessionContext;
  if (ctx?.harness && ctx.isTemporary) {
    if (ctx.harness === TEMP_DIR_HARNESS) {
      return { label: t("radar.origin.tempDir"), warn: true };
    }
    if (ctx.harness === "Worktree") {
      return { label: t("radar.origin.worktree"), warn: true };
    }
    return { label: t("radar.origin.harnessTemp", { harness: ctx.harness }), warn: true };
  }
  if (p.agentName) return { label: p.agentName, warn: true };
  if (p.category === "agent_orphan") return { label: t("radar.origin.orphan"), warn: true };
  if (p.source === LOCAL_TERMINAL_SOURCE) return { label: t("radar.origin.localTerminal"), warn: false };
  if (p.source === CONTAINER_RUNTIME_SOURCE) return { label: t("radar.origin.containerRuntime"), warn: false };
  return { label: p.source || t("radar.origin.local"), warn: false };
}

function UnifiedTwoBeat({ label, armedLabel, onConfirm }: {
  label: string;
  armedLabel: string;
  onConfirm: () => void;
}) {
  const [armed, setArmed] = useState(false);

  useEffect(() => {
    if (!armed) return;
    const timer = window.setTimeout(() => setArmed(false), 2800);
    return () => window.clearTimeout(timer);
  }, [armed]);

  return (
    <button
      type="button"
      className={`rl-act is-danger${armed ? " is-armed" : ""}`}
      onClick={(e) => {
        e.stopPropagation();
        setArmed(!armed);
        if (armed) onConfirm();
      }}
    >
      {armed ? armedLabel : label}
    </button>
  );
}

function Progress({ label }: { label: string }) {
  return (
    <span className="port-killing" role="status">
      <span className="spinner" />
      <span className="rl-truncate" title={label}>{label}</span>
    </span>
  );
}

function ConflictNote({ service: s, actions }: { service: ServiceWithLive; actions: ServiceActions }) {
  const { t } = useI18n();
  const owner = s.conflictOwner || s.processName || "";
  const id = `conflict-${s.id}`;
  const pid = s.pid;
  const message = pid ? t("radar.conflictDiagPid", { owner, pid }) : t("radar.conflictDiag", { owner });

  // The listener belongs to an external process. Stopping the service would return 409.
  const release = () => {
    if (!pid || actions.killingPortIds?.[id] || actions.busyIds[s.id]) return;
    actions.onKill({
      id, port: s.port, pid, ppid: 0, ancestorChain: [],
      processName: owner, command: "", cwd: s.cwd, memoryMB: s.memoryMB,
      uptime: s.uptime, source: "", category: "dev_unmanaged", safeToBatchKill: false,
    });
  };

  return (
    <div className="rl-note-row">
      <span className="rl-dot-sm danger" />
      <span className="rl-truncate" title={message}>{message}</span>
      {actions.killingPortIds?.[id] ? (
        <Progress label={t("radar.killing")} />
      ) : pid && !actions.busyIds[s.id] ? (
        <UnifiedTwoBeat
          label={t("radar.releasePort", { port: s.port })}
          armedLabel={t("radar.confirmShort")}
          onConfirm={release}
        />
      ) : null}
    </div>
  );
}

function RadarTray({ item, actions, copy }: { item: RadarItem; actions: ServiceActions; copy: Copy }) {
  const { t } = useI18n();
  const { pid, memoryMB, uptime } = item;
  const conflict = "status" in item && item.status === "conflict";
  const rawCommand = "steps" in item
    ? item.steps.map((step) => step.cmd).filter(Boolean).join(" && ")
    : item.command;
  const command = formatCompactCommand(rawCommand, item.cwd, actions.platform);
  const session = "sessionContext" in item && item.sessionContext?.sessionTitle
    ? t("radar.sessionLine", {
        source: item.agentName || resolveOriginTag(item, t).label,
        title: item.sessionContext.sessionTitle,
      })
    : "";

  return (
    <div className="rl-tray">
      {conflict ? (
        <ConflictNote service={item} actions={actions} />
      ) : session && "category" in item ? (
        <div className="rl-note-row">
          <span className={`rl-dot-sm${item.agentName || item.category === "agent_orphan" ? " warn" : ""}`} />
          <span className="rl-truncate" title={session}>{session}</span>
        </div>
      ) : null}
      <div className="rl-cmd-row">
        {command && (
          <button
            type="button"
            className="rl-cmd-trigger mono"
            title={t("radar.clickCopyCmd")}
            onClick={() => copy(rawCommand, t("toast.copiedCommand"))}
          >
            <span aria-hidden="true">$</span>
            <span className="rl-truncate">{command}</span>
          </button>
        )}
        <div className="rl-inline-pills">
          {pid ? (
            <button
              type="button"
              className="rl-air-pill tabular"
              title={t("radar.clickCopyPid", { pid })}
              onClick={() => copy(String(pid), t("toast.copiedPid", { pid }))}
            >
              {t(conflict ? "radar.metricOccupyPid" : "radar.metricPid")} <span>{pid}</span>
            </button>
          ) : null}
          {memoryMB > 0 && (
            <span className="rl-air-pill tabular">{t("radar.metricMem")} <span>{memoryMB} MB</span></span>
          )}
          {uptime && (
            <span className="rl-air-pill tabular">{t("radar.metricUptime")} <span>{uptime}</span></span>
          )}
          {"status" in item && (
            <button
              type="button"
              className="rl-act rl-tray-detail"
              onClick={() => actions.onInspect(item.id)}
            >
              {t("common.details")}
            </button>
          )}
        </div>
      </div>
    </div>
  );
}

function suggestProjectName(cwd: string): string {
  const clean = cwd.replace(/[\\/]+$/, "");
  if (!clean || clean === "/") return "";
  const parts = clean.split(/[\\/]/).filter(Boolean);
  return parts[parts.length - 1] || "";
}

function AdoptBar({ port, actions, onAdopt, onCancel }: {
  port: UnmanagedPort;
  actions: ServiceActions;
  onAdopt: (target: { projectId?: string; projectName?: string }) => void;
  onCancel: () => void;
}) {
  const { t } = useI18n();
  const hasProjects = actions.projects.length > 0;
  const defaultTarget =
    actions.projects.find((p) => p.id === port.matchedProjectId)?.id ??
    actions.projects[0]?.id ??
    "";
  const [target, setTarget] = useState(defaultTarget);
  const [creating, setCreating] = useState(!hasProjects);
  const [newName, setNewName] = useState(() => suggestProjectName(port.cwd));
  const trimmedName = newName.trim();

  const submit = () => {
    if (creating) {
      if (!trimmedName) return;
      onAdopt({ projectName: trimmedName });
    } else if (target) {
      onAdopt({ projectId: target });
    }
  };

  return (
    <div className="rl-adopt-bar" onClick={(e) => e.stopPropagation()}>
      <span className="rl-adopt-label">{t("radar.adoptTargetLabel", { port: port.port })}</span>
      <div className="rl-adopt-controls">
        {creating ? (
          <input
            className="rl-adopt-input"
            value={newName}
            maxLength={60}
            autoFocus
            placeholder={t("radar.adoptNewProjectPlaceholder")}
            aria-label={t("radar.adoptNewProjectPlaceholder")}
            onChange={(e) => setNewName(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter") {
                e.preventDefault();
                submit();
              } else if (e.key === "Escape") {
                e.preventDefault();
                onCancel();
              }
            }}
          />
        ) : (
          <select
            className="rl-adopt-select"
            aria-label={t("radar.selectProjectAria")}
            value={target}
            onChange={(e) => setTarget(e.target.value)}
          >
            {actions.projects.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
          </select>
        )}
        {hasProjects && (
          <button
            type="button"
            className="rl-act rl-adopt-mode"
            onClick={() => setCreating((v) => !v)}
          >
            {t(creating ? "radar.adoptExistingShort" : "radar.adoptNewShort")}
          </button>
        )}
        <button type="button" className="rl-adopt-confirm" disabled={creating && !trimmedName} onClick={submit}>
          {t("radar.confirmAdopt")}
        </button>
        <button type="button" className="rl-act" onClick={onCancel}>{t("common.cancel")}</button>
      </div>
    </div>
  );
}

function resolveServiceSubLabel(serviceName: string, projectName?: string, port?: number): string {
  let clean = serviceName.trim();
  if (port !== undefined) {
    clean = clean.replace(new RegExp(`\\s*[（(]?:${port}[)）]?$`), "").trim();
  }
  if (!clean) return "";
  if (projectName) {
    const pName = projectName.trim();
    if (clean.toLowerCase() === pName.toLowerCase()) return "";
    if (pName && clean.toLowerCase().startsWith(pName.toLowerCase())) {
      const rest = clean.slice(pName.length).replace(/^[\s/·\-_:：—]+/, "").trim();
      if (rest) return rest;
      return "";
    }
  }
  return clean;
}

function RadarRow({ item, actions, panel, toggle, copy, clearing, adoptingId, onAdopt }: {
  item: RadarItem;
  actions: ServiceActions;
  panel?: Panel;
  toggle: (panel: Panel) => void;
  copy: Copy;
  clearing: boolean;
  adoptingId: string | null;
  onAdopt: (port: UnmanagedPort, target: { projectId?: string; projectName?: string }) => void;
}) {
  const { t, locale } = useI18n();
  const fileManager = getFileManagerLabel(actions.platform, locale);
  const { port, cwd } = item;
  const service = "status" in item ? item : null;
  const serviceProject = service ? actions.projects.find((p) => p.id === service.projectId) : undefined;
  const process = "category" in item ? item : null;
  const conflict = service?.status === "conflict";
  const infra = process?.category === "infra";
  const killing = process && !infra && (actions.killingPortIds?.[process.id] || clearing);
  const busy = service && actions.busyIds[service.id];
  const origin = process && resolveOriginTag(process, t);
  const name = service ? service.name : item.processName;
  const primaryLabel = service ? serviceProject?.name || name : name;
  const serviceSub = service ? resolveServiceSubLabel(service.name, serviceProject?.name, service.port) : "";
  const url = service
    ? `http://${service.host || "127.0.0.1"}:${port}${service.path || "/"}`
    : `http://127.0.0.1:${port}`;
  const expanded = panel === "detail";
  const showAdopt = panel === "adopt" && process && !infra && !killing;
  const toggleDetail = () => toggle("detail");

  function renderActions() {
    if (infra) return <span className="tabular">{t("radar.metricPid")} {item.pid}</span>;
    if (killing) return <Progress label={t("radar.killing")} />;
    if (adoptingId === item.id) return <span className="spinner" role="status" aria-label={t("radar.adopt")} />;

    const reveal = actions.onRevealPath && cwd && (
      <button
        type="button"
        className="rl-act"
        title={fileManager.revealDir}
        onClick={() => actions.onRevealPath?.(cwd)}
      >
        {fileManager.short}
      </button>
    );

    if (service) {
      return (
        <>
          {reveal}
          {busy ? (
            <Progress label={busy} />
          ) : conflict ? (
            <button type="button" className="rl-act" aria-expanded={expanded} onClick={toggleDetail}>
              {t(expanded ? "radar.collapse" : "radar.inspect")}
            </button>
          ) : (
            <>
              <button type="button" className="rl-act" onClick={() => actions.onRestart(service)}>
                {t("common.restart")}
              </button>
              <UnifiedTwoBeat
                label={t("common.stop")}
                armedLabel={t("radar.confirmShort")}
                onConfirm={() => actions.onStop(service)}
              />
            </>
          )}
        </>
      );
    }

    return process && (
      <>
        {reveal}
        <button
          type="button"
          className={`rl-act${showAdopt ? " is-active" : ""}`}
          aria-expanded={!!showAdopt}
          disabled={adoptingId !== null}
          onClick={() => toggle("adopt")}
        >
          {t("radar.adopt")}
        </button>
        <UnifiedTwoBeat
          label={t("radar.kill")}
          armedLabel={t("radar.confirmShort")}
          onConfirm={() => actions.onKill(process)}
        />
      </>
    );
  }

  return (
    <article className={`rl-item${killing ? " is-killing" : ""}`}>
      <div className={`rl-row${expanded ? " is-expanded" : ""}`} onClick={toggleDetail}>
        {infra ? (
          <span className="rl-port mono">:{port}</span>
        ) : (
          <button
            type="button"
            className={`rl-port mono${conflict ? " is-conflict" : ""}`}
            title={t("radar.openInBrowserTitle", { url })}
            onClick={(e) => {
              e.stopPropagation();
              actions.onOpenUrl?.(url);
            }}
          >
            :{port}
          </button>
        )}
        <div className="rl-identity-cell">
          <button type="button" className="rl-identity" aria-expanded={expanded}>
            {service && <ProjectMark project={serviceProject} fallbackName={primaryLabel} />}
            <strong className="rl-truncate" title={primaryLabel}>{primaryLabel}</strong>
            {serviceSub && (
              <>
                <span className="rl-proj-sep" aria-hidden="true">/</span>
                <span className="rl-svc-sub rl-truncate" title={service?.name || serviceSub}>
                  {serviceSub}
                </span>
              </>
            )}
            {conflict && <span className="rl-badge danger">{t("radar.conflictBadge")}</span>}
            {origin && (
              <span className={`rl-badge rl-truncate${origin.warn ? " warn" : ""}`} title={origin.label}>
                {origin.label}
              </span>
            )}
          </button>
          {service && serviceProject && actions.onInspectProject && (
            <Tooltip label={t("nav.openProjectDetail", { name: serviceProject.name })} side="top">
              <button
                type="button"
                className="rl-proj-detail-btn"
                aria-label={t("nav.openProjectDetailAria", { name: serviceProject.name })}
                onClick={(e) => {
                  e.stopPropagation();
                  actions.onInspectProject?.(serviceProject.id);
                }}
              >
                <svg width="13" height="13" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.45" strokeLinecap="round" strokeLinejoin="round">
                  <path d="M3 4.5h10M3 8h6M3 11.5h4" />
                  <path d="M11.5 9.2l2.5 1.8-2.5 1.8V9.2z" fill="currentColor" stroke="none" />
                </svg>
              </button>
            </Tooltip>
          )}
        </div>
        {cwd ? (
          <span className="rl-path-pill mono rl-truncate" title={cwd}>
            <span>{shortenHomePath(cwd)}</span>
          </span>
        ) : <span className="rl-no-path">—</span>}
        <div
          className="rl-actions"
          onClick={(e) => {
            if (e.target instanceof HTMLButtonElement) e.stopPropagation();
          }}
        >
          {renderActions()}
        </div>
      </div>
      {showAdopt && (
        <AdoptBar
          port={process}
          actions={actions}
          onAdopt={(target) => onAdopt(process, target)}
          onCancel={() => toggle("adopt")}
        />
      )}
      {expanded && <RadarTray item={item} actions={actions} copy={copy} />}
    </article>
  );
}

function ColumnHead({ managed = false }: { managed?: boolean }) {
  const { t } = useI18n();
  return (
    <div className="rl-col-head">
      <span>{t("radar.colPort")}</span>
      <span>{t(managed ? "radar.colService" : "radar.colProcessSource")}</span>
      <span>{t("radar.colPath")}</span>
      <span>{t("radar.colActions")}</span>
    </div>
  );
}

export function PortRadarSheet({
  open,
  covered = false,
  actions,
  services,
  ports,
  scanning = false,
  onRefresh,
  onClose,
  onClear,
  onNotify,
}: PortRadarSheetProps) {
  const { t } = useI18n();
  const [panel, setPanel] = useState<{ id: string; kind: Panel } | null>(null);
  const [clearing, setClearing] = useState<Set<string> | null>(null);
  const [adoptingId, setAdoptingId] = useState<string | null>(null);
  const [feedback, setFeedback] = useState<{ message: string } | null>(null);
  const copying = useRef(false);
  const session = useRef(0);

  useEffect(() => {
    if (!open) {
      setPanel(null);
      setFeedback(null);
    }
    return () => {
      session.current++;
      copying.current = false;
    };
  }, [open]);

  useEffect(() => {
    if (!feedback) return;
    const timer = window.setTimeout(() => setFeedback(null), 2000);
    return () => window.clearTimeout(timer);
  }, [feedback]);

  const managed = services.filter((s) => s.status === "online" || s.status === "conflict");
  const onlineCount = managed.filter((s) => s.status === "online").length;
  const conflictCount = managed.length - onlineCount;
  const loose = ports.filter((p) => p.category !== "infra").sort(sortLoosePorts);
  const safeBatch = loose.filter((p) => p.safeToBatchKill);
  const protectedPorts = ports.filter((p) => p.category === "infra").sort((a, b) => a.port - b.port);

  const copy = async (value: string, message: string) => {
    if (copying.current) return;
    copying.current = true;
    const current = session.current;
    try {
      const write = navigator.clipboard?.writeText(value);
      if (!write) throw new Error();
      await write;
    } catch {
      if (session.current === current) setFeedback({ message: `${t("common.copy")} · ${t("common.retry")}` });
      return;
    } finally {
      if (session.current === current) copying.current = false;
    }
    if (session.current !== current) return;
    if (onNotify) onNotify(message);
    else setFeedback({ message });
  };

  const clear = async (batch: UnmanagedPort[]) => {
    if (clearing || batch.some((p) => actions.killingPortIds?.[p.id] || p.id === adoptingId)) return;
    const current = session.current;
    setClearing(new Set(batch.map((p) => p.id)));
    try {
      await onClear(batch);
    } catch {
      if (session.current === current) setFeedback({ message: t("toast.clearFailed") });
    } finally {
      setClearing(null);
    }
  };

  const adopt = async (port: UnmanagedPort, target: { projectId?: string; projectName?: string }) => {
    if (adoptingId || actions.killingPortIds?.[port.id] || clearing?.has(port.id)) return;
    const current = session.current;
    setAdoptingId(port.id);
    setPanel(null);
    try {
      await actions.onAdopt(port, target);
    } catch {
      if (session.current === current) setFeedback({ message: t("toast.adoptFailed") });
    } finally {
      setAdoptingId(null);
    }
  };

  const renderRow = (item: RadarItem) => {
    const { id } = item;
    return (
      <RadarRow
        key={`${id}:${item.port}:${item.pid}`}
        item={item}
        actions={actions}
        panel={panel?.id === id ? panel.kind : undefined}
        toggle={(kind) => setPanel((prev) => prev?.id === id && prev.kind === kind ? null : { id, kind })}
        copy={copy}
        clearing={clearing?.has(id) ?? false}
        adoptingId={adoptingId}
        onAdopt={adopt}
      />
    );
  };

  return (
    <>
      <div className={`sheet-backdrop ${open ? "open" : ""}`} onClick={onClose} />
      <aside className={`sheet radar-sheet radar-v7 ${open ? "open" : ""}`} inert={!open || covered} aria-label={t("radar.title")}>
        <div className="sheet-head">
          <div className="radar-head-title">
            <strong>{t("radar.title")}</strong>
            <div className="rl-stat-tags">
              <span className="rl-stat-tag live tabular">{t("radar.statRunning", { count: onlineCount })}</span>
              {conflictCount > 0 && (
                <span className="rl-stat-tag danger tabular">
                  {t(conflictCount === 1 ? "radar.statConflict" : "radar.statConflictMany", { count: conflictCount })}
                </span>
              )}
              <span className={`rl-stat-tag tabular${loose.length ? " warn" : ""}`}>
                {t("radar.statLoose", { count: loose.length })}
              </span>
            </div>
          </div>
          <div className="radar-head-actions">
            {onRefresh ? (
              <button
                type="button"
                className={`icon-btn sm radar-refresh-btn ${scanning ? "spinning" : ""}`}
                onClick={onRefresh}
                disabled={scanning}
                title={t("radar.scanNowTitle")}
                aria-label={t("radar.refreshPortsAria")}
              >
                <svg width="13.5" height="13.5" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round">
                  <path d="M13.2 8a5.2 5.2 0 1 1-1.4-3.55" />
                  <path d="M13.4 2.8v2.6h-2.6" />
                </svg>
              </button>
            ) : null}
            <button type="button" className="icon-btn sm" aria-label={t("radar.closeAria")} onClick={onClose}>
              ×
            </button>
          </div>
        </div>

        {open && feedback && <div className="rl-feedback" role="status">{feedback.message}</div>}
        {open ? (
          <div className="sheet-body radar-body">
            {managed.length > 0 ? (
              <section className="radar-section">
                <div className="radar-sec-head">
                  <div className="radar-sec-title">
                    <span className={`beacon ${conflictCount ? "danger" : "live"}`} aria-hidden="true" />
                    <span>{t("radar.linkedServices")}</span>
                    <span className="radar-count tabular">{managed.length}</span>
                  </div>
                </div>
                <div className="radar-list">
                  <ColumnHead managed />
                  {managed.map(renderRow)}
                </div>
              </section>
            ) : null}

            <section className="radar-section">
              <div className="radar-sec-head">
                <div className="radar-sec-title">
                  <span className={`beacon ${loose.length ? "warn" : ""}`} aria-hidden="true" />
                  <span>{t("radar.unmanagedDevPorts")}</span>
                  <span className="radar-count tabular">{loose.length}</span>
                </div>
                {clearing ? (
                  <Progress label={t("radar.clearing")} />
                ) : safeBatch.length > 0 ? (
                  <TwoBeatButton
                    key={safeBatch.map((p) => `${p.id}:${p.port}:${p.pid}`).join(",")}
                    label={t("radar.clearAgentLoose", { count: safeBatch.length })}
                    armedLabel={t("radar.confirmClearAgain")}
                    onConfirm={() => void clear(safeBatch)}
                  />
                ) : null}
              </div>

              {loose.length > 0 ? (
                <div className="radar-list">
                  <ColumnHead />
                  {loose.map(renderRow)}
                </div>
              ) : (
                <div className="radar-empty">{t("radar.emptyLoose")}</div>
              )}
            </section>

            {protectedPorts.length > 0 ? (
              <section className="radar-section">
                <div className="radar-sec-head">
                  <div className="radar-sec-title">
                    <span className="beacon" aria-hidden="true" />
                    <span>{t("radar.protectedInfra")}</span>
                    <span className="radar-count tabular">{protectedPorts.length}</span>
                  </div>
                </div>
                <div className="radar-list">{protectedPorts.map(renderRow)}</div>
              </section>
            ) : null}
          </div>
        ) : null}
      </aside>
    </>
  );
}
