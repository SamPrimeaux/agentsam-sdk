import { useEffect, useRef, useState, type ReactNode } from "react";
import type { SettingsHost, SettingsPlugin, SettingsPluginTool } from "../contracts/index";

type Lifecycle = {
  onRemove?: () => void;
  onDownload?: () => void;
  onUploadVersion?: (file: File) => void;
  onDelete?: () => void;
};

const AUTH_LABELS: Record<string, string> = {
  oauth: "OAuth", oauth_via_iam: "OAuth", none: "None", bridge: "Bridge key",
  bearer_secret: "Bearer token", api_key_secret: "API key", workers_binding: "Workers binding",
};
const authLabel = (value: string) => AUTH_LABELS[value] || value || "None";

export function Modal({ title, description, onClose, children }: { title: string; description?: string; onClose: () => void; children: ReactNode }) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const previous = document.activeElement as HTMLElement | null;
    ref.current?.focus();
    const onKey = (event: KeyboardEvent) => { if (event.key === "Escape") onClose(); };
    window.addEventListener("keydown", onKey);
    return () => { window.removeEventListener("keydown", onKey); previous?.focus?.(); };
  }, [onClose]);
  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/55 p-4" onMouseDown={event => { if (event.target === event.currentTarget) onClose(); }}>
      <div ref={ref} tabIndex={-1} role="dialog" aria-modal="true" aria-label={title}
        className="flex max-h-[85vh] w-full max-w-[460px] flex-col rounded-2xl border border-border bg-popover p-5 shadow-2xl outline-none">
        <h3 className="text-[15px] font-semibold tracking-[-0.02em]">{title}</h3>
        {description ? <p className="mt-1 text-[12px] leading-5 text-muted-foreground">{description}</p> : null}
        <div className="mt-4 min-h-0 flex-1 overflow-y-auto">{children}</div>
      </div>
    </div>
  );
}

const fieldClass = "w-full rounded-lg border border-border bg-background px-3 py-2 text-[12px] outline-none focus:ring-2 focus:ring-foreground/25";
const secondaryButton = "inline-flex h-9 items-center justify-center rounded-full border border-border px-4 text-[12px] font-medium hover:bg-muted/50 disabled:opacity-40";
const primaryButton = "inline-flex h-9 items-center justify-center rounded-full bg-foreground px-4 text-[12px] font-semibold text-background disabled:opacity-40";

function EditTextModal({ title, description, label, initial, maxLength, multiline, required, busy, onSave, onClose }: {
  title: string; description?: string; label: string; initial: string; maxLength: number; multiline?: boolean; required?: boolean;
  busy: boolean; onSave: (value: string | null) => void; onClose: () => void;
}) {
  const [value, setValue] = useState(initial);
  const trimmed = value.trim();
  return (
    <Modal title={title} description={description} onClose={onClose}>
      <form className="space-y-4" onSubmit={event => { event.preventDefault(); if (!required || trimmed) onSave(trimmed || null); }}>
        <label className="block space-y-1.5">
          <span className="text-[11px] font-medium">{label}</span>
          {multiline
            ? <textarea autoFocus className={fieldClass + " min-h-[96px] resize-y"} value={value} maxLength={maxLength} onChange={event => setValue(event.target.value)}/>
            : <input autoFocus className={fieldClass} value={value} maxLength={maxLength} onChange={event => setValue(event.target.value)}/>}
          <span className="block text-right text-[10px] text-muted-foreground">{value.length}/{maxLength}</span>
        </label>
        <div className="flex justify-end gap-2">
          <button type="button" className={secondaryButton} onClick={onClose}>Cancel</button>
          <button type="submit" className={primaryButton} disabled={busy || (required && !trimmed)}>Save</button>
        </div>
      </form>
    </Modal>
  );
}

const ICON_TYPES = ["image/png", "image/jpeg", "image/webp"];
const ICON_MAX_BYTES = 512 * 1024;
const ICON_MIN_PX = 128;

