import { useCallback, useEffect, useState } from "react";
import * as DialogPrimitive from "@radix-ui/react-dialog";
import { KeyRound, Loader2, RefreshCw, ShieldCheck, Trash2, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input, SecretInput } from "@/components/ui/input";
import {
  accountInventoryRequest,
  vaultRequest,
  type AccountInventoryPayload,
} from "@/lib/vault/client";
import { needsDeviceKeySetup } from "@/lib/security/passkeys";
import type { VaultSecret } from "./types";

const SERVICE_LABELS: Record<string, string> = {
  openai: "OpenAI",
  meta: "Meta Model API",
  anthropic: "Anthropic",
  gemini: "Gemini",
  google: "Gemini",
  xai: "xAI / Grok",
  grok: "xAI / Grok",
  cursor: "Cursor",
  cloudflare: "Cloudflare",
  completeful: "Completeful",
  meshy: "Meshy",
  resend: "Resend",
  tavily: "Tavily",
  github: "GitHub",
  other: "Other",
};

const MODEL_PROVIDER_IDS = new Set(["meta", "openai", "anthropic", "gemini", "xai", "cursor", "cloudflare"]);

function canonicalProvider(service: string): string {
  const id = String(service || "").trim().toLowerCase();
  if (id === "google") return "gemini";
  if (id === "grok") return "xai";
  return id;
}

function providerStatus(
  secret: VaultSecret,
  inventory: AccountInventoryPayload | null,
  selected: boolean,
): string {
  const provider = canonicalProvider(secret.service);
  if (provider === "cloudflare" && secret.name === "CLOUDFLARE_BASIN_SQL_TOKEN") {
    if (secret.validation_status === "connected") return "Basin SQL verified";
    if (secret.validation_status === "auth_error") return "Basin SQL permission denied";
    if (secret.validation_status === "degraded") return "Basin SQL check failed";
    return "Basin SQL · Not checked";
  }
  if (provider === "completeful" || provider === "cloudflare") {
    if (secret.validation_status === "connected") return "Connected";
    if (secret.validation_status === "auth_error") return "Authentication failed";
    if (secret.validation_status === "degraded") return "Connection check failed";
    return "Not checked";
  }
  if (provider === "resend") {
    if (!selected) return "Not selected";
    if (secret.validation_status === "connected") return "Connected · sender verified";
    if (secret.validation_status === "auth_error") return "Authentication failed";
    if (secret.validation_status === "degraded") return "Connection check failed";
    return "Selected · not checked";
  }
  if (!MODEL_PROVIDER_IDS.has(provider)) return "Not checked";
  if (!selected) return "Not selected";
  if (!inventory) return "Not checked";
  const discovery = inventory.discovery?.[provider];
  if (discovery?.ok === true) {
    const count = (inventory.availableModels || []).filter((model) => model.provider === provider).length;
    return `Connected · ${count} model${count === 1 ? "" : "s"}`;
  }
  if (discovery?.error === "provider_credential_rejected") {
    return `${SERVICE_LABELS[provider] || provider} rejected this key`;
  }
  return "Not checked";
}

function formatUnixDate(epoch: number | string | null | undefined) {
  if (epoch == null || epoch === "") return "—";
  const seconds = typeof epoch === "number" ? epoch : Number(epoch);
  if (!Number.isFinite(seconds) || seconds <= 0) return "—";
  const ms = seconds < 1e12 ? seconds * 1000 : seconds;
  const date = new Date(ms);
  if (Number.isNaN(date.getTime())) return "—";
  try {
    return new Intl.DateTimeFormat(undefined, { dateStyle: "medium" }).format(date);
  } catch {
    return "—";
  }
}

