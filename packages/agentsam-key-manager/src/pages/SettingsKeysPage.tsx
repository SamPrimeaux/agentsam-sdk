import { useEffect, useMemo, useState } from "react";
import {
  AlertCircle, Check, Copy, KeyRound, LockKeyhole, Plus, RefreshCw,
  Search, ShieldCheck, Trash2, X,
} from "lucide-react";
type SettingsCredential = {
  id: string; name: string; kind: "account" | "service" | "provider";
  status: "active" | "revoked" | "expired"; trackingId: string; secretPreview: string;
  created: string; expires: string; lastUsed: string; createdBy: string;
  permissions: string; monthlySpend: string; prefix?: string; env?: string;
  authorityType?: "delegated" | "service";
  clientType?: "cli" | "ci" | "agent" | "integration";
  subjectType?: "account" | "repo" | "instance" | "connection";
  subjectId?: string; mintedBy?: string; scopes?: string[]; createdAtUnix?: number;
  expiresAtUnix?: number | null; lastUsedAtUnix?: number | null; rotatedFrom?: string | null;
};
type SettingsPermissionOption = { key: string; domain: string; verb: string; description: string; mutating: boolean; serviceSupported: boolean };
type SettingsMintInput = {
  kind: "account" | "service"; name: string;
  expiration: "never" | "30 days" | "90 days" | "1 year";
  access: "all" | "read-only" | "custom"; scopes?: string[];
  clientType?: "cli" | "ci" | "agent" | "integration";
  subjectType?: "account" | "repo" | "instance" | "connection";
  subjectId?: string;
};
type SettingsMintResult = { credential: SettingsCredential; secretOnce: string; env: string };
type SettingsSecret = {
  id: string; name: string; service: string;
  type: "api_key" | "password" | "token" | "credential" | "certificate" | "custom";
  description?: string | null; isActive: boolean; expiresAt?: number | null;
  lastUsedAt?: number | null; usageCount: number; createdAt?: number;
  updatedAt?: number | string | null; last4?: string | null; cryptoFormat?: string | null;
};
type SettingsSecretInput = {
  service: string; name: string; value: string;
  type: SettingsSecret["type"]; description?: string; replaceId?: string;
};
type SettingsService = {
  serviceName: string; label: string; kind: string; description?: string | null;
  credentialType: SettingsSecret["type"];
  credentialFields?: Array<{ key: string; label: string; type?: string; required?: boolean }>;
  capabilities?: string[]; metadata?: Record<string, unknown>;
  isActive: boolean; isSystem?: boolean; sortPriority?: number;
};
type SettingsServiceRegistry = { services: SettingsService[]; canManage: boolean };
type KeyManagerHost = {
  listCredentials?: () => Promise<SettingsCredential[]>;
  listPermissionOptions?: () => Promise<SettingsPermissionOption[]>;
  mintCredential?: (input: SettingsMintInput) => Promise<SettingsMintResult>;
  rotateCredential?: (id: string) => Promise<SettingsMintResult>;
  revokeCredential?: (id: string) => Promise<void>;
  listSecrets?: () => Promise<SettingsSecret[]>;
  createSecret?: (input: SettingsSecretInput) => Promise<void>;
  revokeSecret?: (id: string) => Promise<void>;
  listServices?: () => Promise<SettingsServiceRegistry>;
};
type Props = { view: string; host: KeyManagerHost; onChanged?: () => Promise<void> };

const inputClass = "h-9 w-full rounded-md border border-border bg-background px-3 text-[12px] outline-none focus:border-foreground/50";
const buttonBase = "inline-flex h-8 items-center justify-center gap-1.5 rounded-md px-3 text-[11px] font-medium transition disabled:pointer-events-none disabled:opacity-45";
const primaryButton = `${buttonBase} bg-foreground text-background hover:opacity-90`;
const secondaryButton = `${buttonBase} border border-border text-foreground hover:bg-muted`;
const dangerButton = `${buttonBase} border border-destructive/40 text-destructive hover:bg-destructive/10`;