/** Checks a picked image before upload; returns a short message when it cannot be used. */
async function iconProblem(file: File): Promise<string> {
  if (!ICON_TYPES.includes(file.type)) return "Use a PNG, JPEG or WebP image.";
  if (file.size > ICON_MAX_BYTES) return "Image must be 512 KB or smaller.";
  const url = URL.createObjectURL(file);
  try {
    const size = await new Promise<{ w: number; h: number }>((resolve, reject) => {
      const image = new Image();
      image.onload = () => resolve({ w: image.naturalWidth, h: image.naturalHeight });
      image.onerror = () => reject(new Error("decode"));
      image.src = url;
    });
    return Math.min(size.w, size.h) < ICON_MIN_PX ? `Image should be at least ${ICON_MIN_PX} x ${ICON_MIN_PX} px.` : "";
  } catch { return "That file could not be read as an image."; }
  finally { URL.revokeObjectURL(url); }
}

/** A clean "+" tile: click to choose or drag an image in. No URLs, ever. */
export function IconDropzone({ file, currentUrl, label, onFile, disabled }: {
  file: File | null; currentUrl?: string | null; label: string; onFile: (file: File | null) => void; disabled?: boolean;
}) {
  const [over, setOver] = useState(false);
  const [problem, setProblem] = useState("");
  const [preview, setPreview] = useState<string | null>(null);
  const input = useRef<HTMLInputElement>(null);
  useEffect(() => {
    if (!file) { setPreview(null); return; }
    const url = URL.createObjectURL(file);
    setPreview(url);
    return () => URL.revokeObjectURL(url);
  }, [file]);
  async function accept(candidate: File | undefined) {
    if (!candidate) return;
    const message = await iconProblem(candidate);
    setProblem(message);
    if (!message) onFile(candidate);
  }
  const shown = preview || currentUrl || null;
  return (
    <div className="flex items-center gap-3">
      <button type="button" disabled={disabled} aria-label={label}
        onClick={() => input.current?.click()}
        onDragOver={event => { event.preventDefault(); setOver(true); }}
        onDragLeave={() => setOver(false)}
        onDrop={event => { event.preventDefault(); setOver(false); void accept(event.dataTransfer.files?.[0]); }}
        className={"relative flex size-16 shrink-0 items-center justify-center overflow-hidden rounded-2xl border border-dashed text-[22px] text-muted-foreground transition hover:border-foreground/50 hover:text-foreground disabled:opacity-40 "
          + (over ? "border-foreground bg-muted/40" : "border-border bg-muted/15")}>
        {shown ? <img src={shown} alt="" className="size-full object-contain p-2"/> : <span aria-hidden="true">+</span>}
      </button>
      <input ref={input} type="file" accept={ICON_TYPES.join(",")} className="sr-only" tabIndex={-1}
        onChange={event => { const picked = event.currentTarget.files?.[0]; event.currentTarget.value = ""; void accept(picked); }}/>
      <div className="min-w-0 text-[11px] leading-5 text-muted-foreground">
        <p className="font-medium text-foreground">{label}</p>
        <p>PNG, JPEG or WebP, at least {ICON_MIN_PX} px, up to 512 KB. Drag an image in or click +.</p>
        {problem ? <p role="alert" className="text-[var(--settings-danger-ink)]">{problem}</p> : null}
      </div>
    </div>
  );
}

