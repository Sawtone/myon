import { useEffect, useRef, useState } from "react";
import type { Project, ServiceWithLive, UnmanagedPort } from "@myon/shared";
import { api } from "../api/client";
import { useI18n } from "../i18n";
import { formatCdCommand, getFileManagerLabel } from "../utils/platform";
import { CopyButton } from "./CopyButton";
import { PortRow, ServiceRow, type ServiceActions } from "./ServicesView";
import { Tooltip } from "./Tooltip";
import {
  PROJECT_ICON_LIST,
  PROJECT_THEMES,
  ProjectIconGlyph,
  resolveProjectIcon,
  type ProjectIconId,
  type ProjectThemePreset,
} from "./ProjectIcon";

interface Props {
  open: boolean;
  covered?: boolean;
  stackDepth?: number;
  backLabel?: string;
  onBack?: () => void;
  project: Project;
  services: ServiceWithLive[];
  ports: UnmanagedPort[];
  actions: ServiceActions;
  onClose: () => void;
  onAdd: () => void;
  onError: (message: string) => void;
}

function useProjectField({ project, open, onError }: Props, key: "name" | "description" | "repo") {
  const saved = project[key];
  const [value, setValue] = useState(saved);
  // A telemetry update or an edit to another field must not reset the current draft.
  useEffect(() => setValue(saved), [project.id, saved, open]);

  const onBlur = async () => {
    const next = value.trim();
    setValue(next);
    if (saved === next) return;
    try {
      await api.patchProject(project.id, { [key]: next });
    } catch (error) {
      setValue((current) => (current === next ? saved : current));
      onError((error as Error).message);
    }
  };
  return {
    value,
    onBlur,
    onChange: (e: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement>) => setValue(e.target.value),
  };
}

