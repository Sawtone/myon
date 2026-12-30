import { useEffect, useId, useMemo, useRef, useState } from "react";
import type { Artifact, Project, ServiceWithLive } from "@myon/shared";
import { useAnimatedDialog } from "../hooks/useAnimatedDialog";
import { useI18n } from "../i18n";
import { useVault } from "../state/store";
import { formatShortcut } from "../utils/platform";
import { ProjectMark } from "./ProjectIcon";
import "../styles/command-palette.css";

/* -------- Toast Feedback Stack -------- */
export interface ToastItem {
  id: number;
  tone?: "default" | "success" | "error";
  title: string;
  sub?: string;
  command?: string;
  duration?: number;
  actionLabel?: string;
  onAction?: () => void;
}

function ToastCard({ item, onDismiss }: { item: ToastItem; onDismiss: (id: number) => void }) {
  const { t } = useI18n();
  const [paused, setPaused] = useState(false);

  useEffect(() => {
    const duration = item.duration ?? 4200;
    if (duration <= 0 || paused) return;
    const timer = window.setTimeout(() => onDismiss(item.id), duration);
    return () => window.clearTimeout(timer);
  }, [item.id, item.duration, paused, onDismiss]);

  const compact = !item.sub && !item.command && !(item.actionLabel && item.onAction);

  return (
    <div
      className={`toast show ${compact ? "is-compact" : ""} ${item.tone ? `tone-${item.tone}` : ""}`.trim()}
      onMouseEnter={() => setPaused(true)}
      onMouseLeave={() => setPaused(false)}
    >
      <div className="toast-head">
        <div className="toast-title-wrap">
          {item.tone === "success" ? (
            <svg className="toast-ico success" width="14" height="14" viewBox="0 0 16 16" fill="none" aria-hidden="true">
              <circle cx="8" cy="8" r="6.25" stroke="currentColor" strokeWidth="1.45" />
              <path d="M5.4 8.2l1.8 1.8 3.5-3.8" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" />
            </svg>
          ) : item.tone === "error" ? (
            <span className="beacon danger" aria-hidden="true" />
          ) : null}
          <span className="toast-title">{item.title}</span>
        </div>
        <button type="button" className="icon-btn sm" onClick={() => onDismiss(item.id)} aria-label={t("common.close")}>
          ×
        </button>
      </div>
      {item.sub ? <div className="toast-sub">{item.sub}</div> : null}
      {item.command ? (
        <div className="toast-cmd mono" title={item.command}>
          <span className="toast-cmd-prompt" aria-hidden="true">$</span>
          <span className="toast-cmd-text">{item.command}</span>
        </div>
      ) : null}
      {item.actionLabel && item.onAction ? (
        <div className="toast-actions">
          <button
            type="button"
            className="btn sm primary"
            onClick={() => {
              item.onAction?.();
              onDismiss(item.id);
            }}
          >
            {item.actionLabel}
          </button>
        </div>
      ) : null}
    </div>
  );
}

export function ToastStack({
  toasts,
  onDismiss,
}: {
  toasts: ToastItem[];
  onDismiss: (id: number) => void;
}) {
  return (
    <div className="toast-stack" aria-live="polite">
      {toasts.map((t) => (
        <ToastCard key={t.id} item={t} onDismiss={onDismiss} />
      ))}
    </div>
  );
}

