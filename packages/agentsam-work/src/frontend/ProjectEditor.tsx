import { useCallback, useEffect, useRef, useState, type ChangeEvent } from "react";
import { FileText, Plus, X } from "lucide-react";
import { WORK_PROJECT_STATUSES, WORK_PROJECT_TYPE_MANIFEST, DEFAULT_WORK_PROJECT_TYPE, workProjectTypeDef, defaultWorkProjectPhase, type WorkProject, type WorkProjectInput, type WorkProjectResource, type WorkProjectStatus, type WorkArtifact } from "../contracts/index";
import { Drawer, ErrorLine, Field, useAction } from "./shared";

const LABEL: Record<string, string> = {
  proposed: "Proposed",
  active: "Active",
  on_hold: "On hold",
  closed: "Closed",
};
export const projectStatusLabel = (status: string) => LABEL[status] ?? status;

export function ProjectEditor({
  project,
  onSave,
  onClose,
  coverImages = [],
  mediaLibraryHref,
  onRefreshAssets,
}: {
  project: WorkProject | null;
  coverImages?: WorkArtifact[];
  mediaLibraryHref?: string;
  onRefreshAssets?: () => Promise<unknown> | void;
  onSave: (input: WorkProjectInput & { name: string }) => Promise<void>;
  onClose: () => void;
}) {
  const [name, setName] = useState(project?.name ?? "");
  const [description, setDescription] = useState(project?.description ?? "");
  const [progress, setProgress] = useState(project?.progress ?? 0);
  const [coverImageUrl, setCoverImageUrl] = useState(project?.coverImageUrl ?? "");
  const [type, setType] = useState(project?.projectType ?? DEFAULT_WORK_PROJECT_TYPE);
  const [status, setStatus] = useState<WorkProjectStatus>(project?.status ?? "proposed");
  const [phase, setPhase] = useState(project?.phase ?? defaultWorkProjectPhase(project?.projectType ?? DEFAULT_WORK_PROJECT_TYPE));
  const [details, setDetails] = useState<Record<string, string>>(
    Object.fromEntries(Object.entries(project?.details ?? {}).map(([k, v]) => [k, v == null ? "" : String(v)])),
  );
  const [resources, setResources] = useState<WorkProjectResource[]>(project?.resources ?? []);
  const typeDef = workProjectTypeDef(type);
  const [objective, setObjective] = useState(project?.objective ?? "");
  const { busy, error, run } = useAction();

  return (
    <Drawer
      title={project ? "Edit project" : "New project"}
      onClose={onClose}
      footer={
        <button
          type="button"
          className="aw-btn aw-btn--primary"
          disabled={busy}
          onClick={() =>
            void run(async () => {
              if (!name.trim()) throw new Error("Project name is required");
              await onSave({
                name: name.trim(),
                description: description.trim(),
                projectType: type,
                phase,
                status,
                resources: resources.filter((r) => r.provider.trim() && r.resourceType.trim() && r.resourceId.trim()),
                details: Object.fromEntries(typeDef.fields.map((f) => [f.key, (details[f.key] ?? "").trim() || null])),
                coverImageUrl: coverImageUrl.trim() || null,
                ...(project ? { progress } : {}),
                objective: objective.trim(),
              });
              onClose();
            })
          }
        >
          {project ? "Save" : "Create project"}
        </button>
      }
    >
      <ErrorLine message={error} />
      <Field label="Name" full>
        <input className="aw-input" value={name} onChange={(e) => setName(e.target.value)} autoFocus />
      </Field>
      <Field label="Current objective" full>
        <input className="aw-input" value={objective} onChange={(e) => setObjective(e.target.value)} placeholder="What should happen next?" />
      </Field>
          <Field label="Cover image" full>
            <div className="aw-project-cover-field">
              <input className="aw-input" type="url" placeholder="Existing Media Library or hosted image URL"
                aria-label="Project cover image URL" value={coverImageUrl}
                onChange={(event) => setCoverImageUrl(event.target.value)}/>
              {coverImageUrl ? <img src={coverImageUrl} alt="Project cover preview" onError={(event) => { event.currentTarget.style.display = "none"; }} /> : null}
              <div className="aw-project-cover-tools">
                {mediaLibraryHref ? <a href={mediaLibraryHref} target="_blank" rel="noreferrer">Upload in Media Library</a> : null}
                {onRefreshAssets ? <button type="button" onClick={() => void onRefreshAssets()}>Refresh library</button> : null}
                {coverImageUrl ? <button type="button" onClick={() => setCoverImageUrl("")}>Remove image</button> : null}
              </div>
              {coverImages.length ? <div className="aw-project-cover-options" role="group" aria-label="Choose a cover from Media Library">
                {coverImages.filter((item) => item.kind === "image" && item.preview).slice(0, 12).map((item) => (
                  <button key={item.id} type="button" data-active={coverImageUrl === item.preview}
                    aria-label={"Use " + item.name + " as project cover"} aria-pressed={coverImageUrl === item.preview}
                    onClick={() => setCoverImageUrl(item.preview || "")}>
                    <img src={item.preview || ""} alt=""/><span>{item.name}</span>
                  </button>
                ))}
              </div> : null}
              <small>Choose an existing image, or upload one in Media Library and refresh this list. The project stores the selected asset reference; it does not create a duplicate media file.</small>
            </div>
          </Field>
      {project ? (
        <div className="aw-progress-control">
          <label htmlFor="aw-project-progress">Perceived completion <strong>{progress}%</strong></label>
          <input id="aw-project-progress" type="range" min={0} max={100} step={5} value={progress} onChange={(e) => setProgress(Number(e.target.value))} />
          <small>Your estimate, independent of completed tickets.</small>
        </div>
      ) : null}
      <details className="aw-project-more" open={Boolean(project)}>
        <summary>More project details</summary>
        <div className="aw-project-more__fields">
          <Field label="Description" full>
            <textarea className="aw-textarea" style={{ minHeight: 80 }} value={description} onChange={(e) => setDescription(e.target.value)} />
          </Field>
          <div className="aw-grid2">
        <Field label="Type">
          <select className="aw-select" value={type} onChange={(e) => { setType(e.target.value); setPhase(defaultWorkProjectPhase(e.target.value)); }}>
            {WORK_PROJECT_TYPE_MANIFEST.map((t) => <option key={t.id} value={t.id}>{t.label}</option>)}
          </select>
        </Field>
        <Field label="Phase">
          <select className="aw-select" value={phase} onChange={(e) => setPhase(e.target.value)}>
            {typeDef.phases.map((p) => <option key={p.id} value={p.id}>{p.label}</option>)}
          </select>
        </Field>
        <Field label="Status">
          <select className="aw-select" value={status} onChange={(e) => setStatus(e.target.value as WorkProjectStatus)}>
            {WORK_PROJECT_STATUSES.map((s) => <option key={s} value={s}>{projectStatusLabel(s)}</option>)}
          </select>
        </Field>
        {typeDef.fields.map((f) => (
          <Field key={f.key} label={f.label}>
            <input className="aw-input" type={f.kind === "date" ? "date" : f.kind === "number" ? "number" : f.kind === "url" ? "url" : "text"}
              value={details[f.key] ?? ""} placeholder={f.placeholder}
              onChange={(e) => setDetails((cur) => ({ ...cur, [f.key]: e.target.value }))} />
          </Field>
        ))}
          </div>
        <div className="aw-project-resources" role="group" aria-label="Linked resources">
          <span className="aw-project-resources__title">Linked resources</span>
          {resources.map((r, i) => (
            <div className="aw-grid2" key={i}>
              <input className="aw-input" aria-label="Provider" placeholder="provider (cloudflare, github…)" value={r.provider}
                onChange={(e) => setResources((cur) => cur.map((x, j) => (j === i ? { ...x, provider: e.target.value } : x)))} />
              <input className="aw-input" aria-label="Resource type" placeholder="type (worker, d1_database, repo…)" value={r.resourceType}
                onChange={(e) => setResources((cur) => cur.map((x, j) => (j === i ? { ...x, resourceType: e.target.value } : x)))} />
              <input className="aw-input" aria-label="Resource id" placeholder="id" value={r.resourceId}
                onChange={(e) => setResources((cur) => cur.map((x, j) => (j === i ? { ...x, resourceId: e.target.value } : x)))} />
              <button type="button" className="aw-btn" aria-label="Remove resource" onClick={() => setResources((cur) => cur.filter((_, j) => j !== i))}><X size={14} /></button>
            </div>
          ))}
          <button type="button" className="aw-btn" onClick={() => setResources((cur) => [...cur, { provider: "", resourceType: "", resourceId: "" }])}><Plus size={14} /> Link a resource</button>
        </div>
        </div>
      </details>
    </Drawer>
  );
}

