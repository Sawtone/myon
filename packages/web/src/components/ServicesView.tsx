import { useState } from "react";
import type { Project, ServiceWithLive, TerminalApp, UnmanagedPort } from "@myon/shared";
import { translate, useI18n, type TranslationKey } from "../i18n";
import { getFileManagerLabel, shortenCommandPaths, shortenHomePath } from "../utils/platform";
import { ProjectMark } from "./ProjectIcon";
import { TwoBeatButton } from "./TwoBeatButton";

export interface ServiceActions {
  platform: string;
  terminal?: TerminalApp;
  projects: Project[];
  busyIds: Record<string, string>;
  killingPortIds?: Record<string, boolean>;
  onInspect: (id: string) => void;
  onInspectProject?: (projectId: string) => void;
  onLaunch: (svc: ServiceWithLive) => void;
  onOpenStage: (svc: ServiceWithLive) => void;
  onRestart: (svc: ServiceWithLive) => void;
  onStop: (svc: ServiceWithLive) => void;
  onAdopt: (port: UnmanagedPort, target: string | { projectId?: string; projectName?: string }) => void | Promise<void>;
  onKill: (port: UnmanagedPort) => void;
  onNewProject: () => void;
  onRevealPath?: (targetPath: string) => void;
  onOpenUrl?: (url: string) => void;
}

type TranslateFn = (key: TranslationKey, params?: Record<string, string | number>) => string;

const TEMP_DIR_HARNESS = translate("zh-CN", "radar.origin.tempDir");
const LOCAL_TERMINAL_SOURCE = translate("zh-CN", "radar.origin.localTerminal");
const CONTAINER_RUNTIME_SOURCE = translate("zh-CN", "radar.origin.containerRuntime");

function formatCompactStart(
  iso: string | undefined,
  t: TranslateFn,
  formatClockLabel: (iso: string) => string
): string {
  if (!iso) return "";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "";
  const now = new Date();
  const sameDay =
    d.getFullYear() === now.getFullYear() &&
    d.getMonth() === now.getMonth() &&
    d.getDate() === now.getDate();
  if (sameDay) {
    const hh = String(d.getHours()).padStart(2, "0");
    const mm = String(d.getMinutes()).padStart(2, "0");
    return t("radar.startedAtTime", { time: `${hh}:${mm}` });
  }
  return formatClockLabel(iso);
}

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

function resolveOriginTag(p: UnmanagedPort, t: TranslateFn): { label: string; warn: boolean } {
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
  if (p.category === "infra") return { label: t("radar.origin.protected"), warn: false };
  if (p.source === LOCAL_TERMINAL_SOURCE) return { label: t("radar.origin.localTerminal"), warn: false };
  if (p.source === CONTAINER_RUNTIME_SOURCE) return { label: t("radar.origin.containerRuntime"), warn: false };
  return { label: p.source || t("radar.origin.local"), warn: false };
}

export function ServiceRow({ service: s, actions, showProject }: {
  service: ServiceWithLive; actions: ServiceActions; showProject?: boolean;
}) {
  const { t } = useI18n();
  const busy = actions.busyIds[s.id];
  const project = actions.projects.find((p) => p.id === s.projectId);
  return (
    <div className="step-card">
      <div className="port-line">
        <span className={`beacon ${busy ? "busy" : s.status === "online" ? "live" : s.status === "conflict" ? "danger" : ""}`} />
        <strong>{showProject && project && project.name + " / "}{s.name}</strong>
        <span className="mono">:{s.port}</span>
      </div>
      {!showProject && <div className="port-path mono">{s.steps.map((step) => step.cmd).join(" && ")}</div>}
      <div className="port-line">
        <button className="btn sm ghost" onClick={() => actions.onInspect(s.id)}>{t("common.details")}</button>
        {busy ? <span>{busy}</span> : s.status === "online" ? <>
          <button className="btn sm" onClick={() => actions.onOpenStage(s)}>{t("common.open")}</button>
          <button className="btn sm" onClick={() => actions.onRestart(s)}>{t("common.restart")}</button>
          <TwoBeatButton label={t("common.stop")} armedLabel={t("common.confirmStop")} onConfirm={() => actions.onStop(s)} />
        </> : s.status === "conflict" ? (
          <span className="port-conflict">
            {t("radar.portConflictOwner", { owner: s.conflictOwner || s.processName || "" })}
          </span>
        ) : (
          <button className="btn sm live-soft" onClick={() => actions.onLaunch(s)}>{t("common.start")}</button>
        )}
      </div>
    </div>
  );
}

