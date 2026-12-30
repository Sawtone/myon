import { useEffect, useId, useLayoutEffect, useRef, useState, type JSX } from "react";
import type { Artifact, IgnoreRule, InspectPathResult, Project, WatchRoot } from "@myon/shared";
import { api } from "../api/client";
import { useAnimatedDialog } from "../hooks/useAnimatedDialog";
import { useI18n } from "../i18n";
import "../styles/import-hub.css";

export type ImportHubTab = "watch" | "import";

export interface ImportHubModalProps {
  open: boolean;
  initialTab: ImportHubTab;
  watchRoots: WatchRoot[];
  ignoreRules: IgnoreRule[];
  projects: Project[];
  defaultProjectId: string | null;
  defaultFolder: string | null;
  vaultDir: string;
  platform: string;
  onClose: () => void;
  onRootsChanged: () => Promise<void>;
  onImported: (artifact: Artifact) => void;
  onCreateProject: () => void;
  onWatchError: (msg: string) => void;
  onImportError: (msg: string) => void;
}

export function ImportHubModal(props: ImportHubModalProps): JSX.Element {
  const { open, onClose } = props;
  const { t } = useI18n();
  const dlgRef = useAnimatedDialog(open);
  const titleId = useId();
  const wasOpenRef = useRef(open);
  const [session, setSession] = useState(open ? 1 : 0);

  // Remount both drafts only on a rising edge. SSE snapshots and tab changes
  // keep their state, and the dialog keeps its contents during the exit animation.
  useLayoutEffect(() => {
    if (open && !wasOpenRef.current) setSession((id) => id + 1);
    wasOpenRef.current = open;
  }, [open]);

  return (
    <dialog
      ref={dlgRef}
      className="modal import-hub-modal"
      aria-labelledby={titleId}
      onClose={() => {
        // Release file references after the native close animation.
        if (!open) setSession(0);
      }}
      onCancel={(e) => {
        e.preventDefault();
        onClose();
      }}
      onClick={(e) => {
        if (e.target === dlgRef.current) onClose();
      }}
    >
      <div className="ih-head">
        <div>
          <h2 id={titleId}>{t("importHub.title")}</h2>
          <p>{t("importHub.subtitle")}</p>
        </div>
        <button type="button" className="icon-btn sm" onClick={onClose} aria-label={t("common.close")}>
          ×
        </button>
      </div>
      {session > 0 && <HubSession key={session} {...props} />}
    </dialog>
  );
}

function HubSession(props: ImportHubModalProps) {
  const { t } = useI18n();
  const id = useId();
  const [activeTab, setActiveTab] = useState(props.initialTab);
  const tabs = [
    { key: "watch", title: t("importHub.tabWatchTitle"), sub: t("importHub.tabWatchSub") },
    { key: "import", title: t("importHub.tabImportTitle"), sub: t("importHub.tabImportSub") },
  ] as const;

  return (
    <>
      <div className="ih-tabs" role="tablist" aria-label={t("importHub.title")}>
        {tabs.map(({ key, title, sub }) => (
          <button
            type="button"
            className="ih-tab"
            key={key}
            id={id + "-tab-" + key}
            role="tab"
            aria-selected={activeTab === key}
            aria-controls={id + "-panel-" + key}
            tabIndex={activeTab === key ? 0 : -1}
            onClick={() => setActiveTab(key)}
            onKeyDown={(e) => {
              if (!["ArrowLeft", "ArrowRight", "ArrowUp", "ArrowDown", "Home", "End"].includes(e.key)) return;
              e.preventDefault();
              let next: ImportHubTab = key === "watch" ? "import" : "watch";
              if (e.key === "Home") next = "watch";
              if (e.key === "End") next = "import";
              setActiveTab(next);
              document.getElementById(id + "-tab-" + next)?.focus();
            }}
          >
            <span className="ih-tab-title">
              {title}
              {key === "watch" && <span className="ih-tab-rec">{t("importHub.tabWatchBadge")}</span>}
            </span>
            <span className="ih-tab-sub">{sub}</span>
          </button>
        ))}
      </div>
      <div
        className="ih-panel"
        role="tabpanel"
        id={id + "-panel-watch"}
        aria-labelledby={id + "-tab-watch"}
        hidden={activeTab !== "watch"}
      >
        <WatchPanel {...props} />
      </div>
      <div
        className="ih-panel"
        role="tabpanel"
        id={id + "-panel-import"}
        aria-labelledby={id + "-tab-import"}
        hidden={activeTab !== "import"}
      >
        <ImportPanel {...props} active={activeTab === "import"} />
      </div>
    </>
  );
}

