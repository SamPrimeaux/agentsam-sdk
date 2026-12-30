import { useCallback, useEffect, useState, type FormEvent } from "react";
import { ArrowRight, CheckCircle2, Copy, Globe2, KeyRound, RefreshCw, ShieldCheck } from "lucide-react";
import { Button } from "@/components/ui/button";
import { IconAction } from "@/components/ui/icon-action";
import { passkeyForChange } from "@/lib/security/passkeys";
import { PasskeysSettings } from "./PasskeysSettings";

type Provider = {
  id: string; label: string; domain: string; issuer: string; challenge: string;
  public_client: number; verified_at: number | null; is_enabled: number; credential_ready: number;
  redirect_uri: string; txt_name: string;
};
type Draft = { label: string; domain: string; issuer: string; clientId: string; clientSecret: string };
const blank: Draft = { label: "", domain: "", issuer: "", clientId: "", clientSecret: "" };
const endpoint = "/api/settings/identity/sso";
const fieldStyle = "mt-1 w-full rounded-md border border-border bg-background px-3 py-2 text-sm text-foreground";
const errors: Record<string, string> = {
  passkey_enrollment_required: "Register an approval passkey above before changing workspace login providers.",
  passkey_required: "Confirm the change using your registered passkey.",
  workspace_admin_required: "Only workspace owners and administrators can manage SSO.",
  dns_proof_not_found: "The DNS TXT record has not been found. Check the value and allow DNS propagation.",
  sso_configuration_unavailable: "The identity service could not confirm this change. Check the provider configuration and try again.",
  invalid_provider_configuration: "Enter a valid email domain, HTTPS issuer, name and client ID.",
  invalid_client_secret: "Enter the client secret issued by your identity provider.",
  provider_verification_required: "Verify the domain and provider before enabling sign-in.",
  vault_credential_unavailable: "The client secret is unavailable in Vault.",
};
const describe = (error: unknown) => {
  const message = error instanceof Error ? error.message : String(error);
  return errors[message] || "Could not complete the identity request. Please try again.";
};

async function requestSso(body?: Record<string, unknown>) {
  const res = await fetch(endpoint, { credentials: "same-origin", cache: "no-store",
    method: body ? "POST" : "GET", headers: { accept: "application/json", ...(body ? { "content-type": "application/json" } : {}) },
    ...(body ? { body: JSON.stringify(body) } : {}),
  });
  const data = await res.json() as { ok?: boolean; error?: string; action?: string; providers?: Provider[] };
  if (body && data.error === "passkey_required" && data.action && !body.assertion) {
    const assertion = await passkeyForChange(data.action);
    if (!assertion) throw new Error("passkey_required");
    return requestSso({ ...body, assertion });
  }
  if (!res.ok || !data.ok) throw new Error(data.error || "request_failed");
  return data;
}

function CopyValue({ label, value }: { label: string; value: string }) {
  const [copied, setCopied] = useState(false);
  return <div className="min-w-0">
    <div className="text-xs text-muted-foreground">{label}</div>
    <div className="mt-1 flex items-start gap-2 rounded-md bg-muted/40 p-2">
      <code className="min-w-0 flex-1 break-all text-xs">{value}</code>
      <Button variant="ghost" size="sm" onClick={async () => {
        try { await navigator.clipboard.writeText(value); setCopied(true); } catch { setCopied(false); }
      }} aria-label={copied ? "Copied" : "Copy " + label}>
        {copied ? <CheckCircle2 className="h-4 w-4" /> : <Copy className="h-4 w-4" />}
      </Button>
    </div>
  </div>;
}