export function ProjectDeleteDialog({
  project,
  onArchive,
  onDelete,
  onClose,
  intent = "both",
}: {
  project: WorkProject;
  onArchive?: () => Promise<void>;
  onDelete?: () => Promise<void>;
  onClose: () => void;
  intent?: "archive" | "delete" | "both";
}) {
  const { busy, error, run } = useAction();
  const archiveOnly = intent === "archive";
  const deleteOnly = intent === "delete";
  return (
    <Drawer title={archiveOnly ? `Archive “${project.name}”` : deleteOnly ? `Delete “${project.name}”` : `Remove “${project.name}”`} onClose={onClose}>
      <ErrorLine message={error} />
      <p style={{ margin: 0, fontSize: 13, lineHeight: 1.55 }}>
        {archiveOnly
          ? "Archiving hides this project but keeps its tickets, events and files. You can restore it later."
          : deleteOnly
            ? "Deleting permanently removes this project. Its tickets remain but lose their project link, and its calendar events are unlinked."
            : "Archiving hides the project but keeps its tickets and events, and you can restore it any time. Deleting is permanent; its tickets stay but lose their project link, and its calendar events are unlinked."}
      </p>
      <div className="aw-actions">
        {!deleteOnly && onArchive && project.status !== "closed" ? (
          <button type="button" className="aw-btn aw-btn--primary" disabled={busy} onClick={() => void run(async () => { await onArchive(); onClose(); })}>Archive project</button>
        ) : null}
        {!archiveOnly && onDelete ? (
          <button type="button" className="aw-btn aw-btn--danger" disabled={busy} onClick={() => void run(async () => { await onDelete(); onClose(); })}>Delete permanently</button>
        ) : null}
        <button type="button" className="aw-btn" onClick={onClose}>Cancel</button>
      </div>
    </Drawer>
  );
}