// Lock synchronously, including the interval before React disables the controls.
// Each session owns its locks, so a late response cannot affect a reopened hub.
function useBusyAction(open: boolean, onError: (message: string) => void) {
  const [busy, setBusy] = useState(false);
  const lock = useRef(false);

  useLayoutEffect(() => () => {
    lock.current = false;
  }, [open]);

  async function run(action: (current: () => boolean) => Promise<void>) {
    if (!open || lock.current) return;
    lock.current = true;
    setBusy(true);
    try {
      await action(() => lock.current);
    } catch (err) {
      if (lock.current) onError((err as Error).message);
    } finally {
      if (lock.current) {
        lock.current = false;
        setBusy(false);
      }
    }
  }

  return { busy, run };
}

function WatchPanel({
  open, watchRoots, ignoreRules, platform, onClose, onRootsChanged, onWatchError,
}: ImportHubModalProps) {
  const { t } = useI18n();
  const [newRootPath, setNewRootPath] = useState("");
  const { busy: watchBusy, run } = useBusyAction(open, onWatchError);

  function addRoot(fromFinder: boolean) {
    void run(async (current) => {
      let path = newRootPath.trim();
      if (fromFinder) {
        const picked = await api.pickNativePath("folder");
        if (!current() || picked.canceled || !picked.path) return;
        path = picked.path;
      }
      if (!path) return;
      await api.addWatchRoot({ path });
      if (!current()) return;
      if (!fromFinder) setNewRootPath("");
      await onRootsChanged();
    });
  }

  function changeRoot(change: () => Promise<unknown>) {
    void run(async (current) => {
      await change();
      if (current()) await onRootsChanged();
    });
  }

  return (
    <>
      <div className="modal-body">
        <form
          className="ih-add"
          onSubmit={(e) => {
            e.preventDefault();
            addRoot(false);
          }}
        >
          <input
            className="input mono"
            value={newRootPath}
            disabled={watchBusy}
            aria-label={t("watchRoots.addDir")}
            placeholder={platform === "win32" ? "C:\\Projects" : "~/Documents/Projects"}
            onChange={(e) => setNewRootPath(e.target.value)}
          />
          <button type="submit" className="btn sm primary" disabled={watchBusy || !newRootPath.trim()}>
            {t("importHub.addWatch")}
          </button>
          {platform === "darwin" && (
            <button type="button" className="btn sm" disabled={watchBusy} onClick={() => addRoot(true)}>
              {t("import.pickFolderFinder")}
            </button>
          )}
        </form>

        <section className="ih-root-list">
          <h3>{t("watchRoots.watchedDirs", {
            enabled: watchRoots.filter((r) => r.enabled).length,
            total: watchRoots.length,
          })}</h3>
          {watchRoots.length === 0 && <p className="ih-empty">{t("importHub.emptyRoots")}</p>}
          {watchRoots.map((r) => (
            <div className="ih-root-item" key={r.id}>
              <div className="ih-root-info">
                <strong title={r.label}>{r.label}</strong>
                <span className="mono" title={r.path}>{r.path}</span>
              </div>
              <button
                type="button"
                className={r.enabled ? "btn sm live-soft" : "btn sm ghost"}
                aria-pressed={r.enabled}
                disabled={watchBusy}
                onClick={() => changeRoot(() => api.patchWatchRoot(r.id, { enabled: !r.enabled }))}
              >
                {r.enabled ? t("importHub.rootSyncing") : t("importHub.rootPaused")}
              </button>
              <button
                type="button"
                className="btn sm ghost"
                disabled={watchBusy}
                onClick={() => changeRoot(() => api.deleteWatchRoot(r.id))}
              >
                {t("common.remove")}
              </button>
            </div>
          ))}
        </section>

        {ignoreRules.length > 0 && (
          <section className="ih-root-list">
            <h3>{t("watchRoots.ignoredItems", { count: ignoreRules.length })}</h3>
            {ignoreRules.map((rule) => (
              <div className="ih-root-item" key={rule.id}>
                <div className="ih-root-info">
                  <span className="mono" title={rule.path}>
                    [{rule.kind === "dir" ? t("watchRoots.kindDir") : t("watchRoots.kindFile")}] {rule.path}
                  </span>
                </div>
                <button
                  type="button"
                  className="btn sm ghost"
                  disabled={watchBusy}
                  onClick={() => changeRoot(() => api.deleteIgnoreRule(rule.id))}
                >
                  {t("watchRoots.restore")}
                </button>
              </div>
            ))}
          </section>
        )}
      </div>
      <div className="modal-foot">
        <button type="button" className="btn primary" onClick={onClose}>{t("common.done")}</button>
      </div>
    </>
  );
}