function LogoModal({ plugin, host, busy, run, onClose }: {
  plugin: SettingsPlugin; host: SettingsHost; busy: boolean;
  run: <T>(operation: () => Promise<T>) => Promise<T | undefined>; onClose: () => void;
}) {
  const [light, setLight] = useState<File | null>(null);
  const [dark, setDark] = useState<File | null>(null);
  const [alt, setAlt] = useState(plugin.iconAlt || "");
  const dirty = Boolean(light || dark) || alt.trim() !== (plugin.iconAlt || "");
  async function apply(operation: () => Promise<void>) {
    const done = await run(async () => { await operation(); return true; });
    if (done) onClose();
  }
  return (
    <Modal title="Plugin logo" description="Shown wherever this plugin appears for you." onClose={onClose}>
      <form className="space-y-5" onSubmit={event => {
        event.preventDefault();
        if (!dirty) return;
        void apply(async () => {
          if (light) await host.uploadPluginIcon!(plugin.id, light, "light");
          if (dark) await host.uploadPluginIcon!(plugin.id, dark, "dark");
          if (alt.trim() !== (plugin.iconAlt || "")) await host.updatePluginProfile?.(plugin.id, { iconAlt: alt.trim() || null });
        });
      }}>
        <IconDropzone file={light} currentUrl={plugin.iconUrl} label="Logo" onFile={setLight} disabled={busy}/>
        <IconDropzone file={dark} currentUrl={plugin.iconDarkUrl} label="Dark theme logo (optional)" onFile={setDark} disabled={busy}/>
        <label className="block space-y-1.5"><span className="text-[11px] font-medium">Description for screen readers <span className="text-muted-foreground">(optional)</span></span>
          <input className={fieldClass} value={alt} maxLength={120} onChange={event => setAlt(event.target.value)}/></label>
        <div className="flex items-center justify-between gap-2">
          <button type="button" className="text-[11px] text-muted-foreground underline underline-offset-4 hover:text-foreground disabled:opacity-40"
            disabled={busy || !host.clearPluginIcon}
            onClick={() => void apply(async () => { await host.clearPluginIcon!(plugin.id); await host.updatePluginProfile?.(plugin.id, { iconAlt: null }); })}>Use default logo</button>
          <div className="flex gap-2">
            <button type="button" className={secondaryButton} onClick={onClose}>Cancel</button>
            <button type="submit" className={primaryButton} disabled={busy || !dirty || !host.uploadPluginIcon}>Save</button>
          </div>
        </div>
      </form>
    </Modal>
  );
}

/** Registered plugin tools, grouped by their actual read/write access class. */
export function PluginToolsModal({ plugin, host, onClose }: { plugin: SettingsPlugin; host: SettingsHost; onClose: () => void }) {
  const [tools, setTools] = useState<SettingsPluginTool[] | null>(null);
  const [error, setError] = useState("");
  useEffect(() => {
    let active = true;
    if (!host.listPluginTools) { setError("This host cannot list plugin tools."); return; }
    host.listPluginTools(plugin.id).then(list => { if (active) setTools(list); })
      .catch(reason => { if (active) setError(reason instanceof Error ? reason.message : "plugin_tools_unavailable"); });
    return () => { active = false; };
  }, [host, plugin.id]);
  const group = (access: "read" | "write") => (tools || []).filter(tool => tool.access === access);
  return (
    <Modal title={plugin.name} description={tools ? `${tools.length} tool${tools.length === 1 ? "" : "s"} available` : undefined} onClose={onClose}>
      {error ? <p role="alert" className="text-[12px] text-[var(--settings-danger-ink)]">{error}</p>
        : !tools ? <p role="status" className="text-[12px] text-muted-foreground">Loading tools…</p>
        : !tools.length ? <p className="text-[12px] text-muted-foreground">No tools are registered yet. Use Refresh tools on the plugin settings page to load them from the server.</p>
        : <div className="space-y-5">
            {(["read", "write"] as const).map(access => group(access).length ? (
              <section key={access}>
                <h4 className="mb-1 text-[11px] font-semibold uppercase tracking-[0.08em] text-muted-foreground">{access === "read" ? "Read" : "Write"} · {group(access).length}</h4>
                <ul className="divide-y divide-border/60">
                  {group(access).map(tool => (
                    <li key={tool.name} className="py-2">
                      <p className="flex items-center gap-2 text-[12px] font-medium">{tool.displayName || tool.name}
                        {tool.requiresApproval ? <span className="rounded-full border border-border px-1.5 text-[9px] font-normal text-muted-foreground">asks first</span> : null}</p>
                      {tool.capabilityKey ? <p className="mt-0.5 font-mono text-[9px] text-muted-foreground">{tool.capabilityKey}</p> : null}
                      {tool.description ? <p className="mt-0.5 line-clamp-2 text-[11px] leading-5 text-muted-foreground">{tool.description}</p> : null}
                    </li>
                  ))}
                </ul>
              </section>
            ) : null)}
          </div>}
      <div className="mt-4 flex justify-end"><button type="button" className={secondaryButton} onClick={onClose}>Close</button></div>
    </Modal>
  );
}

function Row({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="flex min-h-[52px] items-center gap-4 border-b border-border/60 py-3 last:border-b-0">
      <dt className="w-[190px] shrink-0 text-[12px] text-muted-foreground">{label}</dt>
      <dd className="min-w-0 flex-1 break-all text-[12px]">{children}</dd>
    </div>
  );
}