function WorkspaceSso() {
  const [providers, setProviders] = useState<Provider[] | null>(null);
  const [draft, setDraft] = useState<Draft>(blank);
  const [editing, setEditing] = useState(false);
  const [publicClient, setPublicClient] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const refresh = useCallback(async () => {
    try { const result = await requestSso(); setProviders(result.providers || []); setError(""); }
    catch (caught) { setProviders(null); setError(describe(caught)); }
  }, []);
  useEffect(() => { void refresh(); }, [refresh]);
  const mutate = async (body: Record<string, unknown>) => {
    setBusy(true); setError("");
    try {
      await requestSso(body);
      if (body.action === "create") { setDraft(blank); setEditing(false); }
      await refresh();
    } catch (caught) { setError(describe(caught)); }
    finally { setBusy(false); }
  };
  const submit = (event: FormEvent) => { event.preventDefault(); void mutate({ action: "create", ...draft, publicClient }); };
  const input = (key: keyof Draft, title: string, placeholder: string, type = "text") =>
    <label className="block text-sm text-muted-foreground">{title}
      <input required className={fieldStyle} type={type} placeholder={placeholder} value={draft[key]}
        autoComplete={key === "clientSecret" ? "new-password" : "off"}
        onChange={event => setDraft(previous => ({ ...previous, [key]: event.target.value }))} />
    </label>;
  return <section className="space-y-5 border-t border-border pt-6">
    <div className="flex flex-wrap items-start justify-between gap-3">
      <div>
        <h2 className="flex items-center gap-2 text-lg font-semibold"><Globe2 className="h-5 w-5 text-muted-foreground" /> Workspace federation</h2>
        <p className="mt-1 max-w-2xl text-sm text-muted-foreground">Connect an OpenID Connect identity provider. Verify your email domain with DNS before allowing sign-in. Existing accounts are not linked by email alone.</p>
      </div>
      <div className="flex gap-2">
        <IconAction label="Refresh identity settings" variant="outline" disabled={busy} onClick={() => void refresh()}><RefreshCw className="h-4 w-4" /></IconAction>
        {providers !== null && <Button size="sm" disabled={busy} onClick={() => { setEditing(!editing); setDraft(blank); setPublicClient(false); }}>{editing ? "Cancel setup" : "Connect provider"}</Button>}
      </div>
    </div>
    {error && <p role="alert" className="rounded-md border border-destructive/40 p-3 text-sm text-destructive">{error}</p>}
    {providers === null && !error && <p role="status" className="text-sm text-muted-foreground">Loading workspace identity…</p>}
    {providers?.length === 0 && !editing && <div className="rounded-lg border border-border p-5">
      <p className="font-medium">No SSO providers configured</p>
      <p className="mt-1 text-sm text-muted-foreground">Your current sign-in methods remain unchanged. Connect a provider when you have its issuer URL and client credentials.</p>
    </div>}
    {editing && <form className="space-y-4 rounded-lg border border-border p-5" onSubmit={submit}>
      <h3 className="font-medium">New OpenID Connect provider</h3>
      <div className="grid gap-4 sm:grid-cols-2">
        {input("label", "Provider name", "Company login")}
        {input("domain", "Email domain", "example.com")}
        {input("issuer", "Issuer URL", "https://idp.example.com", "url")}
        {input("clientId", "Client ID", "Issued by the provider")}
        <label className="block text-sm text-muted-foreground">Client authentication
          <select className={fieldStyle} value={publicClient ? "public" : "confidential"}
            onChange={event => { setPublicClient(event.target.value === "public"); setDraft(previous => ({ ...previous, clientSecret: "" })); }}>
            <option value="confidential">Confidential client · Vault secret</option>
            <option value="public">Public client · PKCE only</option>
          </select>
        </label>
        {!publicClient && input("clientSecret", "Client secret", "Stored in AgentSam Vault", "password")}
      </div>
      <p className="text-xs text-muted-foreground">AgentSam creates a dedicated sign-in callback and DNS record. The secret is never returned to this screen.</p>
      <Button type="submit" disabled={busy}>{busy ? "Saving…" : "Create configuration"}</Button>
    </form>}
    {providers?.map(provider => {
      const active = !!provider.is_enabled && !!provider.credential_ready && !!provider.verified_at;
      return <article key={provider.id} className="space-y-4 rounded-lg border border-border p-5">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="min-w-0"><h3 className="font-medium">{provider.label}</h3><p className="break-all text-sm text-muted-foreground">{provider.domain} · {provider.issuer} · {provider.public_client ? 'Public client' : 'Vault-backed'}</p></div>
          <span className="rounded-md bg-muted px-2.5 py-1 text-xs font-medium">{active ? "Enabled" : !provider.credential_ready ? "Credential unavailable" : provider.verified_at ? "Verified · disabled" : "Awaiting verification"}</span>
        </div>
        <div className="grid gap-3 sm:grid-cols-2">
          <CopyValue label="DNS TXT record name" value={provider.txt_name} />
          <CopyValue label="DNS TXT record value" value={provider.challenge} />
        </div>
        <CopyValue label="OAuth redirect URI" value={provider.redirect_uri} />
        <p className="text-xs text-muted-foreground">Add the TXT record in your domain’s DNS settings (for example, Cloudflare DNS), and register this exact redirect URI with your identity provider.</p>
        <div className="flex flex-wrap gap-2">
          {!active && <Button variant="outline" size="sm" disabled={busy} onClick={() => void mutate({ action: "verify", id: provider.id })}>{provider.verified_at ? "Verify again" : "Verify domain & provider"}</Button>}
          {provider.is_enabled ? <Button variant="outline" size="sm" disabled={busy} onClick={() => void mutate({ action: "disable", id: provider.id })}>Disable sign-in</Button> :
            <Button size="sm" disabled={busy || !provider.verified_at || !provider.credential_ready}
              onClick={() => void mutate({ action: "enable", id: provider.id })}>Enable sign-in</Button>}
        </div>
      </article>;
    })}
    <p className="text-xs text-muted-foreground">SSO does not automatically grant workspace roles. Disabling a provider prevents new sign-ins; existing sessions must be revoked separately.</p>
  </section>;
}

export function SecurityIdentitySettings() {
  return <div className="space-y-8">
    <header className="space-y-2">
      <h1 className="flex items-center gap-2 text-xl font-semibold"><ShieldCheck className="h-6 w-6 text-primary" /> Security & identity</h1>
      <p className="text-sm text-muted-foreground">Manage account authentication, device approvals and workspace login providers.</p>
      <div className="grid gap-3 sm:grid-cols-2">
        <a className="flex items-center gap-3 rounded-lg border border-border p-3 hover:bg-muted/50" href="/admin/settings/general?view=account">
          <KeyRound className="h-5 w-5 text-muted-foreground" /><span className="flex-1 text-sm">Password & account recovery</span><ArrowRight className="h-4 w-4" />
        </a>
        <a className="flex items-center gap-3 rounded-lg border border-border p-3 hover:bg-muted/50" href="/admin/settings/connections">
          <ShieldCheck className="h-5 w-5 text-muted-foreground" /><span className="flex-1 text-sm">Devices & active sessions</span><ArrowRight className="h-4 w-4" />
        </a>
      </div>
    </header>
    <PasskeysSettings />
    <WorkspaceSso />
  </div>;
}