/* -------- New Folder Modal -------- */
export function NewFolderModal({
  open,
  projects,
  defaultProjectId,
  onClose,
  onCreate,
}: {
  open: boolean;
  projects: Project[];
  defaultProjectId: string | null;
  onClose: () => void;
  onCreate: (projectId: string, name: string) => Promise<void>;
}) {
  const { t } = useI18n();
  const dlgRef = useAnimatedDialog(open);
  const [projId, setProjId] = useState("");
  const [name, setName] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const wasOpenRef = useRef(false);
  const defaultsRef = useRef({ defaultProjectId, projects });
  defaultsRef.current = { defaultProjectId, projects };

  useEffect(() => {
    const wasOpen = wasOpenRef.current;
    wasOpenRef.current = open;
    if (open && !wasOpen) {
      const { defaultProjectId: dp, projects: projs } = defaultsRef.current;
      setProjId(dp || projs[0]?.id || "");
      setName("");
      setError("");
      setBusy(false);
    }
  }, [open]);

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (busy || !projId || !name.trim()) return;
    setBusy(true);
    setError("");
    try {
      await onCreate(projId, name.trim());
      onClose();
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <dialog
      ref={dlgRef}
      className="modal"
      style={{ width: "min(380px, 90vw)" }}
      onCancel={(e) => {
        e.preventDefault();
        onClose();
      }}
      onClick={(e) => {
        if (e.target === dlgRef.current) onClose();
      }}
    >
      <div className="modal-head">
        <strong style={{ fontSize: 15 }}>{t("modals.newFolder.title")}</strong>
        <button type="button" className="icon-btn sm" onClick={onClose} aria-label={t("common.close")}>
          ×
        </button>
      </div>
      <form className="modal-body" onSubmit={submit}>
        <div className="field">
          <label>{t("modals.project")}</label>
          <select className="select" value={projId} onChange={(e) => setProjId(e.target.value)}>
            {projects.map((p) => (
              <option key={p.id} value={p.id}>
                {p.name}
              </option>
            ))}
          </select>
        </div>
        <div className="field">
          <label>{t("modals.newFolder.name")}</label>
          <input
            className="input mono"
            value={name}
            onChange={(e) => setName(e.target.value)}
            placeholder={t("modals.newFolder.placeholder")}
            required
          />
        </div>
        {error && <span role="alert" style={{ color: "var(--danger)", fontSize: 12.5 }}>{error}</span>}
        <div className="modal-foot" style={{ margin: "6px -20px -18px" }}>
          <button type="button" className="btn ghost" onClick={onClose}>
            {t("common.cancel")}
          </button>
          <button type="submit" className="btn primary" disabled={busy}>
            {t("common.create")}
          </button>
        </div>
      </form>
    </dialog>
  );
}

/* -------- New Project Modal -------- */
export function NewProjectModal({
  open,
  onClose,
  onCreate,
}: {
  open: boolean;
  onClose: () => void;
  onCreate: (name: string, repo: string, desc: string) => Promise<void>;
}) {
  const { t } = useI18n();
  const dlgRef = useAnimatedDialog(open);
  const [name, setName] = useState("");
  const [repo, setRepo] = useState("");
  const [desc, setDesc] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [nameErr, setNameErr] = useState("");
  const nameRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (open) {
      setName("");
      setRepo("");
      setDesc("");
      setError("");
      setNameErr("");
      setBusy(false);
    }
  }, [open]);

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (busy) return;
    if (!name.trim()) {
      setNameErr(t("modals.validation.projectNameRequired"));
      nameRef.current?.focus();
      return;
    }
    setBusy(true);
    setError("");
    setNameErr("");
    try {
      await onCreate(name.trim(), repo.trim(), desc.trim());
      onClose();
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <dialog
      ref={dlgRef}
      className="modal"
      style={{ width: "min(420px, 92vw)" }}
      onCancel={(e) => {
        e.preventDefault();
        onClose();
      }}
      onClick={(e) => {
        if (e.target === dlgRef.current) onClose();
      }}
    >
      <div className="modal-head">
        <strong style={{ fontSize: 15 }}>{t("nav.newProject")}</strong>
        <button type="button" className="icon-btn sm" onClick={onClose} aria-label={t("common.close")}>
          ×
        </button>
      </div>
      <form className="modal-body" noValidate onSubmit={submit}>
        <div className="field">
          <label>{t("project.name")}</label>
          <input
            ref={nameRef}
            className={`input${nameErr ? " is-invalid" : ""}`}
            aria-invalid={Boolean(nameErr)}
            value={name}
            onChange={(e) => {
              setName(e.target.value);
              if (nameErr) setNameErr("");
            }}
            placeholder={t("modals.newProject.namePlaceholder")}
          />
          {nameErr && <span className="field-error" role="alert">{nameErr}</span>}
        </div>
        <div className="field">
          <label>{t("modals.newProject.repoLabel")}</label>
          <input className="input mono" value={repo} onChange={(e) => setRepo(e.target.value)} placeholder="/path/to/project" />
        </div>
        <div className="field">
          <label>{t("modals.newProject.descLabel")}</label>
          <input className="input" value={desc} onChange={(e) => setDesc(e.target.value)} placeholder={t("modals.newProject.descPlaceholder")} />
        </div>
        {error && <span role="alert" style={{ color: "var(--danger)", fontSize: 12.5 }}>{error}</span>}
        <div className="modal-foot" style={{ margin: "6px -20px -18px" }}>
          <button type="button" className="btn ghost" onClick={onClose}>
            {t("common.cancel")}
          </button>
          <button type="submit" className="btn primary" disabled={busy}>
            {t("common.create")}
          </button>
        </div>
      </form>
    </dialog>
  );
}