export function ProjectDetailSheet(props: Props) {
  const { locale, t } = useI18n();
  const { open, covered = false, stackDepth = 0, backLabel, onBack, project, services, ports, actions, onClose, onAdd, onError } = props;
  const name = useProjectField(props, "name");
  const description = useProjectField(props, "description");
  const repo = useProjectField(props, "repo");
  const active = ports.filter((p) => p.matchedProjectId === project.id);
  const currentIcon = resolveProjectIcon(project);

  const [pickerOpen, setPickerOpen] = useState(false);
  const pickerWrapRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) setPickerOpen(false);
  }, [open]);

  useEffect(() => {
    if (!pickerOpen) return;
    const onDown = (e: MouseEvent) => {
      if (!pickerWrapRef.current?.contains(e.target as Node)) setPickerOpen(false);
    };
    const onKey = (e: KeyboardEvent) => {
      if (document.querySelector("dialog[open]:not([data-closing])")) return;
      if (e.key === "Escape") {
        e.preventDefault();
        e.stopPropagation();
        e.stopImmediatePropagation();
        setPickerOpen(false);
      }
    };
    document.addEventListener("mousedown", onDown);
    document.addEventListener("keydown", onKey, true);
    return () => {
      document.removeEventListener("mousedown", onDown);
      document.removeEventListener("keydown", onKey, true);
    };
  }, [pickerOpen]);

  const pickIcon = async (icon: ProjectIconId) => {
    try {
      await api.patchProject(project.id, { icon });
    } catch (error) {
      onError((error as Error).message);
    }
  };

  const pickTheme = async (theme: ProjectThemePreset) => {
    try {
      await api.patchProject(project.id, {
        color: theme.color,
        tintLight: theme.tintLight,
        tintDark: theme.tintDark,
        glow: theme.glow,
      });
    } catch (error) {
      onError((error as Error).message);
    }
  };

  const depthRef = useRef(stackDepth);
  const backLabelRef = useRef(backLabel);
  if (open) {
    depthRef.current = stackDepth;
    backLabelRef.current = backLabel;
  }
  const activeDepth = open ? stackDepth : depthRef.current;
  const displayBackLabel = open ? backLabel : backLabelRef.current;
  const sheetZ = activeDepth > 0 ? 100 + activeDepth * 10 : undefined;
  const backdropZ = activeDepth > 0 ? 100 + activeDepth * 10 - 5 : undefined;

  return (
    <>
      <div
        className={`sheet-backdrop ${open ? "open" : ""}${activeDepth > 0 ? " stacked" : ""}`}
        style={backdropZ !== undefined ? { zIndex: backdropZ } : undefined}
        onClick={activeDepth > 0 && onBack ? onBack : onClose}
      />
      <aside
        className={"sheet " + (open ? "open" : "")}
        style={sheetZ !== undefined ? { zIndex: sheetZ } : undefined}
        inert={!open || covered}
        aria-label={t("project.title")}
      >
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
            <strong>{t("project.title")}</strong>
          </div>
          <button className="icon-btn sm" aria-label={t("project.closeAria")} onClick={onClose}>
            ×
          </button>
        </div>
        {open && (
          <div className="sheet-body">
            <div className="field">
              <label htmlFor="project-name">{t("project.name")}</label>
              <div className="proj-name-row" ref={pickerWrapRef}>
                <button
                  type="button"
                  className={`proj-icon-trigger ${pickerOpen ? "open" : ""}`}
                  style={{ "--proj-color": project.color } as React.CSSProperties}
                  title={t("project.changeIconColorTitle")}
                  aria-label={t("project.changeIconColorAria")}
                  aria-expanded={pickerOpen}
                  onClick={() => setPickerOpen((o) => !o)}
                >
                  <ProjectIconGlyph icon={currentIcon} name={project.name} size={16} />
                </button>
                <input id="project-name" className="input" maxLength={60} {...name} />

                {pickerOpen ? (
                  <div className="proj-icon-popover" role="dialog" aria-label={t("project.pickerDialogAria")}>
                    <div className="proj-pop-sec">
                      <span className="proj-pop-label">{t("project.color")}</span>
                      <div className="proj-theme-row" role="group" aria-label={t("project.colorGroupAria")}>
                        {PROJECT_THEMES.map((theme) => {
                          const selected = project.color.toLowerCase() === theme.color.toLowerCase();
                          const themeLabel = t(theme.labelKey);
                          return (
                            <Tooltip key={theme.id} label={themeLabel} side="top">
                              <button
                                type="button"
                                className={`proj-theme-swatch ${selected ? "selected" : ""}`}
                                aria-label={themeLabel}
                                aria-pressed={selected}
                                onClick={() => void pickTheme(theme)}
                              >
                                <span style={{ background: theme.color }} />
                              </button>
                            </Tooltip>
                          );
                        })}
                      </div>
                    </div>
                    <div className="proj-pop-sec">
                      <span className="proj-pop-label">{t("project.icon")}</span>
                      <div className="proj-icon-grid" role="group" aria-label={t("project.iconGroupAria")}>
                        {PROJECT_ICON_LIST.map((it) => {
                          const selected = currentIcon === it.id;
                          const iconLabel = t(it.labelKey);
                          return (
                            <Tooltip key={it.id} label={iconLabel} side="top">
                              <button
                                type="button"
                                className={`proj-icon-opt ${selected ? "selected" : ""}`}
                                style={{ "--proj-color": project.color } as React.CSSProperties}
                                aria-label={iconLabel}
                                aria-pressed={selected}
                                onClick={() => {
                                  void pickIcon(it.id);
                                  setPickerOpen(false);
                                }}
                              >
                                <ProjectIconGlyph icon={it.id} name={project.name} size={14} />
                              </button>
                            </Tooltip>
                          );
                        })}
                      </div>
                    </div>
                  </div>
                ) : null}
              </div>
            </div>

            <div className="field">
              <label htmlFor="project-description">{t("project.description")}</label>
              <textarea id="project-description" className="textarea" {...description} />
            </div>
            <div className="field">
              <label htmlFor="project-repo">
                {t("project.repoPath")}
                {project.repo && (
                  <span>
                    <button
                      className="btn sm ghost"
                      onClick={() => void api.revealInFinder(project.repo).catch((err) => onError(err.message))}
                    >
                      {getFileManagerLabel(actions.platform, locale).short}
                    </button>
                    <CopyButton text={formatCdCommand(project.repo, actions.platform, actions.terminal)} label={t("detail.copyCd")} />
                  </span>
                )}
              </label>
              <input id="project-repo" className="input mono" {...repo} />
            </div>
            <div className="port-line">
              <strong>{t("project.launchRecipes")}</strong>
              <button className="btn sm" onClick={onAdd}>
                {t("project.addRecipe")}
              </button>
            </div>
            {services.map((s) => (
              <ServiceRow key={s.id} service={s} actions={actions} />
            ))}
            {active.length > 0 && <strong>{t("project.unmanagedPorts")}</strong>}
            {active.map((p) => (
              <PortRow key={p.id} port={p} actions={actions} />
            ))}
          </div>
        )}
      </aside>
    </>
  );
}