function ManageRow({ title, description, children }: { title: string; description: string; children: ReactNode }) {
  return (
    <div className="flex min-h-[64px] items-center justify-between gap-4 border-b border-border/60 py-3 last:border-b-0">
      <div className="min-w-0"><p className="text-[12px] font-medium">{title}</p><p className="mt-0.5 text-[11px] text-muted-foreground">{description}</p></div>
      <div className="shrink-0">{children}</div>
    </div>
  );
}

function CopyValue({ value }: { value: string }) {
  const [copied, setCopied] = useState(false);
  return (
    <span className="inline-flex items-center gap-2">
      <span className="font-mono text-[11px]">{value}</span>
      <button type="button" className="rounded-md px-1.5 py-0.5 text-[10px] text-muted-foreground hover:bg-muted/50 hover:text-foreground"
        onClick={() => { void navigator.clipboard?.writeText(value).then(() => { setCopied(true); setTimeout(() => setCopied(false), 1500); }); }}>
        {copied ? "Copied" : "Copy"}
      </button>
    </span>
  );
}

/**
 * Plugin settings: About (facts that stay current from the registry) and Manage app (rename, describe,
 * logo, refresh tools, delete). Personal plugins can be edited, re-versioned and deleted; platform plugins
 * can be customized for this account and uninstalled, never deleted.
 */
