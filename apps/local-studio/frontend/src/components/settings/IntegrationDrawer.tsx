import { useEffect, useState } from "react";
import * as DialogPrimitive from "@radix-ui/react-dialog";
import { Cloud, ExternalLink, Loader2, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import type { CloudflareCapabilityOption, OAuthConnectionRecord } from "./types";

function formatDate(epoch: number | null | undefined) {
  if (!epoch) return "Not available";
  return new Intl.DateTimeFormat(undefined, { dateStyle: "medium", timeStyle: "short" }).format(new Date(epoch * 1000));
}
const priorityCapabilityIds = ["cloudflare.analytics", "cloudflare.workers.observability", "cloudflare.basin.read"];
function CapabilityOption({ capability, selected, busy, onChange }: {
  capability: CloudflareCapabilityOption; selected: boolean; busy: boolean;
  onChange: (id: string, checked: boolean) => void;
}) {
  return (
    <label className="flex cursor-pointer items-start gap-3 rounded-xl bg-card px-3 py-3 shadow-hairline has-[:disabled]:cursor-default">
      <input type="checkbox" className="mt-0.5 size-4 shrink-0 accent-current"
        checked={capability.granted || selected} disabled={capability.granted || busy}
        onChange={(event) => onChange(capability.id, event.currentTarget.checked)} />
      <span className="min-w-0 flex-1">
        <span className="block text-sm font-medium text-foreground">{capability.label}</span>
        <span className="mt-1 block text-xs text-muted-foreground">
          {capability.granted ? "Already authorized" : capability.access_mode === "read_only" ? "Read-only access" : "Read and write access"}
        </span>
      </span>
      {capability.granted ? <span className="shrink-0 rounded-full bg-accent/10 px-2 py-1 text-[11px] font-medium text-accent">Granted</span> : null}
    </label>
  );
}

export function IntegrationDrawer({ open, connection, busy, initialSelectedCapabilities = [], onOpenChange, onConnect, onDisconnect }: {
  open: boolean; connection: OAuthConnectionRecord | null; busy: boolean;
  initialSelectedCapabilities?: string[];
  onOpenChange: (open: boolean) => void; onConnect: (capabilities?: string[]) => void;
  onDisconnect: () => Promise<void>;
}) {
  const [confirmDisconnect, setConfirmDisconnect] = useState(false);
  const [selectedCapabilities, setSelectedCapabilities] = useState<string[]>([]);
  const connected = connection?.status === "connected";
  const details = connection?.connection;
  const plugin = connection?.plugin;
  const capabilities = connection?.capabilities || [];
  const primaryCapabilities = priorityCapabilityIds
    .map((id) => capabilities.find((capability) => capability.id === id))
    .filter((capability): capability is CloudflareCapabilityOption => Boolean(capability));
  const otherCapabilities = capabilities.filter((capability) => !priorityCapabilityIds.includes(capability.id));

  useEffect(() => {
    if (open) setSelectedCapabilities(initialSelectedCapabilities);
  }, [open, details?.connection_id, initialSelectedCapabilities]);

  const toggleCapability = (id: string, checked: boolean) => {
    setSelectedCapabilities((current) => checked
      ? [...new Set([...current, id])]
      : current.filter((value) => value !== id));
  };

  return (
    <DialogPrimitive.Root open={open} onOpenChange={(next) => {
      if (!next) { setConfirmDisconnect(false); setSelectedCapabilities([]); }
      onOpenChange(next);
    }}>
      <DialogPrimitive.Portal>
        <DialogPrimitive.Overlay className="fixed inset-0 z-50 bg-ink/70 data-[state=closed]:opacity-0 data-[state=open]:opacity-100 motion-safe:transition-opacity motion-safe:duration-150" />
        <DialogPrimitive.Content className="fixed inset-y-0 right-0 z-50 flex w-full max-w-md flex-col bg-card shadow-hairline data-[state=closed]:translate-x-full data-[state=open]:translate-x-0 motion-safe:transition-transform motion-safe:duration-300 motion-safe:ease-out">
          <header className="flex items-start justify-between gap-4 border-b border-border p-5">
            <div className="flex min-w-0 items-center gap-3">
              <span className="flex size-11 shrink-0 items-center justify-center rounded-xl bg-muted text-accent shadow-hairline">
                <Cloud className="size-5" aria-hidden="true" />
              </span>
              <div className="min-w-0">
                <DialogPrimitive.Title className="text-lg font-medium tracking-tight">Cloudflare</DialogPrimitive.Title>
                <DialogPrimitive.Description className="mt-1 text-sm text-muted-foreground">
                  One account connection for AgentSam services and optional permissions
                </DialogPrimitive.Description>
              </div>
            </div>
            <DialogPrimitive.Close asChild>
              <Button type="button" variant="ghost" size="icon" aria-label="Close details">
                <X className="size-4" aria-hidden="true" />
              </Button>
            </DialogPrimitive.Close>
          </header>

          <div className="flex-1 space-y-6 overflow-y-auto p-5">
            <section className="rounded-2xl bg-muted p-4 shadow-hairline">
              <div className="flex items-center justify-between gap-3">
                <div>
                  <p className="text-xs font-medium uppercase tracking-wider text-muted-foreground">Connection</p>
                  <p className="mt-2 text-base font-medium text-foreground">{connected ? "Connected" : "Not connected"}</p>
                </div>
                <span className={connected
                  ? "rounded-full bg-accent/10 px-2.5 py-1 text-xs font-medium text-accent"
                  : "rounded-full bg-card px-2.5 py-1 text-xs text-muted-foreground shadow-hairline"}>
                  {connected ? "Active" : "Available"}
                </span>
              </div>
            </section>

            <section aria-labelledby="cloudflare-health-heading">
              <h3 id="cloudflare-health-heading" className="text-sm font-medium text-foreground">Provider health</h3>
              <dl className="mt-3 divide-y divide-border rounded-2xl bg-muted px-4 shadow-hairline">
                <div className="flex items-center justify-between gap-4 py-3">
                  <dt className="text-sm text-muted-foreground">Latest evidence</dt>
                  <dd className="text-sm font-medium capitalize text-foreground">{(plugin?.health_status || "unknown").replaceAll("_", " ")}</dd>
                </div>
                <div className="flex items-center justify-between gap-4 py-3">
                  <dt className="text-sm text-muted-foreground">Checked</dt>
                  <dd className="text-right text-sm text-foreground">{formatDate(plugin?.last_health_at)}</dd>
                </div>
                {plugin?.avg_latency_ms != null ? (
                  <div className="flex items-center justify-between gap-4 py-3">
                    <dt className="text-sm text-muted-foreground">Average latency</dt>
                    <dd className="text-sm tabular-nums text-foreground">{Math.round(plugin.avg_latency_ms)} ms</dd>
                  </div>
                ) : null}
              </dl>
            </section>

            {details ? (
              <section aria-labelledby="cloudflare-details-heading">
                <h3 id="cloudflare-details-heading" className="text-sm font-medium text-foreground">Authorization details</h3>
                <dl className="mt-3 divide-y divide-border rounded-2xl bg-muted px-4 shadow-hairline">
                  <div className="flex items-start justify-between gap-4 py-3">
                    <dt className="text-sm text-muted-foreground">Account ID</dt>
                    <dd className="max-w-56 break-all text-right text-xs text-foreground">{details.cloudflare_account_id || "Selected during consent"}</dd>
                  </div>
                  <div className="flex items-center justify-between gap-4 py-3">
                    <dt className="text-sm text-muted-foreground">Granted scopes</dt>
                    <dd className="text-sm tabular-nums text-foreground">{details.scopes.length}</dd>
                  </div>
                  <div className="flex items-center justify-between gap-4 py-3">
                    <dt className="text-sm text-muted-foreground">Updated</dt>
                    <dd className="text-right text-sm text-foreground">{formatDate(details.updated_at)}</dd>
                  </div>
                  <div className="flex items-center justify-between gap-4 py-3">
                    <dt className="text-sm text-muted-foreground">Expires</dt>
                    <dd className="text-right text-sm text-foreground">{formatDate(details.expires_at)}</dd>
                  </div>
                </dl>
              </section>
            ) : (
              <p className="text-sm leading-relaxed text-muted-foreground">
                Connect once. Optional permissions can be added later without creating another Cloudflare connection.
              </p>
            )}

            <section aria-labelledby="cloudflare-permissions-heading">
              <h3 id="cloudflare-permissions-heading" className="text-sm font-medium text-foreground">Optional Cloudflare permissions</h3>
              <p className="mt-1 text-xs leading-relaxed text-muted-foreground">
                Select only what AgentSam should use. All selected capabilities are requested together in one Cloudflare consent screen; existing grants are preserved.
              </p>
              {capabilities.length ? (
                <div className="mt-3 space-y-2">
                  {primaryCapabilities.map((capability) => (
                    <CapabilityOption key={capability.id} capability={capability}
                      selected={selectedCapabilities.includes(capability.id)} busy={busy} onChange={toggleCapability} />
                  ))}
                  {otherCapabilities.length ? (
                    <details className="rounded-xl bg-muted p-3">
                      <summary className="cursor-pointer text-sm font-medium text-foreground">
                        More Cloudflare capabilities ({otherCapabilities.length})
                      </summary>
                      <div className="mt-3 space-y-2">
                        {otherCapabilities.map((capability) => (
                          <CapabilityOption key={capability.id} capability={capability}
                            selected={selectedCapabilities.includes(capability.id)} busy={busy} onChange={toggleCapability} />
                        ))}
                      </div>
                    </details>
                  ) : null}
                </div>
              ) : (
                <p className="mt-3 rounded-xl bg-muted p-3 text-sm text-muted-foreground">The Cloudflare permission catalog is not available right now.</p>
              )}
              {selectedCapabilities.length ? (
                <p className="mt-3 text-xs text-muted-foreground">
                  {selectedCapabilities.length} optional capability{selectedCapabilities.length === 1 ? "" : "ies"} selected.
                </p>
              ) : null}
            </section>
          </div>

          <footer className="border-t border-border p-5">
            {connected ? (
              confirmDisconnect ? (
                <div className="space-y-3 rounded-xl bg-destructive/10 p-3">
                  <p className="text-sm text-foreground">Disconnect this Cloudflare account from AgentSam?</p>
                  <div className="flex flex-wrap justify-end gap-2">
                    <Button type="button" variant="ghost" size="sm" onClick={() => setConfirmDisconnect(false)}>Cancel</Button>
                    <Button type="button" variant="destructive" size="sm" disabled={busy} onClick={() => void onDisconnect()}>
                      {busy ? <Loader2 className="size-4 animate-spin" aria-hidden="true" /> : null}
                      Confirm disconnect
                    </Button>
                  </div>
                </div>
              ) : (
                <div className="space-y-3">
                  {selectedCapabilities.length ? (
                    <Button type="button" className="w-full" disabled={busy} onClick={() => onConnect(selectedCapabilities)}>
                      {busy ? <Loader2 className="size-4 animate-spin" aria-hidden="true" /> : null}
                      Authorize {selectedCapabilities.length} selected
                      <ExternalLink className="size-4" aria-hidden="true" />
                    </Button>
                  ) : null}
                  <div className="flex flex-wrap justify-end gap-2">
                    <Button type="button" variant="ghost" onClick={() => setConfirmDisconnect(true)}>Disconnect</Button>
                    <Button type="button" variant="outline" onClick={() => onConnect([])} disabled={busy}>
                      Reconnect Cloudflare <ExternalLink className="size-4" aria-hidden="true" />
                    </Button>
                  </div>
                </div>
              )
            ) : (
              <Button type="button" className="w-full" onClick={() => onConnect(selectedCapabilities)} disabled={busy || !connection?.available}>
                {busy ? <Loader2 className="size-4 animate-spin" aria-hidden="true" /> : null}
                {busy ? "Opening Cloudflare…" : selectedCapabilities.length ? "Connect with selected access" : "Connect Cloudflare"}
                {!busy ? <ExternalLink className="size-4" aria-hidden="true" /> : null}
              </Button>
            )}
          </footer>
        </DialogPrimitive.Content>
      </DialogPrimitive.Portal>
    </DialogPrimitive.Root>
  );
}