export function ApiKeysTable({
  refreshToken = 0,
  onChanged,
}: {
  refreshToken?: number;
  onChanged?: () => void;
}) {
  const [secrets, setSecrets] = useState<VaultSecret[]>([]);
  const [inventory, setInventory] = useState<AccountInventoryPayload | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [revoking, setRevoking] = useState<string | null>(null);
  const [confirmId, setConfirmId] = useState<string | null>(null);
  const [testingId, setTestingId] = useState<string | null>(null);
  const [resendSetupId, setResendSetupId] = useState<string | null>(null);
  const [resendSenderEmail, setResendSenderEmail] = useState("");
  const [resendInboundSecret, setResendInboundSecret] = useState("");
  const [resendOutboundSecret, setResendOutboundSecret] = useState("");
  const [savingResend, setSavingResend] = useState(false);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const response = await vaultRequest<{ error?: string; secrets?: VaultSecret[] }>("/api/vault/secrets");
      if (!response.ok) throw new Error(response.data.error || `Could not load secrets (${response.status})`);
      setSecrets(Array.isArray(response.data.secrets) ? response.data.secrets : []);
      try {
        const inventoryResponse = await accountInventoryRequest();
        setInventory(inventoryResponse.ok && inventoryResponse.data.ok !== false ? inventoryResponse.data : null);
      } catch {
        setInventory(null);
      }
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "Could not load secrets");
      setInventory(null);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load, refreshToken]);

  async function revoke(id: string) {
    setRevoking(id);
    setError(null);
    try {
      const response = await vaultRequest<{ error?: string }>(
        `/api/vault/secrets/${encodeURIComponent(id)}`,
        { method: "DELETE" },
      );
      if (!response.ok) throw new Error(response.data.error || "Could not revoke secret");
      setConfirmId(null);
      await load();
      onChanged?.();
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "Could not revoke secret");
    } finally {
      setRevoking(null);
    }
  }

  async function setDefaultConnection(provider: string, id: string) {
    setError(null);
    if (provider === "resend") {
      setResendSetupId(id);
      setResendSenderEmail("");
      setResendInboundSecret("");
      setResendOutboundSecret("");
      return;
    }
    try {
      const response = await vaultRequest<{ error?: string }>(
        `/api/vault/providers/${encodeURIComponent(provider)}/connection`,
        { method: "POST", body: { credential_id: id } },
      );
      if (!response.ok) {
        const detail = response.data.error || "connection_failed";
        if (provider === "resend" && detail === "resend_sender_email_required") {
          throw new Error("Add the Resend key again with its verified sender address to connect it.");
        }
        throw new Error(detail || `Could not select ${provider} connection`);
      }
      await load();
      onChanged?.();
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : `Could not select ${provider} connection`);
    }
  }

  async function confirmResendConnection() {
    if (!resendSetupId) return;
    if (!resendSenderEmail.trim()) {
      setError("Enter a verified sender address for Resend.");
      return;
    }
    setSavingResend(true);
    setError(null);
    try {
      const response = await vaultRequest<{ error?: string }>("/api/vault/providers/resend/connection", {
        method: "POST",
        body: {
          credential_id: resendSetupId,
          from_email: resendSenderEmail.trim().toLowerCase(),
          ...(resendInboundSecret.trim() ? { inbound_webhook_secret: resendInboundSecret.trim() } : {}),
          ...(resendOutboundSecret.trim() ? { outbound_webhook_secret: resendOutboundSecret.trim() } : {}),
        },
      });
      if (!response.ok) throw new Error(response.data.error || "Could not connect Resend");
      setResendSetupId(null);
      setResendSenderEmail("");
      setResendInboundSecret("");
      setResendOutboundSecret("");
      await load();
      onChanged?.();
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "Could not connect Resend");
    } finally {
      setSavingResend(false);
    }
  }

  async function testConnection(id: string) {
    setTestingId(id);
    setError(null);
    try {
      const response = await vaultRequest<{ error?: string; status?: string; action?: string }>(
        `/api/vault/secrets/${encodeURIComponent(id)}/test`,
        { method: "POST" },
      );
      if (!response.ok) throw new Error(response.data.action || response.data.error || "Provider connection check failed");
      await load();
      onChanged?.();
    } catch (caught) {
      const message = caught instanceof Error ? caught.message : "Provider connection check failed";
      await load();
      setError(message);
    } finally {
      setTestingId(null);
    }
  }

  if (loading) {
    return (
      <div className="flex min-h-56 items-center justify-center rounded-2xl bg-card shadow-hairline">
        <Loader2 className="size-5 animate-spin text-muted-foreground" aria-label="Loading secrets" />
      </div>
    );
  }

  const selectedProviders = new Set<string>();

  return (
    <div>
      {error ? (
        <div role="alert" className="mb-4 rounded-xl bg-destructive/10 px-4 py-3 text-sm text-destructive">
          {error}
          {needsDeviceKeySetup(error) ? (
            <button type="button" className="ml-2 font-medium underline underline-offset-2"
              onClick={() => window.dispatchEvent(new CustomEvent("agentsam:navigate", { detail: { to: "/admin/settings/general?view=security" } }))}>
              Open Security
            </button>
          ) : null}
        </div>
      ) : null}

      {secrets.length === 0 ? (
        <div className="rounded-2xl bg-card p-8 text-center shadow-hairline">
          <span className="mx-auto flex size-11 items-center justify-center rounded-xl bg-muted text-accent shadow-hairline">
            <KeyRound className="size-5" aria-hidden="true" />
          </span>
          <h2 className="mt-4 text-base font-medium text-foreground">No secrets yet</h2>
          <p className="mt-2 text-sm text-muted-foreground">
            Add a provider key or token. Names are free-form; storage is account-scoped.
          </p>
        </div>
      ) : (
        <div className="overflow-hidden rounded-2xl bg-card shadow-hairline">
          <div className="hidden grid-cols-[minmax(0,1.4fr)_minmax(0,0.9fr)_minmax(0,1fr)_9rem_12rem] gap-4 border-b border-border px-5 py-3 text-xs font-medium uppercase tracking-wider text-muted-foreground md:grid">
            <span>Name</span>
            <span>Service</span>
            <span>Secret</span>
            <span>Updated</span>
            <span className="text-right">Action</span>
          </div>
          <ul className="divide-y divide-border">
            {secrets.map((secret) => {
              const providerId = canonicalProvider(secret.service);
              const basin = providerId === "cloudflare" && secret.name === "CLOUDFLARE_BASIN_SQL_TOKEN";
              const selected = !basin && (MODEL_PROVIDER_IDS.has(providerId)
                ? !selectedProviders.has(providerId)
                : secret.is_default_connection === true);
              if (MODEL_PROVIDER_IDS.has(providerId) && selected) selectedProviders.add(providerId);
              const service = SERVICE_LABELS[String(secret.service || "").toLowerCase()]
                || SERVICE_LABELS[providerId]
                || secret.service
                || "—";
              const status = providerStatus(secret, inventory, selected);
              const confirming = confirmId === secret.id;
              return (
                <li
                  key={secret.id}
                  className="grid gap-4 px-5 py-4 md:grid-cols-[minmax(0,1.4fr)_minmax(0,0.9fr)_minmax(0,1fr)_9rem_12rem] md:items-center"
                >
                  <div className="flex min-w-0 items-center gap-3">
                    <span className="flex size-9 shrink-0 items-center justify-center rounded-lg bg-muted text-accent">
                      <ShieldCheck className="size-4" aria-hidden="true" />
                    </span>
                    <div className="min-w-0">
                      <p className="truncate text-sm font-medium text-foreground">{secret.name}</p>
                      <p className="mt-0.5 text-xs text-muted-foreground md:hidden">{service}</p>
                      <p className="mt-0.5 text-xs text-muted-foreground">{status}</p>
                    </div>
                  </div>
                  <div className="hidden min-w-0 md:block">
                    <p className="text-sm text-muted-foreground">{service}</p>
                    <p className="mt-0.5 truncate text-xs text-muted-foreground">{status}</p>
                  </div>
                  <p className=" text-sm text-muted-foreground">
                    {secret.last4 ? `•••• ${secret.last4}` : "Encrypted"}
                    {secret.crypto_format === "asrust-v1" && <span className="mt-1 block text-xs text-muted-foreground">ASRust custody</span>}
                  </p>
                  <p className="text-sm text-muted-foreground">{formatUnixDate(secret.updated_at)}</p>
                  <div className="flex flex-wrap justify-start gap-1 md:justify-end">
                    {providerId === "completeful" || providerId === "resend" || (providerId === "cloudflare" && secret.type !== "credential") ? (
                      <>
                        <Button
                          type="button"
                          variant="ghost"
                          size="sm"
                          disabled={testingId === secret.id || revoking === secret.id || (providerId === "resend" && !secret.is_default_connection)}
                          onClick={() => void testConnection(secret.id)}
                        >
                          {testingId === secret.id ? <Loader2 className="size-3.5 animate-spin" /> : <RefreshCw className="size-3.5" />}
                          Test
                        </Button>
                        {basin ? (
                          <span className="inline-flex h-8 items-center px-2 text-xs text-muted-foreground">Analytics</span>
                        ) : secret.is_default_connection ? (
                          <span className="inline-flex h-8 items-center rounded-md px-2 text-xs font-medium text-muted-foreground">Default</span>
                        ) : (
                          <Button type="button" variant="ghost" size="sm" onClick={() => void setDefaultConnection(providerId, secret.id)}>
                            Use
                          </Button>
                        )}
                      </>
                    ) : null}
                    {confirming ? (
                      <>
                        <Button type="button" variant="ghost" size="sm" onClick={() => setConfirmId(null)}>
                          Cancel
                        </Button>
                        <Button
                          type="button"
                          variant="destructive"
                          size="sm"
                          disabled={revoking === secret.id}
                          onClick={() => void revoke(secret.id)}
                        >
                          {revoking === secret.id ? <Loader2 className="size-3.5 animate-spin" /> : null}
                          Confirm
                        </Button>
                      </>
                    ) : (
                      <Button type="button" variant="ghost" size="sm" onClick={() => setConfirmId(secret.id)}>
                        <Trash2 className="size-3.5" aria-hidden="true" />
                        Revoke
                      </Button>
                    )}
                  </div>
                </li>
              );
            })}
          </ul>
        </div>
      )}
      <DialogPrimitive.Root open={Boolean(resendSetupId)} onOpenChange={(open) => { if (!open && !savingResend) setResendSetupId(null); }}>
        <DialogPrimitive.Portal>
          <DialogPrimitive.Overlay className="fixed inset-0 z-50 bg-black/45 backdrop-blur-[2px]" />
          <DialogPrimitive.Content className="fixed left-1/2 top-1/2 z-50 w-[min(92vw,460px)] -translate-x-1/2 -translate-y-1/2 rounded-2xl border border-border bg-card p-6 shadow-2xl focus:outline-none">
            <div className="flex items-start justify-between gap-4">
              <div>
                <DialogPrimitive.Title className="text-base font-semibold text-foreground">Connect existing Resend key</DialogPrimitive.Title>
                <DialogPrimitive.Description className="mt-1 text-xs leading-relaxed text-muted-foreground">
                  Select the verified sender and optionally attach Resend webhook signing secrets. All credentials are stored in the account Vault; only references are retained by the connection.
                </DialogPrimitive.Description>
              </div>
              <DialogPrimitive.Close asChild>
                <button type="button" aria-label="Close" disabled={savingResend} className="rounded-md p-1 text-muted-foreground hover:bg-muted hover:text-foreground disabled:opacity-50"><X className="size-4" /></button>
              </DialogPrimitive.Close>
            </div>
            <div className="mt-5 space-y-4">
              <label className="block space-y-2 text-sm font-medium text-foreground">
                <span>Verified sender address</span>
                <Input type="email" value={resendSenderEmail} onChange={(event) => setResendSenderEmail(event.target.value)} placeholder="notifications@your-domain.com" autoComplete="email" required />
              </label>
              <label className="block space-y-2 text-sm font-medium text-foreground">
                <span>Inbound email webhook signing secret <span className="font-normal text-muted-foreground">(Optional)</span></span>
                <SecretInput revealed={false} value={resendInboundSecret} onChange={(event) => setResendInboundSecret(event.target.value)} placeholder="whsec_…" className="h-10" />
                <span className="block text-xs font-normal text-muted-foreground">From the Resend inbound webhook configuration. Leave blank if it is not configured yet.</span>
              </label>
              <label className="block space-y-2 text-sm font-medium text-foreground">
                <span>Outbound delivery webhook signing secret <span className="font-normal text-muted-foreground">(Optional)</span></span>
                <SecretInput revealed={false} value={resendOutboundSecret} onChange={(event) => setResendOutboundSecret(event.target.value)} placeholder="whsec_…" className="h-10" />
                <span className="block text-xs font-normal text-muted-foreground">From the Resend delivery-status webhook configuration. Leave blank if it is not configured yet.</span>
              </label>
            </div>
            <div className="mt-6 flex justify-end gap-2">
              <Button type="button" variant="outline" disabled={savingResend} onClick={() => setResendSetupId(null)}>Cancel</Button>
              <Button type="button" disabled={savingResend || !resendSenderEmail.trim()} onClick={() => void confirmResendConnection()}>
                {savingResend ? <Loader2 className="size-4 animate-spin" /> : null}
                Connect Resend
              </Button>
            </div>
          </DialogPrimitive.Content>
        </DialogPrimitive.Portal>
      </DialogPrimitive.Root>
    </div>
  );
}
