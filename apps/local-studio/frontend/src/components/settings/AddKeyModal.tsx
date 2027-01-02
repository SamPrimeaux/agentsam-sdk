import { useEffect, useState } from "react";
import * as DialogPrimitive from "@radix-ui/react-dialog";
import { Eye, EyeOff, KeyRound, Loader2, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input, SecretInput } from "@/components/ui/input";
import { vaultRequest } from "@/lib/vault/client";

type RegisteredService = { value: string; label: string; kind: string };

/** Account vault services are served by the same D1 registry that validates saves. */
/**
 * Slide-in drawer to add a provider BYOK secret (account vault).
 * Pattern aligned with IntegrationDrawer — not a centered modal.
 */
export function AddKeyModal({
  open,
  onOpenChange,
  onSaved,
  initialService = "openai",
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onSaved: () => void;
  initialService?: string;
}) {
  const [service, setService] = useState("");
  const [services, setServices] = useState<RegisteredService[]>([]);
  const [servicesLoading, setServicesLoading] = useState(false);
  const [name, setName] = useState("");
  const [value, setValue] = useState("");
  const [selectResend, setSelectResend] = useState(false);
  const [senderEmail, setSenderEmail] = useState("");
  const [inboundWebhookSecret, setInboundWebhookSecret] = useState("");
  const [outboundWebhookSecret, setOutboundWebhookSecret] = useState("");
  const [showValue, setShowValue] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!open) return;
    setError(null);
    setName("");
    setValue("");
    setSenderEmail("");
    setInboundWebhookSecret("");
    setOutboundWebhookSecret("");
    setShowValue(false);
    setSelectResend(false);
    setService(initialService);
  }, [open, initialService]);

  useEffect(() => {
    if (!open) return;
    let cancelled = false;
    setServicesLoading(true);
    void vaultRequest<{ services?: Array<{ service_name: string; label: string; kind: string }> }>(
      "/api/vault/services"
    ).then((result) => {
      if (cancelled) return;
      if (!result.ok || !Array.isArray(result.data.services)) {
        setError("Provider registry unavailable. Existing keys were not changed.");
        setServices([]);
        return;
      }
      const registered = result.data.services.map(row => ({
        value: row.service_name, label: row.label || row.service_name, kind: row.kind || "other",
      }));
      setServices(registered);
      setService(registered.some(row => row.value === initialService)
        ? initialService : "");
    }).catch(() => {
      if (!cancelled) {
        setServices([]);
        setError("Provider registry unavailable. Existing keys were not changed.");
      }
    }).finally(() => { if (!cancelled) setServicesLoading(false); });
    return () => { cancelled = true; };
  }, [open, initialService]);

  async function save(event: React.FormEvent) {
    event.preventDefault();
    const secretName = name.trim();
    if (!secretName) {
      setError("Name is required — pick any label you will recognize later.");
      return;
    }
    if (service === "resend" && selectResend && !/^[^\s@<>]+@[^\s@<>]+\.[^\s@<>]+$/.test(senderEmail.trim())) {
      setError("Enter a sender address on a domain verified in your Resend account.");
      return;
    }
    setSaving(true);
    setError(null);
    try {
      const response = await vaultRequest<{ error?: string; vault_item_id?: string }>("/api/vault/secrets", {
        method: "POST",
        body: {
          service_name: service,
          secret_name: secretName,
          secret_type: "api_key",
          value,
          description: secretName,
        },
      });
      if (!response.ok) {
        const code = response.data.error || "";
        const friendly: Record<string, string> = {
          vault_secret_exists: "That label already exists for this provider. Use Replace in Provider secrets to rotate it.",
          provider_not_available: "That provider isn't available for your workspace yet.",
          internal_error: "We couldn't save this key. Nothing was stored. Please try again.",
        };
        throw new Error(friendly[code] || (code && !/^[a-z_]+$/.test(code) ? code : "We couldn't save this key. Please try again."));
      }
      if (service === "resend" && selectResend) {
        const connection = await vaultRequest<{ error?: string }>("/api/vault/providers/resend/connection", {
          method: "POST",
          body: {
            credential_id: response.data.vault_item_id,
            from_email: senderEmail.trim().toLowerCase(),
            ...(inboundWebhookSecret.trim() ? { inbound_webhook_secret: inboundWebhookSecret.trim() } : {}),
            ...(outboundWebhookSecret.trim() ? { outbound_webhook_secret: outboundWebhookSecret.trim() } : {}),
          },
        });
        if (!connection.ok) {
          throw new Error(`Your key was saved, but the Resend connection was not selected: ${connection.data.error || "connection_failed"}`);
        }
      }
      setValue("");
      setSenderEmail("");
      setInboundWebhookSecret("");
      setOutboundWebhookSecret("");
      onSaved();
      onOpenChange(false);
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "Could not save secret");
    } finally {
      setSaving(false);
    }
  }

  const selectedLabel = services.find((item) => item.value === service)?.label || "Provider";

  return (
    <DialogPrimitive.Root open={open} onOpenChange={onOpenChange}>
      <DialogPrimitive.Portal>
        <DialogPrimitive.Overlay className="fixed inset-0 z-50 bg-ink/70 data-[state=closed]:opacity-0 data-[state=open]:opacity-100 motion-safe:transition-opacity motion-safe:duration-150" />
        <DialogPrimitive.Content className="fixed left-1/2 top-1/2 z-50 flex max-h-[min(42rem,calc(100dvh-2rem))] w-[min(42rem,calc(100vw-2rem))] -translate-x-1/2 -translate-y-1/2 flex-col overflow-hidden rounded-2xl border border-border bg-card shadow-2xl data-[state=closed]:scale-[0.98] data-[state=closed]:opacity-0 data-[state=open]:scale-100 data-[state=open]:opacity-100 motion-safe:transition-all motion-safe:duration-200">
          <header className="flex shrink-0 items-start justify-between gap-4 border-b border-border p-5">
            <div className="flex min-w-0 items-center gap-3">
              <span className="flex size-11 shrink-0 items-center justify-center rounded-xl bg-muted text-accent shadow-hairline">
                <KeyRound className="size-5" aria-hidden="true" />
              </span>
              <div className="min-w-0">
                <DialogPrimitive.Title className="text-lg font-medium tracking-tight text-foreground">
                  Add provider secret
                </DialogPrimitive.Title>
                <DialogPrimitive.Description className="mt-1 text-sm leading-relaxed text-muted-foreground">
                  Encrypted to your account. Plaintext is never shown again after save.
                </DialogPrimitive.Description>
              </div>
            </div>
            <DialogPrimitive.Close asChild>
              <Button type="button" variant="ghost" size="icon" aria-label="Close">
                <X className="size-4" aria-hidden="true" />
              </Button>
            </DialogPrimitive.Close>
          </header>

          <form
            className="flex min-h-0 flex-1 flex-col"
            onSubmit={(event) => void save(event)}
          >
            <div className="flex-1 space-y-5 overflow-y-auto p-5">
              <label className="block space-y-2 text-sm font-medium text-foreground">
                <span>Provider</span>
                <select
                  value={service}
                  onChange={(event) => { setService(event.target.value); setName(""); setValue(""); setSenderEmail(""); setInboundWebhookSecret(""); setOutboundWebhookSecret(""); setSelectResend(false); setError(null); }}
                  disabled={servicesLoading || !services.length}
                  className="h-11 w-full rounded-lg bg-muted px-3 text-sm text-foreground shadow-hairline focus-visible:outline-none"
                >
                  <option value="">{servicesLoading?"Loading providers…":services.length?"Choose a provider":"No providers available"}</option>
                    {services.map((item) => (
                    <option key={item.value} value={item.value}>
                      {item.label}
                    </option>
                  ))}
                </select>
              </label>

              <label className="block space-y-2 text-sm font-medium text-foreground">
                <span>Label</span>
                <Input
                  value={name}
                  onChange={(event) => setName(event.target.value)}
                  placeholder={`${selectedLabel} production key`}
                  autoComplete="off"
                  required
                  autoFocus
                  maxLength={120}
                />
                <span className="block text-xs font-normal text-muted-foreground">
                  Any name you will recognize later — not shown to other accounts.
                </span>
              </label>

              {service === "resend" && <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={selectResend} onChange={(event) => setSelectResend(event.target.checked)}/>Use this key as the active Resend connection</label>}
              {service === "resend" && selectResend ? (
                <>
                  <label className="block space-y-2 text-sm font-medium text-foreground">
                    <span>Verified sender address</span>
                    <Input
                      type="email"
                      value={senderEmail}
                      onChange={(event) => setSenderEmail(event.target.value)}
                      placeholder="notifications@your-domain.com"
                      autoComplete="email"
                      required
                    />
                    <span className="block text-xs font-normal text-muted-foreground">
                      Must use a domain verified in this Resend account. AgentSam notifications will send from this address.
                    </span>
                  </label>
                  <label className="block space-y-2 text-sm font-medium text-foreground">
                    <span>Inbound email webhook signing secret <span className="font-normal text-muted-foreground">(Optional)</span></span>
                    <SecretInput
                      revealed={false}
                      value={inboundWebhookSecret}
                      onChange={(event) => setInboundWebhookSecret(event.target.value)}
                      placeholder="whsec_…"
                      className="h-11"
                    />
                    <span className="block text-xs font-normal text-muted-foreground">
                      From the Resend inbound webhook configuration. Saved in Vault; leave blank until the webhook is configured.
                    </span>
                  </label>
                  <label className="block space-y-2 text-sm font-medium text-foreground">
                    <span>Outbound delivery webhook signing secret <span className="font-normal text-muted-foreground">(Optional)</span></span>
                    <SecretInput
                      revealed={false}
                      value={outboundWebhookSecret}
                      onChange={(event) => setOutboundWebhookSecret(event.target.value)}
                      placeholder="whsec_…"
                      className="h-11"
                    />
                    <span className="block text-xs font-normal text-muted-foreground">
                      From the Resend delivery-status webhook configuration. Saved in Vault; leave blank until the webhook is configured.
                    </span>
                  </label>
                </>
              ) : null}

              <label className="block space-y-2 text-sm font-medium text-foreground">
                <span>API key</span>
                <div className="relative">
                  <SecretInput
                    revealed={showValue}
                    value={value}
                    onChange={(event) => setValue(event.target.value)}
                    placeholder={service === "completeful" ? "Paste your Completeful API key" : "Paste key or token"}
                    className="h-11 pr-12"
                    required
                    minLength={8}
                  />
                  <button
                    type="button"
                    className="absolute inset-y-0 right-0 flex w-11 items-center justify-center text-muted-foreground hover:text-foreground"
                    onClick={() => setShowValue((shown) => !shown)}
                    aria-label={showValue ? "Hide secret" : "Show secret"}
                  >
                    {showValue ? <EyeOff className="size-4" /> : <Eye className="size-4" />}
                  </button>
                </div>
                <span className="block text-xs font-normal text-muted-foreground">
                  Encrypted to your account. The value will not be shown again after saving.
                </span>
              </label>

              {error ? (
                <p
                  role="alert"
                  className="rounded-lg bg-destructive/10 px-3 py-2 text-sm text-destructive"
                >
                  {error}
                </p>
              ) : null}
            </div>

            <footer className="flex shrink-0 flex-wrap justify-end gap-2 border-t border-border p-5">
              <DialogPrimitive.Close asChild>
                <Button type="button" variant="ghost">
                  Cancel
                </Button>
              </DialogPrimitive.Close>
              <Button type="submit" disabled={saving || servicesLoading || !services.length || !service || value.trim().length < 8 || !name.trim() || (service === "resend" && selectResend && !/^[^\s@<>]+@[^\s@<>]+\.[^\s@<>]+$/.test(senderEmail.trim()))}>
                {saving ? <Loader2 className="size-4 animate-spin" aria-hidden="true" /> : null}
                {saving ? "Encrypting…" : "Save"}
              </Button>
            </footer>
          </form>
        </DialogPrimitive.Content>
      </DialogPrimitive.Portal>
    </DialogPrimitive.Root>
  );
}
