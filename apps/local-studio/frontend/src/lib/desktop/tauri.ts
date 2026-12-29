import { passkeyActionFromSyncError } from "../security/passkey-flow.ts";

export type TauriInvoke = (command: string, args?: unknown) => Promise<unknown>;

declare global {
  interface Window {
    __TAURI_INTERNALS__?: unknown;
    __TAURI__?: { core?: { invoke?: TauriInvoke } };
    __AGENTSAM_DESKTOP__?: boolean;
  }
}

export function getTauriInvoke(): TauriInvoke | null {
  if (typeof window === "undefined") return null;
  return window.__TAURI__?.core?.invoke || null;
}

// One native identity read is shared by the React identity store and every
// account-scoped Settings/runtime adapter. Non-status identity operations invalidate it.
let desktopIdentityStatusCache: Record<string, unknown> | null = null;
let desktopIdentityStatusInFlight: Promise<Record<string, unknown>> | null = null;

export function invalidateDesktopIdentityStatus(): void {
  desktopIdentityStatusCache = null;
  desktopIdentityStatusInFlight = null;
}

type TauriEvent<T = unknown> = { event: string; id: number; payload: T };
type TauriEventBridge = {
  event?: {
    emit?: (event: string, payload?: unknown) => Promise<void>;
    listen?: <T = unknown>(event: string, handler: (event: TauriEvent<T>) => void) => Promise<() => void>;
  };
  window?: { getCurrentWindow?: () => { label?: string } };
};
function getTauriEventBridge(): TauriEventBridge | undefined {
  if (typeof window === "undefined") return undefined;
  return (window as unknown as { __TAURI__?: TauriEventBridge }).__TAURI__;
}
export function emitTauriEvent(event: string, payload?: unknown): Promise<void> {
  const emit = getTauriEventBridge()?.event?.emit;
  return emit ? emit(event, payload) : Promise.resolve();
}
export function listenTauriEvent<T = unknown>(event: string, handler: (event: TauriEvent<T>) => void): Promise<(() => void) | null> {
  const listen = getTauriEventBridge()?.event?.listen;
  return listen ? listen(event, handler) : Promise.resolve(null);
}

export function getTauriWindowLabel(): string | null {
  if (typeof window === "undefined") return null;
  try { return getTauriEventBridge()?.window?.getCurrentWindow?.().label ?? null; }
  catch { return null; }
}

export function isPackagedDesktop(): boolean {
  return Boolean(
    typeof window !== "undefined" &&
      (window.__AGENTSAM_DESKTOP__ || window.__TAURI_INTERNALS__ || getTauriInvoke()),
  );
}


/** The packaged Local Studio macOS window uses an integrated AppKit titlebar. */
export function usesIntegratedDesktopChrome(): boolean {
  return isPackagedDesktop() && typeof navigator !== "undefined" &&
    /Mac/.test(navigator.platform) && getTauriWindowLabel() !== "agent-sam-pet";
}

export async function identitySessionExists(): Promise<boolean> {
  try {
    const status = await getDesktopIdentityStatus();
    return status.authenticated === true;
  } catch {
    return false;
  }
}

export type IdentityRuntimeConfig = {
  authority: "service" | "standalone";
  service_origin: string | null;
};

export async function getIdentityRuntimeConfig(): Promise<IdentityRuntimeConfig> {
  const invoke = getTauriInvoke();
  if (!invoke) throw new Error("identity_runtime_config_unavailable");
  return (await invoke("identity_runtime_config", {})) as IdentityRuntimeConfig;
}

export async function identityPendingGet(): Promise<string | null> {
  const invoke = getTauriInvoke();
  if (!invoke) return null;
  return (await invoke("identity_pending_get", {})) as string | null;
}

export async function identityPendingSet(value: string): Promise<void> {
  const invoke = getTauriInvoke();
  if (!invoke) throw new Error("identity_pending_store_unavailable");
  await invoke("identity_pending_set", { value });
}

export async function identityPendingDelete(): Promise<void> {
  const invoke = getTauriInvoke();
  if (!invoke) return;
  await invoke("identity_pending_delete", {});
}

export async function providerKeyExists(provider: string): Promise<boolean> {
  const invoke = getTauriInvoke();
  if (!invoke) return false;
  return Boolean(await invoke("provider_key_exists", { provider }));
}