function dateLabel(value?: number | string | null) {
  if (value == null || value === "") return "Never";
  const date = typeof value === "number" ? new Date(value * 1000) : new Date(value);
  return Number.isNaN(date.getTime()) ? "—" : date.toLocaleDateString(undefined, { month: "short", day: "numeric", year: "numeric" });
}
function errorLabel(error: unknown) {
  return error instanceof Error ? error.message : "The request could not be completed.";
}
function Status({ value }: { value: string }) {
  const tone = value === "active" || value === "healthy"
    ? "border-emerald-500/30 bg-emerald-500/10 text-emerald-600"
    : value === "revoked" || value === "expired" || value === "inactive"
      ? "border-border bg-muted text-muted-foreground"
      : "border-amber-500/30 bg-amber-500/10 text-amber-600";
  return <span className={`inline-flex rounded-full border px-2 py-0.5 text-[9px] font-medium capitalize ${tone}`}>{value}</span>;
}
function Notice({ children, tone = "error" }: { children: React.ReactNode; tone?: "error" | "success" | "info" }) {
  const classes = tone === "success"
    ? "border-emerald-500/30 bg-emerald-500/5 text-emerald-700 dark:text-emerald-300"
    : tone === "info"
      ? "border-border bg-muted/40 text-muted-foreground"
      : "border-destructive/30 bg-destructive/5 text-destructive";
  return <div className={`flex items-start gap-2 rounded-lg border px-3 py-2.5 text-[11px] ${classes}`}><AlertCircle className="mt-0.5 size-3.5 shrink-0"/><div className="min-w-0">{children}</div></div>;
}
function Header({ title, description, action }: { title: string; description: string; action?: React.ReactNode }) {
  return <div className="flex flex-wrap items-start justify-between gap-3 border-b border-border/70 pb-4"><div className="min-w-0"><h2 className="text-[15px] font-semibold">{title}</h2><p className="mt-1 max-w-2xl text-[11px] leading-5 text-muted-foreground">{description}</p></div>{action}</div>;
}
function Field({ label, children, hint }: { label: string; children: React.ReactNode; hint?: string }) {
  return <label className="block min-w-0"><span className="mb-1.5 block text-[11px] font-medium">{label}</span>{children}{hint && <span className="mt-1 block text-[10px] leading-4 text-muted-foreground">{hint}</span>}</label>;
}
function Overlay({ children, onClose }: { children: React.ReactNode; onClose: () => void }) {
  return <div className="fixed inset-0 z-[90] flex items-end justify-center bg-black/55 p-0 sm:items-center sm:p-4" onMouseDown={(event) => { if (event.target === event.currentTarget) onClose(); }}>
    <div className="max-h-[92dvh] w-full max-w-xl overflow-y-auto rounded-t-2xl border border-border bg-background p-4 shadow-2xl sm:rounded-xl sm:p-5">{children}</div>
  </div>;
}
function OneTimeSecret({ secret, env, label, onClose }: { secret: string; env: string; label: string; onClose: () => void }) {
  const [copied, setCopied] = useState(false);
  async function copy() {
    await navigator.clipboard.writeText(secret);
    setCopied(true);
  }
  return <Overlay onClose={onClose}>
    <div className="flex items-start gap-3"><div className="rounded-lg border border-border bg-muted p-2"><ShieldCheck className="size-5"/></div><div className="min-w-0 flex-1"><h3 className="text-[14px] font-semibold">Save this key now</h3><p className="mt-1 text-[11px] leading-5 text-muted-foreground">AgentSam only displays the full value once. It cannot be recovered later. Store it in your local environment or password manager.</p></div><button className="rounded-md p-1 text-muted-foreground hover:bg-muted" onClick={onClose} aria-label="Close"><X className="size-4"/></button></div>
    <div className="mt-4 rounded-lg border border-border bg-muted/35 p-3"><div className="mb-2 text-[10px] font-medium text-muted-foreground">{label} · {env}</div><code className="block break-all text-[11px] leading-5">{secret}</code><button className={`${secondaryButton} mt-3`} onClick={() => void copy()}><Copy className="size-3.5"/>{copied ? "Copied" : "Copy key"}</button></div>
    <div className="mt-3 text-[10px] text-muted-foreground">Environment variable: <code>{env}</code></div>
    <div className="mt-4 flex justify-end"><button className={primaryButton} onClick={onClose}>I've saved it</button></div>
  </Overlay>;
}

