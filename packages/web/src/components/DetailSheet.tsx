import { useEffect, useRef, useState } from "react";
import type { Artifact, Project, ServiceWithLive, TerminalApp } from "@myon/shared";
import { useI18n } from "../i18n";
import { useVault } from "../state/store";
import { formatCdCommand, getFileManagerLabel } from "../utils/platform";
import { resolvePreviewUrl } from "./ImmersiveStage";
import { CopyButton } from "./CopyButton";
import { Tooltip } from "./Tooltip";
import { TwoBeatButton } from "./TwoBeatButton";

interface Props {
  open: boolean;
  aboveStage: boolean;
  stackDepth?: number;
  backLabel?: string;
  onBack?: () => void;
  artifact: Artifact | null;
  service: ServiceWithLive | null;
  project: Project | null;
  terminal: TerminalApp;
  busyText?: string;
  routeOnline: boolean;
  freezing: boolean;
  hasOfflineCopy?: boolean;
  routeService?: ServiceWithLive | null;
  routeServiceBusy?: string;
  onEditService: (service: ServiceWithLive) => void;
  onClose: () => void;
  onPatchArtifact: (id: string, body: Partial<Artifact>) => void;
  onSyncArtifact: (id: string) => void;
  onFreezeArtifact: (id: string) => void;
  onHideArtifact: (art: Artifact) => void;
  onIgnoreArtifactDir: (art: Artifact) => void;
  onDeleteArtifact: (id: string) => void;
  onOpenArtifactStage: (id: string) => void;
  onRevealPath: (path: string) => void;
  onPatchServiceNotes: (id: string, notes: string) => void;
  onDeleteService: (id: string) => void;
  onLaunchService: (svc: ServiceWithLive) => void;
  onRestartService: (svc: ServiceWithLive) => void;
  onStopService: (svc: ServiceWithLive) => void;
  onOpenServiceStage: (svc: ServiceWithLive) => void;
}