export type ProviderKeyStatus = {
  exists: boolean;
  last4: string | null;
  synced_secret_id: string | null;
  synced_last4: string | null;
};

export type ProviderKeySyncResult = {
  ok: boolean;
  provider: string;
  direction: "device_to_account" | "account_to_device";
  secret_id: string;
  last4: string | null;
};

export async function providerKeyStatus(provider: string): Promise<ProviderKeyStatus> {
  const invoke = getTauriInvoke();
  if (!invoke) {
    return { exists: false, last4: null, synced_secret_id: null, synced_last4: null };
  }
  return (await invoke("provider_key_status", { provider })) as ProviderKeyStatus;
}

/** Run a key sync, confirming once with Touch ID when the account asks for it. */
async function syncConfirmed(run: (passkey?: unknown) => Promise<unknown>): Promise<ProviderKeySyncResult> {
  try {
    return (await run()) as ProviderKeySyncResult;
  } catch (error) {
    const action = passkeyActionFromSyncError(error);
    if (!action) throw error;
    const { passkeyForChange } = await import("@/lib/security/passkeys");
    return (await run(await passkeyForChange(action))) as ProviderKeySyncResult;
  }
}

export async function providerKeySyncToAccount(provider: string): Promise<ProviderKeySyncResult> {
  const invoke = getTauriInvoke();
  if (!invoke) throw new Error("provider_key_sync_unavailable");
  return syncConfirmed((passkey) => invoke("provider_key_sync_to_account", { provider, passkey }));
}

export async function providerKeySyncFromAccount(
  provider: string,
  secretId: string,
): Promise<ProviderKeySyncResult> {
  const invoke = getTauriInvoke();
  if (!invoke) throw new Error("provider_key_sync_unavailable");
  return syncConfirmed((passkey) => invoke("provider_key_sync_from_account", { provider, secretId, passkey }));
}

export async function providerKeySet(provider: string, value: string): Promise<void> {
  const invoke = getTauriInvoke();
  if (!invoke) throw new Error("provider_key_store_unavailable");
  await invoke("provider_key_set", { provider, value });
}

export async function providerKeyDelete(provider: string): Promise<void> {
  const invoke = getTauriInvoke();
  if (!invoke) return;
  await invoke("provider_key_delete", { provider });
}

export async function invokeIdentity(payload: Record<string, unknown>): Promise<Record<string, unknown>> {
  const invoke = getTauriInvoke();
  if (!invoke) throw new Error("identity_bridge_unavailable");
  const raw = (await invoke("identity_bridge", {
    requestJson: JSON.stringify(payload),
  })) as string;
  const result = JSON.parse(raw) as Record<string, unknown>;
  if (payload.op === "status") desktopIdentityStatusCache = result;
  else if (payload.op !== "public_config") invalidateDesktopIdentityStatus();
  return result;
}

/** Read the native identity once and share the verified result across consumers. */
export async function getDesktopIdentityStatus(forceRefresh = false): Promise<Record<string, unknown>> {
  if (forceRefresh) invalidateDesktopIdentityStatus();
  if (desktopIdentityStatusCache) return desktopIdentityStatusCache;
  if (!desktopIdentityStatusInFlight) {
    desktopIdentityStatusInFlight = invokeIdentity({ op: "status" }).finally(() => {
      desktopIdentityStatusInFlight = null;
    });
  }
  return desktopIdentityStatusInFlight;
}


export async function invokeLocalProvider<T = Record<string, unknown>>(payload: {
  operation: "inventory" | "chat" | "select_model";
  provider?: string;
  model_id?: string;
  messages?: Array<{ role: string; content: string; images?: Array<{ mimeType: string; dataUrl: string }> }>;
  reasoning_effort?: string;
  service_tier?: string;
  cwd?: string;
}): Promise<T> {
  const invoke = getTauriInvoke();
  if (!invoke) throw new Error("local_provider_bridge_unavailable");
  const raw = (await invoke("local_provider_bridge", {
    requestJson: JSON.stringify(payload),
  })) as string;
  return JSON.parse(raw) as T;
}

export type StudioServiceResponse = {
  ok: boolean;
  status: number;
  content_type: string;
  body: string;
  body_base64?: string;
  headers?: Array<[string, string]>;
};