function CredentialsView({ host, onChanged }: Props) {
  const [items, setItems] = useState<SettingsCredential[]>([]);
  const [permissions, setPermissions] = useState<SettingsPermissionOption[]>([]);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const [query, setQuery] = useState("");
  const [open, setOpen] = useState(false);
  const [secretOnce, setSecretOnce] = useState<{ value: string; env: string; label: string } | null>(null);
  const [kind, setKind] = useState<"account" | "service">("account");
  const [clientType, setClientType] = useState<"cli" | "ci" | "agent" | "integration">("cli");
  const [subjectType, setSubjectType] = useState<"account" | "repo" | "instance" | "connection">("account");
  const [subjectId, setSubjectId] = useState("");
  const [name, setName] = useState("");
  const [expiration, setExpiration] = useState<SettingsMintInput["expiration"]>("90 days");
  const [access, setAccess] = useState<SettingsMintInput["access"]>("all");
  const [scopes, setScopes] = useState<string[]>([]);

  async function refresh() {
    setLoading(true); setError("");
    try {
      const [credentials, options] = await Promise.all([
        host.listCredentials?.() ?? Promise.resolve([]),
        host.listPermissionOptions?.() ?? Promise.resolve([]),
      ]);
      setItems(credentials); setPermissions(options);
    } catch (cause) { setError(errorLabel(cause)); }
    finally { setLoading(false); }
  }
  useEffect(() => { void refresh(); }, [host]);

  const filtered = useMemo(() => items.filter((item) => [
    item.name, item.prefix || item.trackingId, item.clientType || "", item.subjectType || "",
  ].join(" ").toLowerCase().includes(query.toLowerCase())), [items, query]);
  const visiblePermissions = useMemo(
    () => kind === "service" ? permissions.filter((item) => item.serviceSupported) : permissions,
    [kind, permissions],
  );
  const groupedPermissions = useMemo(() => visiblePermissions.reduce<Record<string, SettingsPermissionOption[]>>((groups, item) => {
    (groups[item.domain] ||= []).push(item); return groups;
  }, {}), [visiblePermissions]);

  function openCreate() {
    setKind("account"); setClientType("cli"); setSubjectType("account"); setSubjectId("");
    setName(""); setExpiration("90 days"); setAccess("all"); setScopes([]);
    setError(""); setOpen(true);
  }
  async function create(event: React.FormEvent) {
    event.preventDefault();
    if (!host.mintCredential) { setError("Credential issuance is not available from this host."); return; }
    if (kind === "service" && subjectType !== "account" && !subjectId.trim()) {
      setError("Enter the resource ID this service key should be bound to.");
      return;
    }
    setSaving(true); setError("");
    try {
      const result = await host.mintCredential({
        kind, name: name.trim(), expiration, access, clientType,
        subjectType,
        ...(subjectType !== "account" ? { subjectId: subjectId.trim() } : {}),
        ...(access === "custom" ? { scopes } : {}),
      });
      setOpen(false);
      setSecretOnce({ value: result.secretOnce, env: result.env, label: result.credential.name });
      await refresh(); await onChanged?.();
    } catch (cause) { setError(errorLabel(cause)); }
    finally { setSaving(false); }
  }
  async function rotate(item: SettingsCredential) {
    if (!host.rotateCredential) { setError("Credential rotation is not available from this host."); return; }
    if (!window.confirm(`Rotate "${item.name}"? The current key will be revoked after the replacement is issued.`)) return;
    setSaving(true); setError("");
    try {
      const result = await host.rotateCredential(item.id);
      setSecretOnce({ value: result.secretOnce, env: result.env, label: result.credential.name });
      await refresh(); await onChanged?.();
    } catch (cause) { setError(errorLabel(cause)); }
    finally { setSaving(false); }
  }
  async function revoke(item: SettingsCredential) {
    if (!host.revokeCredential) { setError("Credential revocation is not available from this host."); return; }
    if (!window.confirm(`Revoke "${item.name}"? Any client using it will lose access immediately.`)) return;
    setSaving(true); setError("");
    try { await host.revokeCredential(item.id); await refresh(); await onChanged?.(); }
    catch (cause) { setError(errorLabel(cause)); }
    finally { setSaving(false); }
  }
  return <div className="space-y-4">
    <Header title="AgentSam credentials" description="Issue account API keys for clients and bridge keys for trusted services. Keys are scoped, account-owned and stored as hashes; full values are shown only once." action={<div className="flex gap-2"><button className={secondaryButton} onClick={() => void refresh()} disabled={loading}><RefreshCw className={`size-3.5 ${loading ? "animate-spin" : ""}`}/>Refresh</button><button className={primaryButton} onClick={openCreate}><Plus className="size-3.5"/>Create key</button></div>}/>
    {error && <Notice>{error}</Notice>}
    <div className="flex flex-wrap items-center gap-2"><div className="relative min-w-[180px] flex-1"><Search className="absolute left-3 top-1/2 size-3.5 -translate-y-1/2 text-muted-foreground"/><input className={`${inputClass} pl-9`} value={query} onChange={(event) => setQuery(event.target.value)} placeholder="Search keys, clients or targets"/></div><span className="text-[10px] text-muted-foreground">{items.length} credentials</span></div>
    {loading ? <div className="rounded-lg border border-border p-6 text-center text-[11px] text-muted-foreground">Loading credentials…</div> : filtered.length ? <div className="space-y-2">
      {filtered.map((item) => <article key={item.id} className="rounded-lg border border-border/80 p-3">
        <div className="flex flex-wrap items-start justify-between gap-3"><div className="flex min-w-0 items-start gap-2.5"><div className="rounded-md border border-border bg-muted p-2"><KeyRound className="size-4"/></div><div className="min-w-0"><div className="flex flex-wrap items-center gap-2"><h3 className="truncate text-[12px] font-semibold">{item.name}</h3><Status value={item.status}/><span className="rounded border border-border px-1.5 py-0.5 text-[9px] text-muted-foreground">{item.kind === "service" ? "Bridge key" : item.kind === "provider" ? "Provider" : "API key"}</span></div><code className="mt-1 block text-[10px] text-muted-foreground">{item.prefix || item.trackingId}</code><p className="mt-1 text-[10px] text-muted-foreground">{(item.clientType || "cli").toUpperCase()} · {item.subjectType || "account"}{item.subjectType && item.subjectType !== "account" && item.subjectId ? `:${item.subjectId}` : ""} scope · {(item.scopes || []).length ? `${(item.scopes || []).length} permission${(item.scopes || []).length === 1 ? "" : "s"}` : item.permissions}</p></div></div>
          {item.status === "active" && <div className="flex shrink-0 gap-1.5"><button className={secondaryButton} disabled={saving} onClick={() => void rotate(item)}><RefreshCw className="size-3"/>Rotate</button><button className={dangerButton} disabled={saving} onClick={() => void revoke(item)}><Trash2 className="size-3"/>Revoke</button></div>}
        </div>
        <div className="mt-3 grid grid-cols-2 gap-2 border-t border-border/60 pt-2 sm:grid-cols-3"><div><div className="text-[9px] text-muted-foreground">Created</div><div className="mt-0.5 text-[10px]">{item.createdAtUnix ? dateLabel(item.createdAtUnix) : item.created || "—"}</div></div><div><div className="text-[9px] text-muted-foreground">Expires</div><div className="mt-0.5 text-[10px]">{item.expiresAtUnix ? dateLabel(item.expiresAtUnix) : item.expires || "Never"}</div></div><div><div className="text-[9px] text-muted-foreground">Last used</div><div className="mt-0.5 text-[10px]">{item.lastUsedAtUnix ? dateLabel(item.lastUsedAtUnix) : item.lastUsed || "Never"}</div></div></div>
      </article>)}
    </div> : <div className="rounded-lg border border-dashed border-border p-7 text-center"><KeyRound className="mx-auto size-5 text-muted-foreground"/><p className="mt-2 text-[12px] font-medium">{query ? "No matching credentials" : "No AgentSam keys yet"}</p><p className="mt-1 text-[10px] text-muted-foreground">Create an API key for the CLI or a bridge key for an authorized service.</p></div>}
    {open && <Overlay onClose={() => setOpen(false)}><div className="flex items-start justify-between gap-3"><div><h3 className="text-[14px] font-semibold">Create AgentSam key</h3><p className="mt-1 text-[10px] text-muted-foreground">Use AgentSam from your own code, machines and workers.</p></div><button className="rounded-md p-1 text-muted-foreground hover:bg-muted" onClick={() => setOpen(false)} aria-label="Close"><X className="size-4"/></button></div>
      <form className="mt-4 space-y-3" onSubmit={(event) => void create(event)}>
        <Field label="Key type"><div className="grid grid-cols-2 gap-2"><button type="button" className={`${buttonBase} h-10 border ${kind === "account" ? "border-foreground bg-muted" : "border-border"}`} onClick={() => { setKind("account"); setClientType("cli"); setSubjectType("account"); setSubjectId(""); setAccess("all"); setScopes([]); }}> <KeyRound className="size-3.5"/>API key <span className="text-[9px] text-muted-foreground">Use AgentSam from the CLI, SDK or scripts</span></button><button type="button" className={`${buttonBase} h-10 border ${kind === "service" ? "border-foreground bg-muted" : "border-border"}`} onClick={() => { setKind("service"); setClientType("integration"); setSubjectType("account"); setSubjectId(""); setAccess("custom"); setScopes([]); }}><LockKeyhole className="size-3.5"/>Bridge key <span className="text-[9px] text-muted-foreground">Connect your AgentSam to your workers</span></button></div></Field>
        <Field label="Key name"><input className={inputClass} required maxLength={80} value={name} onChange={(event) => setName(event.target.value)} placeholder={kind === "account" ? "e.g. Studio MacBook" : "e.g. Production workers"}/></Field>
        <div className="grid grid-cols-2 gap-3"><Field label="Client type"><select className={inputClass} value={clientType} onChange={(event) => setClientType(event.target.value as typeof clientType)}><option value="cli">CLI</option><option value="ci">CI</option><option value="agent">Agent</option><option value="integration">Integration</option></select></Field><Field label="Expires"><select className={inputClass} value={expiration} onChange={(event) => setExpiration(event.target.value as typeof expiration)}><option value="30 days">30 days</option><option value="90 days">90 days</option><option value="1 year">1 year</option><option value="never">Never</option></select></Field></div>
                {kind === "service" ? <>
          <Field label="Subject" hint="Bind the bridge key to the account or one account-owned resource.">
            <select className={inputClass} value={subjectType} onChange={(event) => { setSubjectType(event.target.value as typeof subjectType); setSubjectId(""); }}>
              <option value="account">Account</option>
              <option value="repo">Repository</option>
              <option value="instance">Machine instance</option>
              <option value="connection">Machine connection</option>
            </select>
          </Field>
          {subjectType !== "account" ? <Field label={subjectType === "repo" ? "Repository ID" : subjectType === "instance" ? "Machine instance ID" : "Machine connection ID"} hint="The API verifies that this resource belongs to the signed-in account before issuing the key.">
            <input className={inputClass} value={subjectId} onChange={(event) => setSubjectId(event.target.value)} placeholder={subjectType === "repo" ? "repo_…" : subjectType === "instance" ? "tinst_…" : "conn_…"} required />
          </Field> : null}
        </> : <p className="rounded-md border border-border bg-muted/30 px-3 py-2 text-[10px] text-muted-foreground">Account API keys are automatically bound to the signed-in account.</p>}
        <Field label="Access"><div className={"grid gap-1 rounded-lg border border-border bg-muted/30 p-1 " + (kind === "service" ? "grid-cols-2" : "grid-cols-3")}>{(kind === "service" ? ["read-only", "custom"] as const : ["all", "read-only", "custom"] as const).map((value) => <button type="button" key={value} onClick={() => setAccess(value)} className={"rounded-md px-2 py-2 text-[10px] font-medium capitalize " + (access === value ? "bg-background text-foreground shadow-sm" : "text-muted-foreground")}>{value === "read-only" ? "Read only" : value === "custom" ? "Custom" : "All"}</button>)}</div></Field>
        {access === "custom" && <div className="max-h-48 space-y-3 overflow-y-auto rounded-lg border border-border p-3">{Object.entries(groupedPermissions).map(([domain, options]) => <div key={domain}><div className="mb-1.5 text-[10px] font-semibold capitalize">{domain.replace(/[._-]/g, " ")}</div><div className="grid gap-1.5 sm:grid-cols-2">{options.map((option) => <label key={option.key} className="flex items-start gap-2 text-[10px]"><input type="checkbox" className="mt-0.5 accent-current" checked={scopes.includes(option.key)} onChange={(event) => setScopes((current) => event.target.checked ? [...current, option.key] : current.filter((key) => key !== option.key))}/><span className="min-w-0"><span className="block font-medium">{option.key}</span><span className="block text-muted-foreground">{option.description}</span></span></label>)}</div></div>)}</div>}
        <Notice tone="info">Both keys belong to this account. API keys authenticate account-owned CLI and MCP access. Bridge keys authenticate trusted services and require explicit permissions; they cannot receive wildcard authority.</Notice>
        {error && <Notice>{error}</Notice>}
        <div className="flex justify-end gap-2 border-t border-border/70 pt-3"><button type="button" className={secondaryButton} onClick={() => setOpen(false)}>Cancel</button><button type="submit" className={primaryButton} disabled={saving || !name.trim() || (access === "custom" && scopes.length === 0)}>{saving ? "Creating…" : "Create key"}</button></div>
      </form>
    </Overlay>}
    {secretOnce && <OneTimeSecret secret={secretOnce.value} env={secretOnce.env} label={secretOnce.label} onClose={() => setSecretOnce(null)}/>}
  </div>;
}