export function DetailSheet({
  open,
  aboveStage,
  stackDepth = 0,
  backLabel,
  onBack,
  artifact,
  service,
  project,
  terminal,
  busyText,
  routeOnline, freezing, hasOfflineCopy, routeService, routeServiceBusy, onEditService,
  onClose,
  onPatchArtifact,
  onSyncArtifact,
  onFreezeArtifact,
  onHideArtifact,
  onIgnoreArtifactDir,
  onDeleteArtifact,
  onOpenArtifactStage,
  onRevealPath,
  onPatchServiceNotes,
  onDeleteService,
  onLaunchService,
  onRestartService,
  onStopService,
  onOpenServiceStage,
}: Props) {
  const { locale, t } = useI18n();
  const [title, setTitle] = useState("");
  const [version, setVersion] = useState("");
  const [stage, setStage] = useState<Artifact["stage"]>("iterating");
  const [hash, setHash] = useState("");
  const [desc, setDesc] = useState("");
  const [tags, setTags] = useState("");
  const [svcNotes, setSvcNotes] = useState("");

  const artifactRef = useRef(artifact);
  artifactRef.current = artifact;
  const artifactId = artifact?.id;

  useEffect(() => {
    const current = artifactRef.current;
    if (!current) return;
    setTitle(current.title);
    setVersion(current.version);
    setStage(current.stage);
    setHash(current.defaultHash || "");
    setDesc(current.description || "");
    setTags(current.tags.join(", "));
  }, [open, artifactId]);

  useEffect(() => {
    if (service) setSvcNotes(service.notes || "");
  }, [open, service?.id, service?.notes]);

  const commitArtifact = (override?: Partial<Artifact>) => {
    if (!artifact) return;
    const updates: Partial<Artifact> = {
      title: title.trim() || artifact.title,
      version: version.trim() || artifact.version,
      stage,
      defaultHash: hash.trim(),
      description: desc.trim(),
      tags: tags.split(/[,\uff0c]/).map((x) => x.trim()).filter(Boolean),
      ...override,
    };
    const changed = Object.entries(updates).filter(([key, next]) =>
      JSON.stringify(artifact[key as keyof Artifact]) !== JSON.stringify(next)
    );
    if (changed.length) onPatchArtifact(artifact.id, Object.fromEntries(changed));
  };

  const { previewOrigin, platform } = useVault();
  const fileManager = getFileManagerLabel(platform, locale);
  const fullVaultUrl = artifact ? resolvePreviewUrl(artifact.localUrl, previewOrigin) : "";
  const route = artifact?.kind === "route";
  const file = route ? artifact.sourcePath : artifact?.vaultPath || "";

  const depthRef = useRef(stackDepth);
  const backLabelRef = useRef(backLabel);
  if (open) {
    depthRef.current = stackDepth;
    backLabelRef.current = backLabel;
  }
  const activeDepth = open ? stackDepth : depthRef.current;
  const displayBackLabel = open ? backLabel : backLabelRef.current;
  const sheetZ = !aboveStage && activeDepth > 0 ? 100 + activeDepth * 10 : undefined;
  const backdropZ = !aboveStage && activeDepth > 0 ? 100 + activeDepth * 10 - 5 : undefined;

  return (
    <>
      <div
        className={`sheet-backdrop ${open && !aboveStage ? "open" : ""}${activeDepth > 0 ? " stacked" : ""}`}
        style={backdropZ !== undefined ? { zIndex: backdropZ } : undefined}
        onClick={activeDepth > 0 && onBack ? onBack : onClose}
      />
      <aside
        inert={!open}
        className={`sheet ${open ? "open" : ""} ${aboveStage ? "above-stage" : ""}`}
        style={sheetZ !== undefined ? { zIndex: sheetZ } : undefined}
        aria-label={t("detail.ariaLabel")}
      >
        {artifact ? (
          <>
            <div className="sheet-head">
              <div>
                <div style={{ fontWeight: 620, fontSize: 14.5 }}>
                  {route || artifact.kind === "snapshot" ? t("vault.kind.route") : t("vault.kind.html")}
                </div>
                <div style={{ fontSize: 12, color: "var(--muted)" }}>
                  {project?.name || artifact.projectId} · <span className="mono">{artifact.folder}</span>
                  {route
                    ? ` · ${routeOnline ? t("common.online") : t("common.offline")}`
                    : artifact.kind === "snapshot"
                    ? ` · ${t("detail.routeFrozenStatus")}`
                    : ""}
                </div>
              </div>
              <button type="button" className="icon-btn sm" onClick={onClose} aria-label={t("common.close")}>
                ×
              </button>
            </div>
            <div className="sheet-body">
              <div className="field">
                <label>{t("detail.name")}</label>
                <input
                  className="input"
                  value={title}
                  onChange={(e) => setTitle(e.target.value)}
                  onBlur={() => commitArtifact()}
                />
              </div>
              <div className="grid-2">
                <div className="field">
                  <label>{t("detail.version")}</label>
                  <input
                    className="input mono"
                    value={version}
                    onChange={(e) => setVersion(e.target.value)}
                    onBlur={() => commitArtifact()}
                  />
                </div>
                <div className="field">
                  <label>{t("detail.stage")}</label>
                  <select
                    className="select"
                    value={stage}
                    onChange={(e) => {
                      const next = e.target.value as Artifact["stage"];
                      setStage(next);
                      commitArtifact({ stage: next });
                    }}
                  >
                    <option value="explore">{t("detail.stage.explore")}</option>
                    <option value="iterating">{t("detail.stage.iterating")}</option>
                    <option value="final">{t("detail.stage.final")}</option>
                    <option value="archived">{t("detail.stage.archived")}</option>
                  </select>
                </div>
              </div>
              <div className="field">
                <label>{t("detail.defaultHash")}</label>
                <input
                  className="input mono"
                  value={hash}
                  onChange={(e) => setHash(e.target.value)}
                  onBlur={() => commitArtifact()}
                  placeholder="#ice"
                />
              </div>
              <div className="field">
                <label>{t("detail.description")}</label>
                <textarea
                  className="textarea"
                  value={desc}
                  onChange={(e) => setDesc(e.target.value)}
                  onBlur={() => commitArtifact()}
                />
              </div>
              <div className="field">
                <label>{t("detail.tags")}</label>
                <input
                  className="input"
                  value={tags}
                  onChange={(e) => setTags(e.target.value)}
                  onBlur={() => commitArtifact()}
                />
              </div>
              <div className="field">
                <label>
                  <span>{t("detail.localPreviewUrl")}</span>
                  <CopyButton text={fullVaultUrl} label={t("common.copy")} />
                </label>
                <div className="cmd-block" style={{ color: "var(--accent)" }}>
                  {fullVaultUrl}
                </div>
              </div>
              <div className="field">
                <label>
                  <span>{route ? t("detail.routeManifest") : t("detail.fileLocation")}</span>
                  <div style={{ display: "flex", gap: 4 }}>
                    <button
                      type="button"
                      className="btn sm ghost"
                      onClick={() => onRevealPath(file)}
                    >
                      {fileManager.reveal}
                    </button>
                    <CopyButton text={file} label={t("common.copy")} />
                  </div>
                </label>
                <div className="cmd-block">{file}</div>
              </div>
              {artifact.frozenFromRoute && <div className="field"><label>{t("detail.originalRoute")}</label><div className="cmd-block">{artifact.frozenFromRoute}</div></div>}
              {!!artifact.routeSourceFiles?.length && (
                <div className="field"><label>{t("detail.tempSourceFiles")}</label>
                  {artifact.routeSourceFiles.map((path) => <div className="cmd-block" key={path}>{path}</div>)}
                </div>
              )}
              {artifact.upwardRefs.length > 0 ? (
                <div className="step-card" style={{ borderColor: "var(--warn-ring)", background: "var(--warn-bg)" }}>
                  <div style={{ fontSize: 12, fontWeight: 580, color: "var(--warn)" }}>
                    {artifact.mode === "live" ? t("detail.upwardRefsLive") : t("detail.upwardRefsFrozen")}
                  </div>
                  <div className="mono" style={{ fontSize: 11.5 }}>
                    {artifact.upwardRefs.join(", ")}
                  </div>
                </div>
              ) : null}
              {route && hasOfflineCopy && (
                <div style={{ display: "flex", alignItems: "center", gap: 7, fontSize: 12, color: "var(--muted)" }}>
                  <span className="beacon frozen" />
                  <span>{t("detail.offlineBackedHint")}</span>
                </div>
              )}
            </div>
            <div className="sheet-foot">
              {route ? (
                <>
                  <div style={{ display: "flex", gap: 6, alignItems: "center" }}>
                    {routeService ? (
                      routeServiceBusy ? (
                        <span className="btn sm ghost">
                          <span className="spinner" />
                          {routeServiceBusy}
                        </span>
                      ) : routeService.status === "online" ? (
                        <TwoBeatButton
                          label={t("common.stop")}
                          armedLabel={t("common.confirmStop")}
                          className="btn sm ghost"
                          onConfirm={() => onStopService(routeService)}
                        />
                      ) : (
                        <button type="button" className="btn sm live-soft" onClick={() => onLaunchService(routeService)}>
                          {t("common.start")}
                        </button>
                      )
                    ) : null}
                  </div>
                  <div style={{ display: "flex", gap: 6 }}>
                    <button
                      type="button"
                      className="btn sm"
                      disabled={freezing || !routeOnline}
                      onClick={() => onFreezeArtifact(artifact.id)}
                    >
                      {freezing
                        ? <><span className="spinner" />{t("stage.freezing")}</>
                        : t(hasOfflineCopy ? "stage.updateOffline" : "stage.freezeSnapshot")}
                    </button>
                    {!aboveStage && (
                      <button type="button" className="btn sm primary" onClick={() => onOpenArtifactStage(artifact.id)}>
                        {t("common.open")}
                      </button>
                    )}
                  </div>
                </>
              ) : artifact.mode === "live" ? (
                <>
                  <div style={{ display: "flex", gap: 4 }}>
                    <button type="button" className="btn sm ghost" onClick={() => onHideArtifact(artifact)}>
                      {t("detail.hideItem")}
                    </button>
                    <button type="button" className="btn sm ghost" onClick={() => onIgnoreArtifactDir(artifact)}>
                      {t("detail.ignoreDir")}
                    </button>
                  </div>
                  <div style={{ display: "flex", gap: 6 }}>
                    <button type="button" className="btn sm" onClick={() => onFreezeArtifact(artifact.id)}>
                      {t("detail.saveSnapshot")}
                    </button>
                    {!aboveStage ? (
                      <button type="button" className="btn sm primary" onClick={() => onOpenArtifactStage(artifact.id)}>
                        {t("common.open")}
                      </button>
                    ) : null}
                  </div>
                </>
              ) : (
                <>
                  <div style={{ display: "flex", gap: 6, alignItems: "center" }}>
                    {artifact.kind !== "snapshot" ? (
                      <button type="button" className="btn sm ghost" onClick={() => onSyncArtifact(artifact.id)}>
                        {t("detail.syncNewVersion")}
                      </button>
                    ) : routeService ? (
                      routeServiceBusy ? (
                        <span className="btn sm ghost">
                          <span className="spinner" />
                          {routeServiceBusy}
                        </span>
                      ) : routeService.status === "online" ? (
                        <TwoBeatButton
                          label={t("common.stop")}
                          armedLabel={t("common.confirmStop")}
                          className="btn sm ghost"
                          onConfirm={() => onStopService(routeService)}
                        />
                      ) : (
                        <button type="button" className="btn sm live-soft" onClick={() => onLaunchService(routeService)}>
                          {t("common.start")}
                        </button>
                      )
                    ) : null}
                  </div>
                  <div style={{ display: "flex", gap: 6 }}>
                    <TwoBeatButton
                      label={t("common.remove")}
                      armedLabel={t("common.confirmRemove")}
                      onConfirm={() => onDeleteArtifact(artifact.id)}
                    />
                    {!aboveStage ? (
                      <button type="button" className="btn sm primary" onClick={() => onOpenArtifactStage(artifact.id)}>
                        {t("common.open")}
                      </button>
                    ) : null}
                  </div>
                </>
              )}
            </div>
          </>
        ) : service ? (
          <>
            <div className="sheet-head">
              <div className="sheet-head-lead">
                {displayBackLabel && (
                  <Tooltip label={t("common.backTo", { target: displayBackLabel })} side="bottom">
                    <button
                      type="button"
                      className="sheet-back-btn"
                      aria-label={t("common.backTo", { target: displayBackLabel })}
                      onClick={onBack}
                    >
                      <svg width="13.5" height="13.5" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                        <path d="M10 3.5 5.5 8l4.5 4.5" />
                      </svg>
                    </button>
                  </Tooltip>
                )}
                <div style={{ display: "flex", alignItems: "center", gap: 10, minWidth: 0 }}>
                  <span
                    className={`beacon ${
                      busyText
                        ? "busy"
                        : service.status === "online"
                        ? "live"
                        : service.status === "conflict"
                        ? "danger"
                        : ""
                    }`}
                  />
                  <div>
                    <div style={{ fontWeight: 620, fontSize: 14.5 }}>{service.name}</div>
                    <div style={{ fontSize: 12, color: "var(--muted)" }}>
                      {project?.name || service.projectId} · <span className="mono">:{service.port}</span> · {service.stack}
                    </div>
                  </div>
                </div>
              </div>
              <button type="button" className="icon-btn sm" onClick={onClose} aria-label={t("common.close")}>
                ×
              </button>
            </div>
            <div className="sheet-body">
              {service.status === "conflict" ? (
                <div className="step-card" style={{ borderColor: "var(--danger-ring)", background: "var(--danger-bg)" }}>
                  <div style={{ fontWeight: 580, color: "var(--danger)" }}>
                    {t("detail.serviceConflictTitle", { port: service.port })}
                  </div>
                  <div style={{ fontSize: 12, color: "var(--copy)" }}>
                    {t("detail.serviceConflictOwner", {
                      owner: service.conflictOwner ?? "",
                      pid: service.pid ?? "",
                    })}
                  </div>
                </div>
              ) : service.status === "online" ? (
                <div className="step-card">
                  <div style={{ display: "flex", justifyContent: "space-between", fontSize: 12.5 }}>
                    <span style={{ color: "var(--live)", fontWeight: 580 }}>{t("detail.serviceRunning")}</span>
                    <span className="mono" style={{ color: "var(--muted)" }}>
                      PID {service.pid} · {service.memoryMB}MB · {service.uptime}
                    </span>
                  </div>
                  <div style={{ fontSize: 12, color: "var(--muted)" }}>
                    {t("detail.detectedVia", { via: service.detectedVia ?? "" })}
                  </div>
                </div>
              ) : null}

              <div className="field">
                <label>
                  <span>{t("detail.workingDir")}</span>
                  <div style={{ display: "flex", gap: 4 }}>
                    <button type="button" className="btn sm ghost" onClick={() => onRevealPath(service.cwd)}>
                      {fileManager.short}
                    </button>
                    <CopyButton text={formatCdCommand(service.cwd, platform, terminal)} label={t("detail.copyCd")} />
                  </div>
                </label>
                <div className="cmd-block">{service.cwd}</div>
              </div>

              {service.extraPaths.length > 0 ? (
                <div className="field">
                  <label>{t("detail.entryUrls")}</label>
                  {service.extraPaths.map((ep) => {
                    const url = `http://${service.host}:${service.port}${ep}`;
                    return (
                      <div className="cmd-block" key={ep}>
                        <span style={{ color: "var(--accent)" }}>{url}</span>
                        <div style={{ display: "flex", gap: 4, flexShrink: 0 }}>
                          <CopyButton text={url} label={t("common.copy")} />
                          <button type="button" className="btn sm" onClick={() => onOpenServiceStage(service)}>
                            {t("common.open")}
                          </button>
                        </div>
                      </div>
                    );
                  })}
                </div>
              ) : null}

              <div className="field">
                <label>{t("detail.runbookSteps")}</label>
                {service.steps.map((st, idx) => (
                  <div className="step-card" key={idx}>
                    <div style={{ display: "flex", justifyContent: "space-between", fontSize: 12, fontWeight: 540 }}>
                      <span>
                        {idx + 1}. {st.title}
                      </span>
                      <CopyButton text={st.cmd} label={t("common.copy")} />
                    </div>
                    <div className="cmd-block">$ {st.cmd}</div>
                  </div>
                ))}
              </div>

              <div className="field">
                <label>{t("detail.notes")}</label>
                <textarea
                  className="textarea"
                  value={svcNotes}
                  onChange={(e) => setSvcNotes(e.target.value)}
                  onBlur={() => { if (svcNotes !== service.notes) onPatchServiceNotes(service.id, svcNotes); }}
                />
              </div>
            </div>
            <div className="sheet-foot">
              <TwoBeatButton
                label={t("common.remove")}
                armedLabel={t("common.confirmRemove")}
                className="btn sm ghost"
                onConfirm={() => onDeleteService(service.id)}
              />
              <div style={{ display: "flex", gap: 6 }}>
                <button className="btn sm" onClick={() => onEditService(service)}>{t("detail.editRecipe")}</button>
                {busyText ? (
                  <span className="btn sm ghost">
                    <span className="spinner" />
                    {busyText}
                  </span>
                ) : service.status === "online" ? (
                  <>
                    <button type="button" className="btn sm" onClick={() => onRestartService(service)}>
                      {t("common.restart")}
                    </button>
                    <TwoBeatButton label={t("common.stop")} armedLabel={t("common.confirmStop")} onConfirm={() => onStopService(service)} />
                  </>
                ) : service.status === "conflict" ? (
                  <span className="dot-pill">{t("stage.portConflict")}</span>
                ) : (
                  <button type="button" className="btn sm live-soft" onClick={() => onLaunchService(service)}>
                    {t("common.launchTerminal", { terminal })}
                  </button>
                )}
              </div>
            </div>
          </>
        ) : null}
      </aside>
    </>
  );
}