/* -------- New Service Modal -------- */
export function NewServiceModal({
  open,
  projects,
  defaultProjectId,
  edit,
  initialPort,
  onClose,
  onCreate,
}: {
  open: boolean;
  projects: Project[];
  defaultProjectId: string | null;
  edit?: ServiceWithLive;
  initialPort?: number;
  onClose: () => void;
  onCreate: (body: {
    projectId: string;
    name: string;
    port: number;
    path: string;
    stack: string;
    cwd: string;
    steps: { title: string; cmd: string }[];
  }) => Promise<void>;
}) {
  const { t } = useI18n();
  const defaultStack = t("modals.newService.defaultStack");
  const dlgRef = useAnimatedDialog(open);
  const [projId, setProjId] = useState("");
  const [name, setName] = useState("");
  const [port, setPort] = useState("");
  const [entryPath, setEntryPath] = useState("/");
  const [stack, setStack] = useState(defaultStack);
  const [cwd, setCwd] = useState("");
  const [cmds, setCmds] = useState("");
  const [error, setError] = useState("");
  const [fieldErrs, setFieldErrs] = useState<Partial<Record<"name" | "port" | "cwd" | "cmds", string>>>({});
  const nameRef = useRef<HTMLInputElement>(null);
  const portRef = useRef<HTMLInputElement>(null);
  const cwdRef = useRef<HTMLInputElement>(null);
  const cmdsRef = useRef<HTMLTextAreaElement>(null);

  const clearFieldErr = (key: "name" | "port" | "cwd" | "cmds") => {
    setFieldErrs((prev) => (prev[key] ? { ...prev, [key]: undefined } : prev));
  };

  useEffect(() => {
    if (open) {
      const pid = defaultProjectId || projects[0]?.id || "";
      const p = projects.find((x) => x.id === pid);
      setProjId(pid);
      setError("");
      setFieldErrs({});
      setName(edit?.name ?? "");
      setPort(String(edit?.port ?? initialPort ?? ""));
      setEntryPath(edit?.path ?? "/");
      setStack(edit?.stack ?? defaultStack);
      setCwd(edit?.cwd ?? p?.repo ?? "");
      setCmds(edit?.steps.map((s) => s.cmd).join("\n") ?? "");
    }
  }, [open, defaultProjectId, edit, initialPort, defaultStack]);

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    const portNum = Number.parseInt(port, 10);
    const steps = cmds
      .split("\n")
      .map((s) => s.trim())
      .filter(Boolean)
      .map((cmd, idx) => ({ title: edit?.steps[idx]?.title ?? t("modals.newService.defaultStepTitle", { index: idx + 1 }), cmd }));
    const nextErrs: Partial<Record<"name" | "port" | "cwd" | "cmds", string>> = {};
    if (!name.trim()) nextErrs.name = t("modals.validation.serviceNameRequired");
    if (!Number.isInteger(portNum) || portNum < 1 || portNum > 65535) nextErrs.port = t("modals.validation.portInvalid");
    if (!cwd.trim()) nextErrs.cwd = t("modals.validation.cwdRequired");
    if (!steps.length) nextErrs.cmds = t("modals.validation.commandsRequired");
    if (!projId || Object.keys(nextErrs).length) {
      setFieldErrs(nextErrs);
      if (nextErrs.name) nameRef.current?.focus();
      else if (nextErrs.port) portRef.current?.focus();
      else if (nextErrs.cwd) cwdRef.current?.focus();
      else if (nextErrs.cmds) cmdsRef.current?.focus();
      return;
    }
    setError("");
    setFieldErrs({});
    try {
      await onCreate({
        projectId: projId, name: name.trim(), port: portNum, path: entryPath.trim() || "/",
        stack: stack.trim() || defaultStack, cwd: cwd.trim(), steps,
      });
      onClose();
    } catch (err) {
      setError((err as Error).message);
    }
  };

  return (
    <dialog
      ref={dlgRef}
      className="modal"
      onCancel={(e) => {
        e.preventDefault();
        onClose();
      }}
      onClick={(e) => {
        if (e.target === dlgRef.current) onClose();
      }}
    >
      <div className="modal-head">
        <strong style={{ fontSize: 15 }}>{edit ? t("modals.newService.editTitle") : t("modals.newService.addTitle")}</strong>
        <button type="button" className="icon-btn sm" onClick={onClose} aria-label={t("common.close")}>
          ×
        </button>
      </div>
      <form className="modal-body" noValidate onSubmit={submit}>
        <div className="grid-2">
          <div className="field">
            <label>{t("modals.project")}</label>
            <select className="select" value={projId} disabled={!!edit || !!initialPort} onChange={(e) => {
              setProjId(e.target.value);
              const nextRepo = projects.find((p) => p.id === e.target.value)?.repo || "";
              setCwd(nextRepo);
              if (nextRepo) clearFieldErr("cwd");
            }}>
              {projects.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.name}
                </option>
              ))}
            </select>
          </div>
          <div className="field">
            <label>{t("modals.newService.name")}</label>
            <input
              ref={nameRef}
              className={`input${fieldErrs.name ? " is-invalid" : ""}`}
              aria-invalid={Boolean(fieldErrs.name)}
              value={name}
              onChange={(e) => {
                setName(e.target.value);
                clearFieldErr("name");
              }}
              placeholder={t("modals.newService.namePlaceholder")}
            />
            {fieldErrs.name && <span className="field-error" role="alert">{fieldErrs.name}</span>}
          </div>
        </div>
        <div className="grid-2">
          <div className="field">
            <label>{t("modals.newService.port")}</label>
            <input
              ref={portRef}
              className={`input mono${fieldErrs.port ? " is-invalid" : ""}`}
              aria-invalid={Boolean(fieldErrs.port)}
              type="number"
              min={1}
              max={65535}
              value={port}
              onChange={(e) => {
                setPort(e.target.value);
                clearFieldErr("port");
              }}
              placeholder="4351"
            />
            {fieldErrs.port && <span className="field-error" role="alert">{fieldErrs.port}</span>}
          </div>
          <div className="field">
            <label>{t("modals.newService.entryPath")}</label>
            <input className="input mono" value={entryPath} onChange={(e) => setEntryPath(e.target.value)} placeholder="/zh-cn/" />
          </div>
        </div>
        <div className="grid-2">
          <div className="field">
            <label>{t("modals.newService.stack")}</label>
            <input className="input" value={stack} onChange={(e) => setStack(e.target.value)} placeholder="Vite · Node" />
          </div>
          <div className="field">
            <label>{t("detail.workingDir")}</label>
            <input
              ref={cwdRef}
              className={`input mono${fieldErrs.cwd ? " is-invalid" : ""}`}
              aria-invalid={Boolean(fieldErrs.cwd)}
              value={cwd}
              onChange={(e) => {
                setCwd(e.target.value);
                clearFieldErr("cwd");
              }}
            />
            {fieldErrs.cwd && <span className="field-error" role="alert">{fieldErrs.cwd}</span>}
          </div>
        </div>
        <div className="field">
          <label>{t("modals.newService.commands")}</label>
          <textarea
            ref={cmdsRef}
            className={`textarea mono${fieldErrs.cmds ? " is-invalid" : ""}`}
            aria-invalid={Boolean(fieldErrs.cmds)}
            value={cmds}
            onChange={(e) => {
              setCmds(e.target.value);
              clearFieldErr("cmds");
            }}
            placeholder="pnpm dev --port 4351"
          />
          {fieldErrs.cmds && <span className="field-error" role="alert">{fieldErrs.cmds}</span>}
        </div>
        {error && <span className="field-error" role="alert">{error}</span>}
        <div className="modal-foot" style={{ margin: "6px -20px -18px" }}>
          <button type="button" className="btn ghost" onClick={onClose}>
            {t("common.cancel")}
          </button>
          <button type="submit" className="btn primary">
            {t("common.save")}
          </button>
        </div>
      </form>
    </dialog>
  );
}

