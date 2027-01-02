export type DeviceKeySyncState = {
  exists: boolean;
  last4: string | null;
  synced_secret_id: string | null;
  synced_last4: string | null;
};

export type AccountKeySyncState = {
  id: string;
  last4: string | null;
};

export type ProviderSyncAction = "none" | "pull" | "push" | "conflict";

export function canonicalProviderId(service: string): string {
  const value = String(service || "").trim().toLowerCase();
  if (value === "google") return "gemini";
  if (value === "grok") return "xai";
  return value;
}

// Never treat last4 as an identity or infer deletion from a partial inventory.
export function planProviderSync(
  local: DeviceKeySyncState,
  account: AccountKeySyncState | null,
  options: { ambiguous?: boolean; complete?: boolean } = {},
): ProviderSyncAction {
  if (options.ambiguous || options.complete === false) return "conflict";
  if (account) {
    if (!local.exists) return !local.synced_secret_id || local.synced_secret_id === account.id ? "pull" : "conflict";
    if (local.synced_secret_id !== account.id) return "conflict";
    if (!local.last4 || !local.synced_last4 || local.last4 !== local.synced_last4) return "conflict";
    return account.last4 && account.last4 !== local.synced_last4 ? "pull" : "none";
  }
  if (local.synced_secret_id) return "conflict";
  return local.exists ? "push" : "none";
}