function SecretsView({ host, onChanged }: Props) {
  const [items, setItems] = useState<SettingsSecret[]>([]);
  const [registry, setRegistry] = useState<SettingsServiceRegistry>({ services: [], canManage: false });
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const [query, setQuery] = useState("");
  const [service, setService] = useState("");
  const [name, setName] = useState("");
  const [value, setValue] = useState("");
  const [secretType, setSecretType] = useState<SettingsSecretInput["type"]>("api_key");
  const [description, setDescription] = useState("");
  const [replaceId, setReplaceId] = useState<string>();
  function resetSecretForm() { setReplaceId(undefined); setService(""); setName(""); setValue(""); setDescription(""); setSecretType("api_key"); }
  function replace(item: SettingsSecret) { setReplaceId(item.id); setService(item.service); setName(item.name); setSecretType(item.type); setDescription(item.description || ""); setValue(""); setError(""); }

  async function refresh() {
    setLoading(true); setError("");
    try {
      const [secretResult, serviceResult] = await Promise.all([
        host.listSecrets?.() ?? Promise.resolve([]),
        host.listServices?.() ?? Promise.resolve({ services: [], canManage: false }),
      ]);
      setItems(secretResult); setRegistry(serviceResult);
    } catch (cause) { setError(errorLabel(cause)); }
    finally { setLoading(false); }
  }
  useEffect(() => { void refresh(); }, [host]);
  const activeServices = registry.services.filter((item) => item.isActive);
  const selectedService = activeServices.find((item) => item.serviceName === service);
  const filtered = items.filter((item) => [item.name, item.service, item.description || ""].join(" ").toLowerCase().includes(query.toLowerCase()));

  async function create(event: React.FormEvent) {
    event.preventDefault();
    if (!host.createSecret) { setError("Provider secret storage is not available from this host."); return; }
    setSaving(true); setError("");
    try {
      await host.createSecret({ service, name: name.trim(), value, type: secretType, description: description.trim(), replaceId });
      resetSecretForm();
      await refresh(); await onChanged?.();
    } catch (cause) { setError(errorLabel(cause)); }
    finally { setSaving(false); }
  }
  async function remove(item: SettingsSecret) {
    if (!host.revokeSecret) { setError("Secret revocation is not available from this host."); return; }
    if (!window.confirm(`Deactivate "${item.name}" for ${item.service}?`)) return;
    setSaving(true); setError("");
    try { await host.revokeSecret(item.id); await refresh(); await onChanged?.(); }
    catch (cause) { setError(errorLabel(cause)); }
    finally { setSaving(false); }
  }

  return <div className="space-y-4">
    <Header title="Provider secrets" description="Store account-owned provider credentials for AgentSam and connected services. Values are encrypted at rest and never returned to the browser after saving." action={<button className={secondaryButton} onClick={() => void refresh()} disabled={loading}><RefreshCw className={`size-3.5 ${loading ? "animate-spin" : ""}`}/>Refresh</button>}/>
    {error && <Notice>{error}</Notice>}
    <form onSubmit={(event) => void create(event)} className="rounded-lg border border-border p-3">
      <div className="mb-3"><h3 className="text-[12px] font-semibold">{replaceId ? "Replace selected provider secret" : "Add a provider secret"}</h3><p className="mt-1 text-[10px] text-muted-foreground">{replaceId ? "Only the selected credential will be rotated after owner verification." : "Adding a key never replaces an existing credential."}</p></div>
      <div className="grid gap-3 sm:grid-cols-2">
        <Field label="Service"><select className={inputClass} required disabled={Boolean(replaceId) || saving} value={service} onChange={(event) => { setService(event.target.value); setName(""); setValue(""); setDescription(""); const next = activeServices.find((item) => item.serviceName === event.target.value); setSecretType(next?.credentialType || "api_key"); }}><option value="">Choose a service</option>{activeServices.map((item) => <option key={item.serviceName} value={item.serviceName}>{item.label}</option>)}</select></Field>
        <Field label="Secret name"><input className={inputClass} required disabled={Boolean(replaceId) || saving} value={name} onChange={(event) => setName(event.target.value)} placeholder="Credential label" maxLength={100}/></Field>
        <Field label="Secret type"><select className={inputClass} disabled={Boolean(replaceId) || saving} value={secretType} onChange={(event) => setSecretType(event.target.value as typeof secretType)}><option value="api_key">API key</option><option value="token">Token</option><option value="password">Password</option><option value="certificate">Certificate</option><option value="credential">Credential bundle / JSON</option><option value="custom">Custom</option></select></Field>
        <Field label="Description"><input className={inputClass} value={description} onChange={(event) => setDescription(event.target.value)} maxLength={500} placeholder="Optional purpose or environment"/></Field>
      </div>
      <Field label={secretType === "credential" ? "Credential bundle" : "Secret value"} hint="This value is sent directly to the authenticated Worker for encryption. It is never included in the list response.">
        {secretType === "credential" ? <textarea className="min-h-24 w-full rounded-md border border-border bg-background px-3 py-2 font-mono text-[11px] outline-none focus:border-foreground/50" required value={value} onChange={(event) => setValue(event.target.value)} placeholder='{"access_key_id":"…","secret_access_key":"…"}'/> : <input className={inputClass} required type="password" autoComplete="new-password" value={value} onChange={(event) => setValue(event.target.value)} placeholder="Paste provider credential"/>}
      </Field>
      <div className="mt-3 flex justify-end gap-2">{replaceId && <button type="button" className={secondaryButton} disabled={saving} onClick={resetSecretForm}>Cancel replacement</button>}<button className={primaryButton} type="submit" disabled={saving || !service || !name.trim() || value.trim().length < 8}>{saving ? "Encrypting…" : replaceId ? "Replace secret" : "Save new secret"}</button></div>
    </form>
    <div className="flex items-center gap-2"><div className="relative min-w-0 flex-1"><Search className="absolute left-3 top-1/2 size-3.5 -translate-y-1/2 text-muted-foreground"/><input className={`${inputClass} pl-9`} value={query} onChange={(event) => setQuery(event.target.value)} placeholder="Search saved secrets"/></div><span className="text-[10px] text-muted-foreground">{items.length} saved</span></div>
    {loading ? <div className="rounded-lg border border-border p-6 text-center text-[11px] text-muted-foreground">Loading provider secrets…</div> : filtered.length ? <div className="space-y-2">{filtered.map((item) => <article key={item.id} className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-border/80 p-3"><div className="flex min-w-0 items-center gap-2.5"><div className="rounded-md border border-border bg-muted p-2"><LockKeyhole className="size-4"/></div><div className="min-w-0"><div className="flex flex-wrap items-center gap-2"><span className="truncate text-[11px] font-semibold">{item.name}</span><Status value={item.isActive ? "active" : "inactive"}/></div><div className="mt-0.5 text-[10px] text-muted-foreground">{item.service} · {item.type} · •••• {item.last4 || "••••"}{item.cryptoFormat === "asrust-v1" ? " · ASRust custody" : ""}</div><div className="mt-0.5 text-[9px] text-muted-foreground">{item.description || "No description"} · {item.usageCount || 0} uses</div></div></div><div className="flex items-center gap-2"><span className="hidden text-[9px] text-muted-foreground sm:inline">Updated {dateLabel(item.updatedAt)}</span>{item.isActive && <button className={secondaryButton} disabled={saving} onClick={() => replace(item)}>Replace</button>}{item.isActive && <button className={dangerButton} disabled={saving} onClick={() => void remove(item)}><Trash2 className="size-3"/>Deactivate</button>}</div></article>)}</div> : <div className="rounded-lg border border-dashed border-border p-7 text-center"><LockKeyhole className="mx-auto size-5 text-muted-foreground"/><p className="mt-2 text-[12px] font-medium">{query ? "No matching secrets" : "No provider secrets saved"}</p><p className="mt-1 text-[10px] text-muted-foreground">Add an API key, token or credential bundle above. Nothing here is prefilled with demo values.</p></div>}
    {selectedService?.description && <p className="text-[10px] text-muted-foreground">{selectedService.description}</p>}
  </div>;
}

function ServicesView({ host }: Props) {
  const [registry, setRegistry] = useState<SettingsServiceRegistry>({ services: [], canManage: false });
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");

  async function refresh() {
    setLoading(true);
    setError("");
    try {
      setRegistry(await (host.listServices?.() ?? Promise.resolve({ services: [], canManage: false })));
    } catch (cause) {
      setError(errorLabel(cause));
    } finally {
      setLoading(false);
    }
  }
  useEffect(() => { void refresh(); }, [host]);

  const services = registry.services.filter((item) => item.isActive);
  return <div className="space-y-4">
    <Header
      title="Service registry"
      description="The canonical catalog of provider types supported by AgentSam. It is centrally managed; account settings can save credentials for these services but cannot alter the registry."
      action={<button className={secondaryButton} onClick={() => void refresh()} disabled={loading}><RefreshCw className={"size-3.5 " + (loading ? "animate-spin" : "")}/>Refresh</button>}
    />
    {error && <Notice>{error}</Notice>}
    {loading ? (
      <div className="rounded-lg border border-border p-6 text-center text-[11px] text-muted-foreground">Loading service registry…</div>
    ) : services.length ? (
      <div className="grid gap-2 sm:grid-cols-2">
        {services.map((item) => (
          <article key={item.serviceName} className="min-w-0 rounded-lg border border-border/80 p-3">
            <div className="flex items-start justify-between gap-3">
              <div className="min-w-0">
                <h3 className="truncate text-[12px] font-semibold">{item.label}</h3>
                <code className="mt-1 block truncate text-[10px] text-muted-foreground">{item.serviceName}</code>
              </div>
              <Status value="active"/>
            </div>
            <p className="mt-2 text-[10px] text-muted-foreground">{item.description || item.kind.replace(/[_-]/g, " ")}</p>
          </article>
        ))}
      </div>
    ) : (
      <div className="rounded-lg border border-dashed border-border p-7 text-center text-[11px] text-muted-foreground">No services are currently registered.</div>
    )}
    <Notice tone="info">To add or change a provider type, update the packaged service registry and its backend adapter. The account UI never creates pretend registry entries.</Notice>
  </div>;
}

export function SettingsKeysPage({ view, host, onChanged }: Props) {
  if (view === "secrets") return <SecretsView view={view} host={host} onChanged={onChanged}/>;
  if (view === "services") return <ServicesView view={view} host={host} onChanged={onChanged}/>;
  return <CredentialsView view={view} host={host} onChanged={onChanged}/>;
}