/**
 * Chat is the only application service call that keeps a specialized native
 * transport because its response semantics differ from ordinary /api fetches.
 * All other Worker APIs use window.fetch and the shared authenticated adapter.
 */
export async function invokeStudioChat(body: unknown): Promise<StudioServiceResponse> {
  const invoke = getTauriInvoke();
  if (!invoke) throw new Error("studio_chat_transport_unavailable");
  const raw = (await invoke("studio_service_bridge", {
    requestJson: JSON.stringify({ operation: "chat", body }),
  })) as string;
  return JSON.parse(raw) as StudioServiceResponse;
}



export type DesktopWorkspaceContext = {
  home_dir: string;
  process_cwd: string;
  default_cwd: string;
  source: string;
};

export async function getDesktopWorkspaceContext(): Promise<DesktopWorkspaceContext | null> {
  const invoke = getTauriInvoke();
  if (!invoke) return null;
  try {
    return (await invoke("desktop_workspace_context", {})) as DesktopWorkspaceContext;
  } catch {
    return null;
  }
}

/** Native atomically redeems the CLI's one-time workspace handoff and revalidates its path. */
export async function openDesktopWorkspace(handoffToken: string): Promise<DesktopWorkspaceContext> {
  const invoke = getTauriInvoke();
  if (!invoke) throw new Error("tauri_unavailable");
  return (await invoke("desktop_open_workspace", { token: handoffToken })) as DesktopWorkspaceContext;
}

export async function openExternalUrl(url: string): Promise<void> {
  if (!/^https?:\/\//i.test(url)) throw new Error("external_url_scheme_not_allowed");
  const invoke = getTauriInvoke();
  if (!invoke) {
    window.location.assign(url);
    return;
  }
  await invoke("open_external_url", { url });
}

export type AgentBrowserLaunch = {
  profile_path: string;
  chrome_path: string;
  target_url: string;
};

export async function openAgentBrowser(targetUrl?: string): Promise<AgentBrowserLaunch> {
  const invoke = getTauriInvoke();
  if (!invoke) throw new Error("agent_browser_requires_desktop");
  return (await invoke("open_agent_browser", { targetUrl: targetUrl ?? null })) as AgentBrowserLaunch;
}

export async function getCurrentDeepLinks(): Promise<string[]> {
  const invoke = getTauriInvoke();
  if (!invoke) return [];
  const current = await invoke("take_pending_deep_links", {});
  if (!Array.isArray(current)) return [];
  return current.filter((value): value is string => typeof value === "string");
}

const deepLinkHandlers = new Set<(url: string) => void>();
let deepLinkPumpTimer: ReturnType<typeof setTimeout> | null = null;
let deepLinkPumpRunning = false;

function startDeepLinkPump(): void {
  if (deepLinkPumpRunning) return;
  deepLinkPumpRunning = true;

  const pump = async () => {
    try {
      const urls = await getCurrentDeepLinks();
      for (const url of urls) {
        for (const handler of [...deepLinkHandlers]) {
          try { handler(url); } catch { /* One consumer must not block other deep-link routes. */ }
        }
      }
    } catch {
      // Keep the transport alive; a transient native invoke failure should not
      // permanently disable OAuth callbacks or other app deep links.
    } finally {
      if (deepLinkHandlers.size) deepLinkPumpTimer = setTimeout(pump, 500);
      else {
        deepLinkPumpRunning = false;
        deepLinkPumpTimer = null;
      }
    }
  };

  void pump();
}

/** Subscribe to the single native deep-link queue and fan each link out to app routes. */
export async function listenDeepLinks(handler: (url: string) => void): Promise<() => void> {
  if (!getTauriInvoke()) throw new Error("tauri_deep_link_unavailable");
  deepLinkHandlers.add(handler);
  startDeepLinkPump();

  return () => {
    deepLinkHandlers.delete(handler);
    if (!deepLinkHandlers.size && deepLinkPumpTimer) {
      clearTimeout(deepLinkPumpTimer);
      deepLinkPumpTimer = null;
      deepLinkPumpRunning = false;
    }
  };
}


/** Toggle the optional native AgentSam sprite window in packaged Local Studio. */
export async function toggleAgentSamPet(): Promise<boolean> {
  const invoke = getTauriInvoke();
  if (!invoke) throw new Error("desktop_pet_requires_desktop");
  return Boolean(await invoke("toggle_agent_sam_pet", {}));
}
