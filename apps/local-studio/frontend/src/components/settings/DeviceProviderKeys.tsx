import { useCallback, useState } from "react";
import { CheckCircle2, KeyRound, Loader2, RefreshCw, Trash2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { SecretInput } from "@/components/ui/input";
import {
  identitySessionExists,
  invokeLocalProvider,
  providerKeyDelete,
  providerKeySet,
  providerKeyStatus,
  providerKeySyncFromAccount,
  providerKeySyncToAccount,
  type ProviderKeyStatus,
} from "@/lib/desktop/tauri";
import { vaultRequest } from "@/lib/vault/client";
import { canonicalProviderId, planProviderSync } from "@/lib/vault/device-sync";
import { announceModelInventoryChanged } from "@/lib/work/model-inventory";
import type { StudioInventoryModel } from "@/lib/work/models";
import type { VaultSecret } from "./types";

const DEVICE_PROVIDERS = [
  { id: "openai", label: "OpenAI" },
  { id: "anthropic", label: "Anthropic" },
  { id: "gemini", label: "Gemini" },
  { id: "cursor", label: "Cursor" },
  { id: "xai", label: "xAI / Grok" },
] as const;

type DeviceProviderId = (typeof DEVICE_PROVIDERS)[number]["id"];
type InventoryPayload = {
  providers?: Array<{ id: string; configured?: boolean; source?: string | null }>;
  availableModels?: StudioInventoryModel[];
  discovery?: Record<string, { ok?: boolean; error?: string | null }>;
};
type ProviderState = {
  exists: boolean;
  accountExists: boolean;
  synced: boolean;
  machineAvailable: boolean;
  checking: boolean;
  message: string | null;
  rejected: boolean;
};

const EMPTY_STATE: ProviderState = {
  exists: false,
  accountExists: false,
  synced: false,
  machineAvailable: false,
  checking: false,
  message: null,
  rejected: false,
};

function accountSecretsByProvider(secrets: VaultSecret[]): Map<DeviceProviderId, VaultSecret> {
  const supported = new Set<DeviceProviderId>(DEVICE_PROVIDERS.map((provider) => provider.id));
  const map = new Map<DeviceProviderId, VaultSecret>();
  for (const secret of secrets) {
    const provider = canonicalProviderId(secret.service) as DeviceProviderId;
    if (supported.has(provider) && !map.has(provider)) map.set(provider, secret);
  }
  return map;
}

function keyIsSynced(local: ProviderKeyStatus, account: VaultSecret | null): boolean {
  if (!account || !local.exists || local.synced_secret_id !== account.id) return false;
  return !(account.last4 && local.last4 && account.last4 !== local.last4);
}

export function DeviceProviderKeys({
  onAccountChanged,
}: {
  refreshToken?: number;
  onAccountChanged?: () => void;
}) {
  const [rows, setRows] = useState<Record<DeviceProviderId, ProviderState>>(() =>
    Object.fromEntries(DEVICE_PROVIDERS.map(({ id }) => [id, { ...EMPTY_STATE }])) as Record<
      DeviceProviderId,
      ProviderState
    >,
  );
  const [drafts, setDrafts] = useState<Record<DeviceProviderId, string>>(() =>
    Object.fromEntries(DEVICE_PROVIDERS.map(({ id }) => [id, ""])) as Record<DeviceProviderId, string>,
  );
  const [signedIn, setSignedIn] = useState(false);
  const [refreshing, setRefreshing] = useState(false);
  const [deviceChecked, setDeviceChecked] = useState(false);

  const refresh = useCallback(async (sync = false) => {
    setRefreshing(true);
    try {
      const connected = await identitySessionExists().catch(() => false);
      setSignedIn(connected);

      let accountReady = false;
      let account = new Map<DeviceProviderId, VaultSecret>();
      if (connected) {
        try {
          const response = await vaultRequest<{ secrets?: VaultSecret[] }>("/api/vault/secrets");
          if (response.ok) {
            accountReady = true;
            account = accountSecretsByProvider(response.data.secrets || []);
          }
        } catch {
          accountReady = false;
        }
      }

      const local = new Map<DeviceProviderId, ProviderKeyStatus>();
      const syncErrors = new Set<DeviceProviderId>();
      const conflicts = new Set<DeviceProviderId>();
      let inventoryChanged = false;

      for (const { id } of DEVICE_PROVIDERS) {
        let status = await providerKeyStatus(id);
        let accountSecret = account.get(id) || null;

        if (sync && connected && accountReady) {
          try {
            const action = planProviderSync(
              status,
              accountSecret ? { id: accountSecret.id, last4: accountSecret.last4 } : null,
            );
            if ((action === "pull" && status.exists) || action === "delete_local") {
              // The existing native bridge has no conditional replace operation.
              // A missing/conflicting account reference must not destroy a device copy.
              conflicts.add(id);
            } else if (action === "pull" && accountSecret) {
              await providerKeySyncFromAccount(id, accountSecret.id);
              inventoryChanged = true;
              status = await providerKeyStatus(id);
            } else if (action === "push") {
              await providerKeySyncToAccount(id);
              inventoryChanged = true;
              status = await providerKeyStatus(id);
              // Read the authoritative account row; do not invent timestamps or usage.
              const result = await vaultRequest<{ secrets?: VaultSecret[] }>("/api/vault/secrets");
              if (!result.ok || !Array.isArray(result.data.secrets)) throw new Error("vault_inventory_unavailable");
              account = accountSecretsByProvider(result.data.secrets);
              onAccountChanged?.();
            }
          } catch {
            syncErrors.add(id);
          }
        }

        local.set(id, status);
      }

      let inventory: InventoryPayload | null = null;
      try {
        inventory = await invokeLocalProvider<InventoryPayload>({ operation: "inventory" });
      } catch {
        inventory = null;
      }

      setRows(
        Object.fromEntries(
          DEVICE_PROVIDERS.map(({ id, label }) => {
            const status = local.get(id) || {
              exists: false,
              last4: null,
              synced_secret_id: null,
              synced_last4: null,
            };
            const accountSecret = account.get(id) || null;
            const discovery = inventory?.discovery?.[id];
            const machineProvider = inventory?.providers?.find((provider) => provider.id === id);
            const machineAvailable = machineProvider?.configured === true;
            const count = (inventory?.availableModels || []).filter((model) => model.provider === id).length;
            const rejected = discovery?.error === "provider_credential_rejected";
            const synced = connected && accountReady && keyIsSynced(status, accountSecret);

            let message = connected ? "Not configured" : "Not stored on this device";
            if (rejected) message = `${label} rejected this key`;
            else if (conflicts.has(id)) {
              message = "Device copy preserved · Conflicting or removed account reference; replacement requires explicit recovery";
            } else if (syncErrors.has(id)) {
              message = status.exists
                ? "Saved on this device · Account sync needs retry"
                : "Saved in account · Device sync needs retry";
            } else if (synced) {
              message = discovery?.ok
                ? `Synced with account · ${count} model${count === 1 ? "" : "s"}`
                : "Synced with account";
            } else if (status.exists && connected && !accountReady) {
              message = "Saved on this device · Account vault unavailable";
            } else if (status.exists && connected) {
              message = "Saved on this device · Sync pending";
            } else if (status.exists) {
              message = discovery?.ok
                ? `Stored on this device · ${count} model${count === 1 ? "" : "s"}`
                : "Stored on this device";
            } else if (accountSecret && connected) {
              message = "Saved in account · Device sync pending";
            } else if (machineAvailable) {
              message = discovery?.ok
                ? `Available to AgentSam on this machine · ${count} model${count === 1 ? "" : "s"}`
                : "Available to AgentSam on this machine";
            }

            return [
              id,
              {
                exists: status.exists,
                accountExists: Boolean(accountSecret),
                synced,
                machineAvailable,
                checking: false,
                message,
                rejected,
              },
            ];
          }),
        ) as Record<DeviceProviderId, ProviderState>,
      );
      if (inventoryChanged) announceModelInventoryChanged();
    } finally {
      setRefreshing(false);
    }
  }, [onAccountChanged]);

  // Opening Settings must not access the OS credential store or run provider
  // discovery. Device access starts with the user's explicit action.
  function checkDevice() {
    setDeviceChecked(true);
    void refresh();
  }

  async function save(provider: DeviceProviderId) {
    const value = drafts[provider].trim();
    if (!value) return;

    setRows((current) => ({
      ...current,
      [provider]: { ...current[provider], checking: true, message: null, rejected: false },
    }));

    try {
      // Re-check after the user enters a value; no silent replacement of a
      // working OS-held credential (even if the account inventory is stale).
      const before = await providerKeyStatus(provider);
      if (before.exists || rows[provider].machineAvailable) {
        setDrafts(current => ({ ...current, [provider]: "" }));
        setRows(current => ({ ...current, [provider]: { ...current[provider], checking: false,
          message: "Existing machine credential preserved. Transactional replacement is not available on this device." } }));
        return;
      }
      await providerKeySet(provider, value);
      const inventory = await invokeLocalProvider<InventoryPayload>({ operation: "inventory" });
      if (inventory.discovery?.[provider]?.error === "provider_credential_rejected") {
        await providerKeyDelete(provider);
        setDrafts((current) => ({ ...current, [provider]: "" }));
        setRows((current) => ({
          ...current,
          [provider]: {
            ...EMPTY_STATE,
            rejected: true,
            message: `${DEVICE_PROVIDERS.find((row) => row.id === provider)?.label} rejected this key`,
          },
        }));
        return;
      }

      // Saving a first device credential does not grant account custody.
      // Synchronization is a separate explicit action.
      setDrafts((current) => ({ ...current, [provider]: "" }));
      announceModelInventoryChanged();
      await refresh();
    } catch {
      setDrafts((current) => ({ ...current, [provider]: "" }));
      setRows((current) => ({
        ...current,
        [provider]: { ...current[provider], checking: false, message: "Could not save or check this key" },
      }));
    }
  }

  async function removeLocal(provider: DeviceProviderId) {
    if (!window.confirm("Remove this device credential? Applications using only the device copy may stop working.")) return;
    try { await providerKeyDelete(provider); }
    catch { setRows(current => ({ ...current, [provider]: { ...current[provider], message: "Device credential removal could not be confirmed." } })); return; }
    setDrafts((current) => ({ ...current, [provider]: "" }));
    announceModelInventoryChanged();
    await refresh();
  }

  return (
    <section className="space-y-4">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h2 className="text-base font-medium text-foreground">
            {signedIn ? "Synced provider keys" : "This device"}
          </h2>
          <p className="mt-1 max-w-3xl text-sm text-muted-foreground">
            {signedIn
              ? "Your account vault is the signed-in authority. AgentSam also discovers supported machine credentials for local execution; plaintext never returns to the UI."
              : "AgentSam can use keys from the operating system credential store or your existing machine profile. Raw keys never return to the app UI."}
          </p>
        </div>
        <Button
          type="button"
          variant="ghost"
          size="sm"
          disabled={refreshing}
          onClick={checkDevice}
          className="gap-1.5"
        >
          <RefreshCw className={refreshing ? "size-3.5 animate-spin" : "size-3.5"} aria-hidden="true" />
          {deviceChecked ? "Refresh device status" : "Check this device"}
        </Button>
      </div>

      {deviceChecked && signedIn ? (
        <div className="flex flex-wrap items-center gap-3 text-sm text-muted-foreground">
          <span>Explicitly copy missing credentials; conflicting or removed copies are preserved for recovery.</span>
          <Button type="button" variant="secondary" size="sm" disabled={refreshing}
            onClick={() => void refresh(true)}>Sync device keys</Button>
        </div>
      ) : null}
      {!deviceChecked ? (
        <div className="rounded-2xl border border-border bg-card p-5">
          <p className="text-sm font-medium text-foreground">Device keys have not been checked</p>
          <p className="mt-1 text-sm text-muted-foreground">
            Checking this device may request access to your operating system credential store.
          </p>
        </div>
      ) : null}
      {deviceChecked && <div className="overflow-hidden rounded-2xl bg-card shadow-hairline">
        {DEVICE_PROVIDERS.map(({ id, label }, index) => {
          const state = rows[id];
          return (
            <div
              key={id}
              className={index ? "border-t border-border px-4 py-4 sm:px-5" : "px-4 py-4 sm:px-5"}
            >
              <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
                <div className="min-w-0">
                  <div className="flex items-center gap-2">
                    <KeyRound className="size-4 text-muted-foreground" aria-hidden="true" />
                    <span className="font-medium text-foreground">{label}</span>
                    {(state.exists || state.machineAvailable) && !state.rejected ? (
                      <CheckCircle2
                        className="size-4 text-muted-foreground"
                        aria-label={state.synced ? "Synced with account" : state.exists ? "Stored on this device" : "Available to AgentSam"}
                      />
                    ) : null}
                  </div>
                  <p
                    className={
                      state.rejected ? "mt-1 text-xs text-destructive" : "mt-1 text-xs text-muted-foreground"
                    }
                  >
                    {state.checking ? "Checking provider…" : state.message}
                  </p>
                </div>

                {state.exists ? (
                  !signedIn || !state.accountExists ? (
                    <Button
                      type="button"
                      variant="ghost"
                      size="sm"
                      onClick={() => void removeLocal(id)}
                      className="gap-1.5"
                    >
                      <Trash2 className="size-3.5" aria-hidden="true" />
                      Remove device copy
                    </Button>
                  ) : null
                ) : (
                  <div className="flex w-full gap-2 sm:w-auto">
                    <SecretInput
                      value={drafts[id]}
                      onChange={(event) => setDrafts((current) => ({ ...current, [id]: event.target.value }))}
                      placeholder={`Paste ${label} key`}
                      className="h-9 min-w-0 sm:w-64"
                    />
                    <Button
                      type="button"
                      variant="secondary"
                      size="sm"
                      disabled={state.checking || state.machineAvailable || drafts[id].trim().length < 8}
                      onClick={() => void save(id)}
                    >
                      {state.checking ? <Loader2 className="size-3.5 animate-spin" aria-hidden="true" /> : "Save"}
                    </Button>
                  </div>
                )}
              </div>
            </div>
          );
        })}
      </div>}
    </section>
  );
}