const MAX_PROJECT_CONTEXT_FILES = 20;

function formatProjectContextFileSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

export function ProjectCreateDialog({
  onSave,
  onClose,
}: {
  onSave: (input: WorkProjectInput & { name: string }, files: File[]) => Promise<void>;
  onClose: () => void;
}) {
  const [name, setName] = useState("");
  const [goal, setGoal] = useState("");
  const [contextFiles, setContextFiles] = useState<File[]>([]);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const { busy, error, run } = useAction();

  const closeDialog = useCallback(() => {
    if (busy) return;
    setContextFiles([]);
    onClose();
  }, [busy, onClose]);

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") void closeDialog();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [closeDialog]);

  async function addSelectedFiles(event: ChangeEvent<HTMLInputElement>) {
    const files = Array.from(event.currentTarget.files ?? []);
    event.currentTarget.value = "";
    if (!files.length) return;
    await run(async () => {
      if (contextFiles.length + files.length > MAX_PROJECT_CONTEXT_FILES) {
        throw new Error(`A project can include up to ${MAX_PROJECT_CONTEXT_FILES} context files.`);
      }
      if (files.some((file) => !file.size || file.size > 20 * 1024 * 1024)) {
        throw new Error("Each project context file must be 20 MB or smaller.");
      }
      if ([...contextFiles, ...files].reduce((sum, file) => sum + file.size, 0) > 40 * 1024 * 1024) {
        throw new Error("Project context uploads must total 40 MB or less.");
      }
      setContextFiles((current) => [...current, ...files]);
    });
  }

  function removeSelectedFile(file: File) {
    setContextFiles((current) => current.filter((item) => item !== file));
  }

  return (
    <div className="aw-create-project-backdrop" onMouseDown={(event) => event.target === event.currentTarget && void closeDialog()}>
      <section className="aw-create-project-dialog" role="dialog" aria-modal="true" aria-labelledby="aw-create-project-title">
        <header className="aw-create-project-dialog__head">
          <h2 id="aw-create-project-title">Create a project</h2>
          <button type="button" className="aw-icon-btn" aria-label="Close" disabled={busy} onClick={() => void closeDialog()}><X size={17}/></button>
        </header>
        <form
          className="aw-create-project-dialog__form"
          onSubmit={(event) => {
            event.preventDefault();
            void run(async () => {
              if (!name.trim()) throw new Error("Project name is required");
              await onSave({
                name: name.trim(),
                objective: goal.trim() || null,
                status: "proposed",
              }, contextFiles);
              setContextFiles([]);
              onClose();
            });
          }}
        >
          <label className="aw-create-project-field">
            <span>What are you working on?</span>
            <input
              autoFocus
              value={name}
              onChange={(event) => setName(event.target.value)}
              placeholder="Name your project"
              aria-label="Project name"
            />
          </label>
          <label className="aw-create-project-field">
            <span>What are you trying to achieve?</span>
            <textarea
              rows={3}
              value={goal}
              onChange={(event) => setGoal(event.target.value)}
              placeholder="Describe your project, goals, subject, etc..."
              aria-label="Project objective"
            />
          </label>
          <div className="aw-create-project-context">
            <strong>Context <span>optional</span></strong>
            <button
              type="button"
              className="aw-create-project-context__toggle"
              onClick={() => fileInputRef.current?.click()}
              disabled={busy || contextFiles.length >= MAX_PROJECT_CONTEXT_FILES}
            >
              <Plus size={14}/> Add context
            </button>
            <input
              ref={fileInputRef}
              type="file"
              multiple
              hidden
              onChange={(event) => void addSelectedFiles(event)}
              aria-label="Choose project context files"
            />
          </div>
          {contextFiles.length ? (
            <div className="aw-create-project-context-list" aria-label="Selected project context files">
              {contextFiles.map((file, index) => (
                <div className="aw-create-project-context-file" key={file.name + ":" + file.size + ":" + file.lastModified + ":" + index}>
                  <FileText size={15} aria-hidden="true"/>
                  <span className="aw-create-project-context-file__name" title={file.name}>
                    <strong>{file.name}</strong>
                    <small>{formatProjectContextFileSize(file.size)}</small>
                  </span>
                  <button
                    type="button"
                    className="aw-icon-btn"
                    aria-label={`Remove ${file.name}`}
                    disabled={busy}
                    onClick={() => removeSelectedFile(file)}
                  ><X size={14}/></button>
                </div>
              ))}
            </div>
          ) : null}
          {error ? <p className="aw-create-project-error" role="alert">{error}</p> : null}
          <footer className="aw-create-project-dialog__foot">
            <button type="button" className="aw-create-project-cancel" disabled={busy} onClick={() => void closeDialog()}>Cancel</button>
            <button type="submit" className="aw-create-project-submit" disabled={busy || !name.trim()}>
              {busy ? "Creating…" : "Create project"}
            </button>
          </footer>
        </form>
      </section>
    </div>
  );
}