export function PluginSettingsPage({ plugin, host, busy, error, notice, run, lifecycle, onBack }: {
  plugin: SettingsPlugin; host: SettingsHost; busy: boolean; error: string; notice: string;
  run: <T>(operation: () => Promise<T>) => Promise<T | undefined>; lifecycle: Lifecycle; onBack: () => void;
}) {
  const [modal, setModal] = useState<null | "name" | "description" | "logo" | "tools">(null);
  const owned = plugin.ownedByAccount === true;
  const connected = plugin.setupStatus === "connected";
  const save = async (patch: Parameters<NonNullable<SettingsHost["updatePluginProfile"]>>[1]) => {
    if (!host.updatePluginProfile) return;
    const result = await run(() => host.updatePluginProfile!(plugin.id, patch));
    if (result !== undefined || !error) setModal(null);
  };
  const installed = plugin.installedAt ? new Date(plugin.installedAt * 1000).toLocaleDateString(undefined, { year: "numeric", month: "short", day: "numeric" }) : "Not connected";
  const version = plugin.version || "1.0.0";
  return (
    <div className="space-y-8">
      <header className="flex items-center gap-4">
        <span className="flex size-14 shrink-0 items-center justify-center overflow-hidden rounded-2xl border border-border bg-muted/20">
          {plugin.iconUrl ? <img src={plugin.iconUrl} alt={plugin.iconAlt || ""} className="size-full object-contain p-2"/> : <span className="text-[18px] font-semibold text-muted-foreground">{plugin.name.slice(0, 1).toUpperCase()}</span>}
        </span>
        <div className="min-w-0 flex-1">
          <h2 className="truncate text-[18px] font-semibold tracking-[-0.025em]">{plugin.name}</h2>
          <p className="truncate text-[12px] text-muted-foreground">{plugin.subtitle}</p>
        </div>
        <button type="button" className={secondaryButton} onClick={onBack}>View details</button>
        {lifecycle.onRemove ? <button type="button" className={secondaryButton + " border-red-400/50 text-[var(--settings-danger-ink)]"} disabled={busy} onClick={lifecycle.onRemove}>Uninstall</button> : null}
      </header>

      {error ? <div role="alert" className="rounded-lg border border-red-400/30 bg-red-400/10 p-3 text-[11px] text-[var(--settings-danger-ink)]">{error}</div> : null}
      {notice ? <div role="status" className="rounded-lg border border-emerald-400/25 bg-emerald-400/10 p-3 text-[11px] text-[var(--settings-success-ink)]">{notice}</div> : null}

      <section aria-labelledby="plugin-about">
        <h3 id="plugin-about" className="mb-2 text-[15px] font-semibold">About</h3>
        <dl className="border-t border-border/70">
          <Row label="Connected on">{connected ? installed : "Not connected"}</Row>
          <Row label="Developer">{owned ? "You" : plugin.providerKey || "AgentSam"}</Row>
          <Row label="Plugin version">{version}</Row>
          {plugin.endpointUrl ? <Row label="URL">{plugin.endpointUrl}</Row> : null}
          <Row label="Authorization supported">{authLabel(plugin.authType)}</Row>
          <Row label="Authorization used">{connected ? authLabel(plugin.authType) : "None"}</Row>
          <Row label="Version ID"><CopyValue value={`${plugin.id}@${version}`}/></Row>
          <Row label="App ID"><CopyValue value={plugin.id}/></Row>
          <Row label="Review status">{owned ? "PERSONAL" : "PLATFORM"}</Row>
        </dl>
      </section>

      <section aria-labelledby="plugin-manage">
        <h3 id="plugin-manage" className="mb-2 text-[15px] font-semibold">Manage app</h3>
        <div className="border-t border-border/70">
          <ManageRow title="App name" description="Choose the name people see for this app">
            <button type="button" className={secondaryButton} disabled={!host.updatePluginProfile} onClick={() => setModal("name")}>Edit</button></ManageRow>
          <ManageRow title="App description" description="Tell people what they can do with this app">
            <button type="button" className={secondaryButton} disabled={!host.updatePluginProfile} onClick={() => setModal("description")}>Edit</button></ManageRow>
          <ManageRow title="Logo" description="Change the image shown for this app">
            <button type="button" className={secondaryButton} disabled={!host.uploadPluginIcon} onClick={() => setModal("logo")}>Change</button></ManageRow>
          <ManageRow title="Tools" description={`${plugin.toolCount} tool${plugin.toolCount === 1 ? "" : "s"} available from this app`}>
            <button type="button" className={secondaryButton} disabled={!host.listPluginTools} onClick={() => setModal("tools")}>View</button></ManageRow>
          {host.refreshPluginTools ? <ManageRow title="Refresh tools" description="Load the latest tools from the app's MCP server">
            <button type="button" className={secondaryButton} disabled={busy} onClick={() => void run(async () => {
              const result = await host.refreshPluginTools!(plugin.id);
              return result;
            })}>Refresh tools</button></ManageRow> : null}
          {lifecycle.onDownload ? <ManageRow title="Download ZIP" description="Export this app's definition (no secrets)">
            <button type="button" className={secondaryButton} onClick={lifecycle.onDownload}>Download</button></ManageRow> : null}
          {owned && lifecycle.onUploadVersion ? <ManageRow title="Upload new version" description="Replace this app's definition with a newer ZIP or agentsam-plugin.json">
            <label className={secondaryButton + " cursor-pointer"}>Upload
              <input type="file" accept=".zip,.json,application/zip,application/json" className="sr-only"
                onChange={event => { const file = event.currentTarget.files?.[0]; event.currentTarget.value = ""; if (file) lifecycle.onUploadVersion!(file); }}/></label></ManageRow> : null}
          {owned && lifecycle.onDelete
            ? <ManageRow title="Delete app" description="Permanently remove this app, its connection and its tools">
                <button type="button" className={secondaryButton + " border-red-400/50 text-[var(--settings-danger-ink)]"} disabled={busy} onClick={lifecycle.onDelete}>Delete app</button></ManageRow>
            : <ManageRow title="Platform app" description="Provided by the platform. You can uninstall it and remove your data from it, but it cannot be deleted.">
                <span className="text-[11px] text-muted-foreground">Managed</span></ManageRow>}
        </div>
      </section>

      {modal === "name" ? <EditTextModal title="App name" label="Name" initial={plugin.name} maxLength={80} required busy={busy}
        onSave={value => void save({ displayName: value })} onClose={() => setModal(null)}/> : null}
      {modal === "description" ? <EditTextModal title="App description" description="Shown under the app's name." label="Description" initial={plugin.subtitle || ""} maxLength={280} multiline busy={busy}
        onSave={value => void save({ description: value })} onClose={() => setModal(null)}/> : null}
      {modal === "logo" ? <LogoModal plugin={plugin} host={host} busy={busy} run={run} onClose={() => setModal(null)}/> : null}
      {modal === "tools" ? <PluginToolsModal plugin={plugin} host={host} onClose={() => setModal(null)}/> : null}
    </div>
  );
}