function ImportPanel({
  open, active, projects, defaultProjectId, defaultFolder, vaultDir, platform,
  onClose, onImported, onCreateProject, onImportError,
}: ImportHubModalProps & { active: boolean }) {
  const { t } = useI18n();
  const id = useId();
  const formRef = useRef<HTMLFormElement>(null);
  const fileRef = useRef<HTMLInputElement>(null);
  const selectionId = useRef(0);
  const { busy, run } = useBusyAction(open, onImportError);
  const [reading, setReading] = useState(false);
  const importBusy = busy || reading;
  const [dragover, setDragover] = useState(false);
  const [sourcePath, setSourcePath] = useState("");
  const pathHash = sourcePath.trim().match(/#.*$/)?.[0] || "";
  const [uploadedFiles, setUploadedFiles] = useState<File[]>([]);
  const [inspected, setInspected] = useState<InspectPathResult | null>(null);
  const [projectId, setProjectId] = useState(() =>
    projects.find((p) => p.id === defaultProjectId)?.id || projects[0]?.id || ""
  );
  const currentProject = projects.find((p) => p.id === projectId);
  const [folder, setFolder] = useState(defaultFolder || currentProject?.folders[0] || "snapshots");
  const [title, setTitle] = useState("");
  const [description, setDescription] = useState("");
  const [version, setVersion] = useState("v1.0");
  const [stage, setStage] = useState<Artifact["stage"]>("iterating");
  const [hash, setHash] = useState("");
  const [tags, setTags] = useState("");
  const [advOpen, setAdvOpen] = useState(false);

  useLayoutEffect(() => {
    // A first project may arrive after opening the empty state.
    if (open && !projectId && projects.length) {
      setProjectId(projects[0].id);
      setFolder(defaultFolder || projects[0].folders[0] || "snapshots");
    }
  }, [open, projectId, projects, defaultFolder]);

  useLayoutEffect(() => () => {
    selectionId.current++;
  }, [open]);

  useEffect(() => {
    if (!open || !active || !advOpen) return;
    const timer = window.setTimeout(() => {
      const form = formRef.current;
      form?.scrollTo({ top: form.scrollHeight, behavior: "smooth" });
    }, 280);
    return () => window.clearTimeout(timer);
  }, [open, active, advOpen]);

  function inspect(kind: "file" | "folder" | "manual") {
    if (importBusy) return;
    void run(async (current) => {
      let result: InspectPathResult;
      if (kind === "manual") {
        result = await api.inspectPath(sourcePath.trim());
      } else {
        const picked = await api.pickNativePath(kind);
        if (!current() || picked.canceled) return;
        if (picked.inspected) result = picked.inspected;
        else if (picked.path) result = await api.inspectPath(picked.path);
        else return;
      }
      if (!current()) return;
      setInspected(result);
      setSourcePath(result.sourcePath);
      setUploadedFiles([]);
      if (result.matchedProjectId) setProjectId(result.matchedProjectId);
      if (result.suggestedFolder) setFolder(result.suggestedFolder);
      setTitle(result.detectedTitle);
      setVersion(result.detectedVersion);
      if (kind === "manual" && pathHash) setHash(pathHash);
    });
  }

  async function handleBrowserFiles(files: File[]) {
    if (!open || busy || !files.length) return;
    // A new selection can supersede a slow read. Only its owner may finish it.
    const selection = ++selectionId.current;
    setReading(true);
    setUploadedFiles([]);
    try {
      if (files.length > 500) throw new Error(t("import.errMaxFiles"));
      let total = 0;
      for (const file of files) {
        if (file.size > 20 * 1024 * 1024) throw new Error(t("import.errMaxFileSize"));
        total += file.size;
        if (total > 50 * 1024 * 1024) throw new Error(t("import.errMaxTotalSize"));
      }
      const htmlFile = files.find((f) => /^index\.html?$/i.test(f.name)) || files.find((f) => /\.html?$/i.test(f.name));
      if (!htmlFile) throw new Error(t("import.errNoHtml"));

      const text = await htmlFile.text();
      if (selection !== selectionId.current) return;
      const titleMatch = text.match(/<title[^>]*>([\s\S]*?)<\/title>/i);
      const verMatch = htmlFile.name.match(/v?(\d+\.\d+(?:\.\d+)?)/i);
      setUploadedFiles(files);
      setInspected(null);
      setSourcePath("");
      setTitle(titleMatch?.[1].trim() || htmlFile.name.replace(/\.html?$/i, ""));
      if (verMatch) setVersion("v" + verMatch[1]);
    } catch (err) {
      if (selection === selectionId.current) onImportError((err as Error).message);
    } finally {
      if (selection === selectionId.current) setReading(false);
    }
  }

  function submit(e: React.FormEvent) {
    e.preventDefault();
    if (importBusy) return;
    void run(async (current) => {
      if (!currentProject) throw new Error(t("import.errSelectProject"));
      const path = sourcePath.trim();
      const metadata = {
        projectId, folder, title, description, version, stage,
        defaultHash: hash || pathHash,
      };
      const tagList = tags.split(/[,\uff0c]/).map((tag) => tag.trim()).filter(Boolean);
      let artifact: Artifact;
      if (uploadedFiles.length) {
        const formData = new FormData();
        for (const [field, value] of Object.entries(metadata)) formData.append(field, value);
        formData.append("tags", JSON.stringify(tagList));
        for (const file of uploadedFiles) {
          formData.append("files", file);
          formData.append("relPaths", file.webkitRelativePath || file.name);
        }
        artifact = (await api.uploadArtifactsFormData(formData)).artifact;
      } else if (path) {
        artifact = (await api.importPath({ sourcePath: path, ...metadata, tags: tagList })).artifact;
      } else {
        throw new Error(t("import.errNoSource"));
      }
      if (!current()) return;
      onImported(artifact);
      onClose();
    });
  }

  if (!projects.length) {
    return (
      <div className="modal-body">
        <div className="ih-empty">
          {t("importHub.noProjectHint")}
          <button type="button" className="btn primary" onClick={onCreateProject}>{t("nav.newProject")}</button>
        </div>
      </div>
    );
  }

  return (
    <>
      <form ref={formRef} id={id} className="modal-body" onSubmit={submit} aria-busy={importBusy}>
        <div
          className={dragover ? "dropzone dragover" : "dropzone"}
          onDragOver={(e) => {
            e.preventDefault();
            if (!busy) setDragover(true);
          }}
          onDragLeave={(e) => {
            if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setDragover(false);
          }}
          onDrop={(e) => {
            e.preventDefault();
            setDragover(false);
            void handleBrowserFiles(Array.from(e.dataTransfer.files));
          }}
        >
          <strong>{t("import.dropTitle")}</strong>
          <p>{t("import.dropSub", { vaultDir })}</p>
          <div className="ih-pickers">
            {platform === "darwin" && (
              <>
                <button type="button" className="btn sm" disabled={importBusy} onClick={() => inspect("file")}>
                  {t("import.pickHtmlFinder")}
                </button>
                <button type="button" className="btn sm" disabled={importBusy} onClick={() => inspect("folder")}>
                  {t("import.pickFolderFinder")}
                </button>
              </>
            )}
            <button type="button" className="btn sm ghost" disabled={busy} onClick={() => fileRef.current?.click()}>
              {t("import.browserUploadHtml")}
            </button>
            <input
              ref={fileRef}
              type="file"
              accept=".html,.htm"
              hidden
              disabled={busy}
              onChange={(e) => {
                const files = Array.from(e.currentTarget.files || []);
                e.currentTarget.value = "";
                void handleBrowserFiles(files);
              }}
            />
          </div>
        </div>

        <div className="field">
          <label htmlFor={id + "-path"}>{t("import.pastePathLabel")}</label>
          <div className="ih-path">
            <input
              id={id + "-path"}
              className="input mono"
              disabled={busy}
              value={sourcePath}
              onChange={(e) => {
                selectionId.current++;
                setReading(false);
                setUploadedFiles([]);
                setInspected(null);
                setSourcePath(e.target.value);
              }}
              placeholder={platform === "win32" ? "C:\\path\\to\\project\\demo-v1.html" : "/path/to/project/demo-v1.html"}
            />
            <button type="button" className="btn sm" disabled={importBusy || !sourcePath.trim()} onClick={() => inspect("manual")}>
              {t("import.inspect")}
            </button>
          </div>
        </div>

        {inspected ? (
          <div className="smart-summary" role="status">
            {t("import.inspectedSummary", {
              entry: inspected.entryFile,
              bundle: inspected.fileCount > 1
                ? t("import.bundleCount", { count: inspected.fileCount })
                : t("import.singleFile"),
              version: inspected.detectedVersion,
              upward: inspected.upwardRefs.length
                ? t(inspected.upwardRefs.length === 1 ? "import.upwardRefsFixedOne" : "import.upwardRefsFixed", {
                    count: inspected.upwardRefs.length,
                  })
                : "",
            })}
          </div>
        ) : uploadedFiles.length > 0 && (
          <div className="smart-summary" role="status">
            {t(uploadedFiles.length === 1 ? "import.uploadedReadyOne" : "import.uploadedReady", {
              count: uploadedFiles.length,
            })}
          </div>
        )}

        <fieldset className="ih-fields" disabled={importBusy}>
          <div className="grid-2">
            <div className="field">
              <label htmlFor={id + "-project"}>{t("import.project")}</label>
              <select
                id={id + "-project"}
                className="select"
                value={currentProject?.id || ""}
                onChange={(e) => {
                  setProjectId(e.target.value);
                  const project = projects.find((p) => p.id === e.target.value);
                  if (project?.folders[0]) setFolder(project.folders[0]);
                }}
              >
                {!currentProject && <option value="" disabled>{t("import.errSelectProject")}</option>}
                {projects.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
              </select>
            </div>
            <div className="field">
              <label htmlFor={id + "-folder"}>{t("import.folder")}</label>
              <input
                id={id + "-folder"}
                className="input mono"
                list={id + "-folders"}
                value={folder}
                onChange={(e) => setFolder(e.target.value)}
                required
              />
              <datalist id={id + "-folders"}>
                {currentProject?.folders.map((f) => <option key={f} value={f} />)}
              </datalist>
            </div>
          </div>
          <div className="field">
            <label htmlFor={id + "-title"}>{t("import.displayTitle")}</label>
            <input
              id={id + "-title"}
              className="input"
              value={title}
              onChange={(e) => setTitle(e.target.value)}
              placeholder={t("import.titlePlaceholder")}
              required
            />
          </div>
          <div className="field">
            <label htmlFor={id + "-description"}>{t("import.descLabel")}</label>
            <input
              id={id + "-description"}
              className="input"
              value={description}
              onChange={(e) => setDescription(e.target.value)}
              placeholder={t("import.descPlaceholder")}
            />
          </div>

          <div>
            <button
              type="button"
              className="btn sm ghost ih-more"
              aria-expanded={advOpen}
              aria-controls={id + "-options"}
              onClick={() => setAdvOpen((prev) => !prev)}
            >
              {advOpen ? t("import.lessOptions") : t("import.moreOptions")}
            </button>
            <div className={advOpen ? "accordion open" : "accordion"} id={id + "-options"} inert={!advOpen}>
              <div className="accordion-inner">
                <div className="grid-2 ih-options">
                  <div className="field">
                    <label htmlFor={id + "-version"}>{t("import.version")}</label>
                    <input id={id + "-version"} className="input mono" value={version} onChange={(e) => setVersion(e.target.value)} />
                  </div>
                  <div className="field">
                    <label htmlFor={id + "-stage"}>{t("detail.stage")}</label>
                    <select
                      id={id + "-stage"}
                      className="select"
                      value={stage}
                      onChange={(e) => setStage(e.target.value as Artifact["stage"])}
                    >
                      <option value="explore">{t("detail.stage.explore")}</option>
                      <option value="iterating">{t("detail.stage.iterating")}</option>
                      <option value="final">{t("detail.stage.final")}</option>
                      <option value="archived">{t("detail.stage.archived")}</option>
                    </select>
                  </div>
                  <div className="field">
                    <label htmlFor={id + "-hash"}>{t("import.defaultHash")}</label>
                    <input id={id + "-hash"} className="input mono" value={hash} onChange={(e) => setHash(e.target.value)} placeholder="#ice" />
                  </div>
                  <div className="field">
                    <label htmlFor={id + "-tags"}>{t("detail.tags")}</label>
                    <input id={id + "-tags"} className="input" value={tags} onChange={(e) => setTags(e.target.value)} placeholder={t("import.tagsPlaceholder")} />
                  </div>
                </div>
              </div>
            </div>
          </div>
        </fieldset>
      </form>
      <div className="modal-foot">
        <button type="button" className="btn ghost" onClick={onClose}>{t("common.cancel")}</button>
        <button type="submit" className="btn primary" form={id} disabled={importBusy}>
          {importBusy ? t("import.processing") : t("import.submit")}
        </button>
      </div>
    </>
  );
}
