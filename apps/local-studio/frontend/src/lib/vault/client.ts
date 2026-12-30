import { fetchWithPasskey, passkeyForChange } from "@/lib/security/passkeys";
import { securityMessage } from "@/lib/security/passkey-flow";

export type VaultRequestOptions = {
  method?: "GET" | "POST" | "DELETE";
  body?: unknown;
};

export type VaultResponse<T> = {
  ok: boolean;
  status: number;
  data: T;
};

export async function vaultRequest<T = Record<string, unknown>>(
  path: string,
  options: VaultRequestOptions = {},
): Promise<VaultResponse<T>> {
  if (!path.startsWith("/api/vault/")) throw new Error("vault_path_invalid");
  const method = options.method || "GET";

  // The server decides which changes need Touch ID or a passkey and names the
  // action to confirm, so every vault screen shares this one prompt.
  const response = method === "GET"
    ? await fetch(path, { method, credentials: "same-origin" })
    : await fetchWithPasskey(
      path,
      { method, credentials: "same-origin", headers: { "content-type": "application/json" } },
      (options.body ?? {}) as Record<string, unknown>,
      (action) => passkeyForChange(action ?? ""),
    );
  let data = {} as T;
  try {
    data = (await response.json()) as T;
    const failure = data as { error?: unknown };
    if (!response.ok && typeof failure.error === "string") failure.error = securityMessage(failure.error, failure.error);
  } catch {
    // Keep HTTP status authoritative if a non-JSON failure body appears.
  }
  return { ok: response.ok, status: response.status, data };
}

export type AccountInventoryModel = {
  provider: string;
  model_id: string;
};

export type AccountInventoryProvider = {
  id: string;
  configured: boolean;
  source?: string | null;
};

export type AccountInventoryDiscovery = {
  ok?: boolean;
  error?: string | null;
};

export type AccountInventoryPayload = {
  ok?: boolean;
  error?: string;
  providers?: AccountInventoryProvider[];
  discovery?: Record<string, AccountInventoryDiscovery>;
  availableModels?: AccountInventoryModel[];
};

export async function accountInventoryRequest(): Promise<VaultResponse<AccountInventoryPayload>> {

  const response = await fetch("/api/llm/inventory", { credentials: "same-origin" });
  let data: AccountInventoryPayload = {};
  try {
    data = (await response.json()) as AccountInventoryPayload;
  } catch {
    /* status remains authoritative */
  }
  return { ok: response.ok, status: response.status, data };
}