/* -------- Command Palette -------- */
interface PaletteItem {
  key: string;
  content: React.ReactNode;
  run: () => void;
}

function paletteArtifacts(artifacts: Artifact[], projects: Map<string, Project>, query: string) {
  const newestFirst = (a: Artifact, b: Artifact) => Date.parse(b.updatedAt) - Date.parse(a.updatedAt);
  if (!query) {
    const recent = new Map<string, Artifact>();
    for (const a of artifacts) {
      if (a.stage === "archived") continue;
      const key = a.seriesKey || a.id;
      const previous = recent.get(key);
      if (!previous || newestFirst(a, previous) < 0) recent.set(key, a);
    }
    return [...recent.values()].sort(newestFirst).slice(0, 5);
  }

  // Prefer exact and prefix matches, then break ties by title and recency.
  const score = (value: string) => {
    const field = value.toLowerCase();
    if (field === query) return 3;
    if (field.startsWith(query)) return 2;
    return field.includes(query) ? 1 : 0;
  };
  return artifacts
    .map((a) => {
      const fields = [a.version, a.fileName, ...a.tags, a.defaultHash, a.folder, projects.get(a.projectId)?.name ?? ""];
      const title = score(a.title);
      let rank = Math.max(title, ...fields.map(score));
      if (!rank && query.includes(" ") && [a.title, ...fields].join(" ").toLowerCase().includes(query)) rank = 1;
      return { a, rank, title };
    })
    .filter(({ rank }) => rank > 0)
    .sort((x, y) => y.rank - x.rank || y.title - x.title || newestFirst(x.a, y.a))
    .slice(0, 8)
    .map(({ a }) => a);
}