export function PortRow({ port: p, actions }: { port: UnmanagedPort; actions: ServiceActions }) {
  const { locale, t, formatClockLabel } = useI18n();
  const [panel, setPanel] = useState<"none" | "detail" | "adopt">("none");
  const [target, setTarget] = useState(p.matchedProjectId);

  const projectId = actions.projects.some((x) => x.id === target) ? target : actions.projects[0]?.id;
  const matchedProject = p.matchedProjectId
    ? actions.projects.find((x) => x.id === p.matchedProjectId)
    : undefined;
  const isKilling = Boolean(actions.killingPortIds?.[p.id]);
  const fileManager = getFileManagerLabel(actions.platform, locale);
  const directoryLabel = fileManager.revealDir;
  const origin = resolveOriginTag(p, t);
  const ctx = p.sessionContext;
  const startLabel = formatCompactStart(p.startedAt, t, formatClockLabel);
  const compactCmd = formatCompactCommand(p.command, p.cwd, actions.platform);
  const url = `http://127.0.0.1:${p.port}`;

  const togglePanel = (next: "detail" | "adopt") => {
    setPanel((cur) => (cur === next ? "none" : next));
  };

  const startedAtText = p.startedAt ? new Date(p.startedAt).toLocaleString(locale) : "";
  const fullTimeTooltip = [
    startedAtText ? t("radar.tooltip.startedAt", { time: startedAtText }) : "",
    t("radar.tooltip.uptime", { uptime: p.uptime }),
    `PID ${p.pid}`,
    p.memoryMB > 0 ? `${p.memoryMB} MB` : "",
  ]
    .filter(Boolean)
    .join(" · ");

  return (
    <article className={`port-card ${isKilling ? "is-killing" : ""}`}>
      {/* Line 1: Port + Process + Matched Project + Origin Tag */}
      <div className="port-card-head">
        <div className="port-card-id">
          <button
            type="button"
            className="port-pill-btn mono"
            title={t("radar.openInBrowserTitle", { url })}
            onClick={() => actions.onOpenUrl?.(url)}
          >
            <span>:{p.port}</span>
            <svg className="port-pill-ext" width="9.5" height="9.5" viewBox="0 0 12 12" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
              <path d="M4.5 2.5h5v5" />
              <path d="M9.5 2.5L3 9" />
            </svg>
          </button>
          <strong className="port-proc-name">{p.processName}</strong>
          {matchedProject ? (
            <span className="port-proj-ref" title={t("radar.matchedProjectTitle", { name: matchedProject.name })}>
              <ProjectMark project={matchedProject} />
              <span>{matchedProject.name}</span>
            </span>
          ) : null}
        </div>
        <span className={`port-origin-tag ${origin.warn ? "warn" : ""}`}>{origin.label}</span>
      </div>

      {/* Line 2: Compact Directory + Optional 1-Line Session Cue */}
      {p.cwd ? (
        <div className="port-dir-row">
          <svg className="port-detail-ico" width="12" height="12" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.4" aria-hidden="true">
            <path d="M2 4.5a1.5 1.5 0 0 1 1.5-1.5h3l1.4 1.6h4.6A1.5 1.5 0 0 1 14 6.1v5.4a1.5 1.5 0 0 1-1.5 1.5h-9A1.5 1.5 0 0 1 2 11.5z" />
          </svg>
          <span className="port-dir-path mono" title={p.cwd}>{shortenHomePath(p.cwd)}</span>
          {ctx?.gitBranch ? (
            <span className="port-inline-branch mono" title={t("radar.gitBranchTitle", { branch: ctx.gitBranch })}>
              {ctx.gitBranch}
            </span>
          ) : null}
          {actions.onRevealPath ? (
            <button
              type="button"
              className="port-micro-btn"
              title={directoryLabel}
              aria-label={directoryLabel}
              onClick={() => actions.onRevealPath?.(p.cwd)}
            >
              {fileManager.short}
            </button>
          ) : null}
        </div>
      ) : null}

      {ctx?.sessionTitle ? (
        <button
          type="button"
          className="port-session-cue"
          title={t("radar.toggleSessionTitle")}
          onClick={() => togglePanel("detail")}
        >
          <span className="port-session-cue-text">{ctx.sessionTitle}</span>
        </button>
      ) : null}

      {/* Line 3: Concise Time + Progressive Actions */}
      <div className="port-card-foot">
        <span className="port-time-brief tabular" title={fullTimeTooltip}>
          {startLabel ? `${startLabel} · ${p.uptime}` : t("radar.uptimeBrief", { uptime: p.uptime })}
        </span>

        <div className="port-actions">
          {isKilling ? (
            <span className="port-killing">
              <span className="spinner" />
              <span>{t("radar.killing")}</span>
            </span>
          ) : (
            <>
              <button
                type="button"
                className={`btn sm ghost port-expand-btn ${panel === "detail" ? "active-soft" : ""}`}
                aria-expanded={panel === "detail"}
                onClick={() => togglePanel("detail")}
              >
                <span>{t("common.details")}</span>
                <svg className={`port-chevron ${panel === "detail" ? "open" : ""}`} width="10" height="10" viewBox="0 0 12 12" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                  <path d="M3 4.5L6 7.5l3-3" />
                </svg>
              </button>
              <button
                type="button"
                className={`btn sm ghost ${panel === "adopt" ? "active-soft" : ""}`}
                aria-expanded={panel === "adopt"}
                onClick={() => togglePanel("adopt")}
              >
                {t("radar.adopt")}
              </button>
              {p.category !== "infra" ? (
                <TwoBeatButton
                  label={t("radar.kill")}
                  armedLabel={t("radar.confirmKill")}
                  onConfirm={() => actions.onKill(p)}
                />
              ) : null}
            </>
          )}
        </div>
      </div>

      {/* Progressive Disclosure: Technical & Full Session Details */}
      <div className={`accordion ${panel === "detail" ? "open" : ""}`}>
        <div className="accordion-inner">
          <div className="port-drawer-panel">
            {ctx?.sessionTitle ? (
              <div className="port-kv">
                <span className="port-kv-k">
                  {ctx.harness && ctx.harness !== TEMP_DIR_HARNESS
                    ? t("radar.harnessSession", { harness: ctx.harness })
                    : t("radar.sessionSummary")}
                  {ctx.sessionId ? ` #${ctx.sessionId}` : ""}
                </span>
                <span className="port-kv-v">{ctx.sessionTitle}</span>
              </div>
            ) : null}
            {ctx?.detail ? (
              <div className="port-kv">
                <span className="port-kv-k">{t("radar.context")}</span>
                <span className="port-kv-v">{ctx.detail}</span>
              </div>
            ) : null}
            {compactCmd ? (
              <div className="port-kv">
                <span className="port-kv-k">{t("radar.command")}</span>
                <span className="port-kv-v mono" title={p.command}>{compactCmd}</span>
              </div>
            ) : null}
            <div className="port-kv-inline tabular">
              <span className="mono">PID {p.pid}</span>
              {p.memoryMB > 0 ? <><span>·</span><span>{p.memoryMB} MB</span></> : null}
              {startedAtText ? <><span>·</span><span>{startedAtText}</span></> : null}
            </div>
          </div>
        </div>
      </div>

      {/* Progressive Disclosure: Adopt into Project */}
      <div className={`accordion ${panel === "adopt" ? "open" : ""}`}>
        <div className="accordion-inner">
          <div className="port-adopt-bar">
            {projectId ? (
              <>
                <select
                  className="select"
                  aria-label={t("radar.selectProjectAria")}
                  value={projectId}
                  onChange={(e) => setTarget(e.target.value)}
                >
                  {actions.projects.map((x) => (
                    <option key={x.id} value={x.id}>{x.name}</option>
                  ))}
                </select>
                <button
                  type="button"
                  className="btn sm primary"
                  onClick={() => {
                    setPanel("none");
                    actions.onAdopt(p, projectId);
                  }}
                >
                  {t("radar.confirmAdopt")}
                </button>
              </>
            ) : (
              <button type="button" className="btn sm" onClick={actions.onNewProject}>
                {t("nav.newProject")}
              </button>
            )}
          </div>
        </div>
      </div>
    </article>
  );
}