export function CommandPalette({
  open,
  artifacts,
  services,
  theme,
  onClose,
  onOpenArtifact,
  onInspectService,
  onImport,
  onNewService,
  onToggleTheme,
  onOpenRadar,
  onOpenWatchRoots,
}: {
  open: boolean;
  artifacts: Artifact[];
  services: ServiceWithLive[];
  theme: "light" | "dark";
  onClose: () => void;
  onOpenArtifact: (id: string) => void;
  onInspectService: (id: string) => void;
  onImport: () => void;
  onNewService: () => void;
  onToggleTheme: () => void;
  onOpenRadar?: () => void;
  onOpenWatchRoots?: () => void;
}) {
  const { t } = useI18n();
  const { platform, projects } = useVault();
  const dlgRef = useAnimatedDialog(open);
  const inputRef = useRef<HTMLInputElement>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const listId = useId();
  const [query, setQuery] = useState("");
  const [selectedKey, setSelectedKey] = useState("");
  const q = query.trim().toLowerCase();

  const changeQuery = (value: string) => {
    setQuery(value);
    setSelectedKey("");
    if (listRef.current) listRef.current.scrollTop = 0;
  };

  useEffect(() => {
    if (!open) return;
    changeQuery("");
    inputRef.current?.focus();
  }, [open]);

  const projectById = useMemo(() => new Map(projects.map((p) => [p.id, p])), [projects]);
  const results = useMemo(() => paletteArtifacts(artifacts, projectById, q), [artifacts, projectById, q]);

  const groups = useMemo(() => {
    const match = (value: string) => !q || value.toLowerCase().includes(q);
    const out: { title: string; items: PaletteItem[] }[] = [];

    const artItems = results.map((a) => ({
      key: `artifact-${a.id}`,
      run: () => onOpenArtifact(a.id),
      content: (
        <>
          <ProjectMark project={projectById.get(a.projectId)} fallbackName={a.projectId} />
          <span className="cmd-item-body">
            <span className="cmd-item-title">{a.title}</span>
            {a.folder && <span className="cmd-item-sub mono">{a.folder}</span>}
          </span>
          <span className="cmd-item-meta">
            {(a.kind === "route" || a.kind === "snapshot") && <span className="cmd-route">{t("vault.kind.route")}</span>}
            {a.stage === "final" && <span className="cmd-badge cmd-final">{t("vault.filter.final")}</span>}
            {a.stage === "archived" && <span className="cmd-badge">{t("vault.filter.archived")}</span>}
            {a.version && <span className="cmd-badge cmd-version mono">{a.version}</span>}
          </span>
        </>
      ),
    }));
    if (artItems.length) out.push({ title: q ? t("cmd.group.results") : t("cmd.group.recent"), items: artItems });

    const statuses = {
      online: { label: t("common.online"), tone: "live" },
      conflict: { label: t("cmd.status.conflict"), tone: "danger" },
      offline: { label: t("cmd.status.stopped"), tone: "" },
    };
    const svcItems = services
      .filter((s) => {
        const project = projectById.get(s.projectId);
        return match(`${s.name} :${s.port}${s.path} ${s.stack} ${statuses[s.status].label} ${project?.name ?? ""}`);
      })
      .sort((a, b) => Number(a.status === "offline") - Number(b.status === "offline"))
      .slice(0, 5)
      .map((s) => {
        const { tone, label } = statuses[s.status];
        return {
          key: `service-${s.id}`,
          run: () => onInspectService(s.id),
          content: (
            <>
              <span className="cmd-status-ico" aria-hidden="true">
                <span className={`beacon ${tone}`} />
              </span>
              <span className="cmd-item-body">
                <span className="cmd-item-title">{s.name}</span>
                <span className="cmd-badge cmd-port mono">:{s.port}</span>
                {s.path && s.path !== "/" && <span className="cmd-item-sub mono">{s.path}</span>}
              </span>
              <span className={`cmd-status ${tone}`}>{label}</span>
            </>
          ),
        };
      });
    if (svcItems.length) out.push({ title: t("cmd.group.services"), items: svcItems });

    const importShortcut = formatShortcut(platform, { meta: true, key: "I" });
    const actions = [
      {
        key: "watch-roots",
        label: t("cmd.action.watchRoots"),
        shortcut: importShortcut,
        icon: <path d="M2 4.5A1.5 1.5 0 0 1 3.5 3h3l1.4 1.6h4.6A1.5 1.5 0 0 1 14 6.1v5.4a1.5 1.5 0 0 1-1.5 1.5h-9A1.5 1.5 0 0 1 2 11.5zM8 7v3.6M6.2 8.8h3.6" />,
        run: onOpenWatchRoots,
      },
      {
        key: "radar",
        label: t("cmd.action.openRadar"),
        hint: t("cmd.hint.radar"),
        icon: <path d="M1 8h3.5L7 2l3 12 2-6h3" />,
        run: onOpenRadar,
      },
      {
        key: "import",
        label: t("import.title"),
        shortcut: onOpenWatchRoots ? undefined : importShortcut,
        icon: <path d="M8 2v8m-3-3 3 3 3-3M2 10v2.5A1.5 1.5 0 0 0 3.5 14h9a1.5 1.5 0 0 0 1.5-1.5V10" />,
        run: onImport,
      },
      {
        key: "new-service",
        label: t("cmd.action.newService"),
        hint: t("cmd.hint.service"),
        icon: <path d="M3 3.5 7.5 8 3 12.5M8.5 12.5H14" />,
        run: onNewService,
      },
      {
        key: "theme",
        label: theme === "light" ? t("cmd.action.switchDark") : t("cmd.action.switchLight"),
        shortcut: formatShortcut(platform, { meta: true, shift: true, key: "L" }),
        icon: theme === "light" ? (
          <path d="M14 8.3a6 6 0 1 1-6.3-6.3A4.5 4.5 0 0 0 14 8.3Z" />
        ) : (
          <>
            <circle cx="8" cy="8" r="3" />
            <path d="M8 1v1.5M8 13.5V15M1 8h1.5M13.5 8H15M3 3l1 1m8 8 1 1M3 13l1-1m8-8 1-1" />
          </>
        ),
        run: onToggleTheme,
      },
    ];
    const actItems: PaletteItem[] = [];
    for (const { key, label, icon, hint, shortcut, run } of actions) {
      if (!run || !match(`${label} ${hint ?? shortcut ?? ""}`)) continue;
      actItems.push({
        key,
        run,
        content: (
          <>
            <span className="cmd-act-ico" aria-hidden="true">
              <svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.55" strokeLinecap="round" strokeLinejoin="round">
                {icon}
              </svg>
            </span>
            <span className="cmd-item-title">{label}</span>
            {shortcut && <kbd className="kbd">{shortcut}</kbd>}
            {hint && <span className="cmd-hint">{hint}</span>}
          </>
        ),
      });
    }
    if (actItems.length) out.push({ title: t("cmd.group.actions"), items: actItems });

    return out;
  }, [
    q, results, projectById, services, theme, platform, t, onOpenArtifact, onInspectService,
    onImport, onNewService, onToggleTheme, onOpenRadar, onOpenWatchRoots,
  ]);

  const items = groups.flatMap((group) => group.items);
  const activeIndex = Math.max(0, items.findIndex((item) => item.key === selectedKey));
  const optionId = (index: number) => `${listId}-option-${index}`;

  const runItem = (item: PaletteItem) => {
    if (!open) return;
    onClose();
    item.run();
  };

  const onKeyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (e.nativeEvent.isComposing || e.nativeEvent.keyCode === 229 || !items.length) return;
    const last = items.length - 1;
    let next: number;
    switch (e.key) {
      case "ArrowDown": next = Math.min(last, activeIndex + 1); break;
      case "ArrowUp": next = Math.max(0, activeIndex - 1); break;
      case "Home": next = 0; break;
      case "End": next = last; break;
      case "Enter":
        e.preventDefault();
        runItem(items[activeIndex]);
        return;
      default: return;
    }
    e.preventDefault();
    setSelectedKey(items[next].key);
    document.getElementById(optionId(next))?.scrollIntoView({ block: "nearest" });
  };

  let cursor = 0;
  return (
    <dialog
      ref={dlgRef}
      className="cmd-modal cmd-v2"
      aria-label={t("cmd.ariaLabel")}
      onCancel={(e) => {
        e.preventDefault();
        onClose();
      }}
      onClick={(e) => {
        if (e.target === dlgRef.current) onClose();
      }}
    >
      <div className="cmd-input-row">
        <svg width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="var(--muted)" strokeWidth="1.5" strokeLinecap="round" aria-hidden="true">
          <circle cx="7.2" cy="7.2" r="4.8" />
          <path d="M11 11l3 3" />
        </svg>
        <input
          ref={inputRef}
          className="cmd-input"
          role="combobox"
          aria-label={t("cmd.ariaLabel")}
          aria-autocomplete="list"
          aria-expanded={open}
          aria-controls={listId}
          aria-activedescendant={items.length ? optionId(activeIndex) : undefined}
          value={query}
          onChange={(e) => changeQuery(e.target.value)}
          onKeyDown={onKeyDown}
          placeholder={t("cmd.placeholder")}
          autoComplete="off"
          spellCheck={false}
        />
        {query && (
          <button
            type="button"
            className="cmd-clear"
            aria-label={t("vault.color.clickToClear")}
            onMouseDown={(e) => e.preventDefault()}
            onClick={() => {
              changeQuery("");
              inputRef.current?.focus();
            }}
          >
            ×
          </button>
        )}
        <kbd className="kbd">ESC</kbd>
      </div>
      <div ref={listRef} className="cmd-list" id={listId} role="listbox" aria-label={t("cmd.ariaLabel")}>
        {groups.map((group) => (
          <div key={group.title} role="group" aria-label={group.title}>
            <div className="cmd-group" aria-hidden="true">{group.title}</div>
            {group.items.map((item) => {
              const index = cursor++;
              const selected = index === activeIndex;
              return (
                <button
                  key={item.key}
                  id={optionId(index)}
                  type="button"
                  role="option"
                  aria-selected={selected}
                  tabIndex={-1}
                  className={`cmd-item${selected ? " selected" : ""}`}
                  onMouseMove={() => setSelectedKey(item.key)}
                  onMouseDown={(e) => e.preventDefault()}
                  onClick={() => runItem(item)}
                >
                  {item.content}
                </button>
              );
            })}
          </div>
        ))}
      </div>
      {!items.length && <div className="cmd-empty" role="status">{t("cmd.empty")}</div>}
      <div className="cmd-foot">
        <span><kbd>↑↓</kbd>{t("cmd.footer.navigate")}</span>
        <span><kbd>↵</kbd>{t("cmd.footer.open")}</span>
        <span><kbd>ESC</kbd>{t("cmd.footer.close")}</span>
      </div>
    </dialog>
  );
}
