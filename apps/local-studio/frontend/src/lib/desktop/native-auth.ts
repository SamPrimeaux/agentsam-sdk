import {
  getIdentityRuntimeConfig,
  getTauriInvoke,
  getDesktopIdentityStatus,
  invalidateDesktopIdentityStatus,
  invokeIdentity,
  listenDeepLinks,
  openExternalUrl,
  identityPendingDelete,
  identityPendingGet,
  identityPendingSet,
} from "@/lib/desktop/tauri";

export const DESKTOP_NATIVE_AUTH_PENDING_ACCOUNT = "identity_native_oauth_pending";
export const DESKTOP_NATIVE_REDIRECT = "agentsamstudio://auth/callback";

const PENDING_AUTH_MAX_AGE_MS = 10 * 60 * 1000;
const PKCE_VALUE = /^[A-Za-z0-9_-]{43}$/;

import { nativeProviderAvailability, type NativeIdentityProvider, type NativeProviderAvailability } from "./native-provider-availability";
export type { NativeIdentityProvider } from "./native-provider-availability";

/** Reads only the configured Identity service through the existing native bridge. */
export async function loadNativeProviderAvailability(): Promise<NativeProviderAvailability> {
  const config = await getIdentityRuntimeConfig();
  if (config.authority !== "service") throw new Error("identity_service_authority_required");
  const metadata = await invokeIdentity({ op: "public_config" });
  return nativeProviderAvailability(metadata);
}

export type NativeIdentityUser = {
  id?: string;
  email?: string;
  display_name?: string | null;
  displayName?: string | null;
};

export type NativeIdentityStatus = {
  ok?: boolean;
  authenticated?: boolean;
  expires_at?: string | number | null;
  user?: NativeIdentityUser | null;
  error?: string;
};

type PendingNativeAuth = {
  schema: "agentsam.desktop-native-auth.v1";
  verifier: string;
  challenge: string;
  provider: NativeIdentityProvider;
  created_at_ms: number;
};

function base64Url(bytes: Uint8Array): string {
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/g, "");
}

function validateIdentityServiceOrigin(value: string): string {
  const raw = String(value || "").trim().replace(/\/+$/, "");
  if (!raw) throw new Error("identity_service_not_configured");
  const parsed = new URL(raw);
  const isLoopback = ["127.0.0.1", "localhost", "[::1]", "::1"].includes(parsed.hostname);
  if (parsed.protocol !== "https:" && !(parsed.protocol === "http:" && isLoopback)) {
    throw new Error("identity_service_origin_requires_https");
  }
  return parsed.origin;
}

async function resolveIdentityServiceOrigin(override?: string): Promise<string> {
  if (override) return validateIdentityServiceOrigin(override);
  const config = await getIdentityRuntimeConfig();
  if (config.authority !== "service") throw new Error("identity_service_authority_required");
  return validateIdentityServiceOrigin(config.service_origin || "");
}

function notifyDesktopIdentity(authenticated: boolean, user: NativeIdentityUser | null = null): void {
  if (typeof window === "undefined") return;
  window.postMessage(
    {
      type: "agentsam:desktop-identity",
      authenticated,
      user,
    },
    "*",
  );
}

function parsePendingNativeAuth(raw: string | null): PendingNativeAuth | null {
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw) as Partial<PendingNativeAuth>;
    if (
      parsed.schema !== "agentsam.desktop-native-auth.v1" ||
      typeof parsed.verifier !== "string" ||
      !PKCE_VALUE.test(parsed.verifier) ||
      typeof parsed.challenge !== "string" ||
      !PKCE_VALUE.test(parsed.challenge) ||
      !["google", "github", "cloudflare", "inneranimalmedia", "openai"].includes(String(parsed.provider)) ||
      typeof parsed.created_at_ms !== "number"
    ) {
      return null;
    }
    return parsed as PendingNativeAuth;
  } catch {
    return null;
  }
}

export async function createPkcePair(): Promise<{ verifier: string; challenge: string }> {
  const random = new Uint8Array(32);
  crypto.getRandomValues(random);
  const verifier = base64Url(random);
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(verifier));
  const challenge = base64Url(new Uint8Array(digest));
  if (!PKCE_VALUE.test(verifier) || !PKCE_VALUE.test(challenge)) {
    throw new Error("pkce_generation_failed");
  }
  return { verifier, challenge };
}

export function buildNativeLoginUrl(
  provider: NativeIdentityProvider,
  challenge: string,
  serviceOrigin: string,
): string {
  if (!PKCE_VALUE.test(challenge)) throw new Error("native_challenge_invalid");
  if (provider === "google") {
    throw new Error("google_desktop_native_flow_required");
  }
  if (!["github", "cloudflare", "inneranimalmedia", "openai"].includes(provider)) {
    throw new Error("native_provider_invalid");
  }
  const url = new URL(`/api/oauth/${provider}/start`, validateIdentityServiceOrigin(serviceOrigin));
  url.searchParams.set("client", "native");
  url.searchParams.set("native_challenge", challenge);
  url.searchParams.set("native_redirect", DESKTOP_NATIVE_REDIRECT);
  url.searchParams.set("next", "/agentsam");
  return url.toString();
}

export function parseNativeCallback(urlValue: string): { handoff: string } {
  let url: URL;
  try {
    url = new URL(urlValue);
  } catch {
    throw new Error("native_callback_invalid");
  }
  if (
    url.protocol !== "agentsamstudio:" ||
    url.hostname !== "auth" ||
    url.pathname.replace(/\/+$/, "") !== "/callback"
  ) {
    throw new Error("native_callback_not_identity");
  }
  const error = url.searchParams.get("error");
  if (error) throw new Error(`native_oauth_${error}`);
  const handoff = String(url.searchParams.get("handoff") || "").trim();
  if (!handoff) throw new Error("native_handoff_missing");
  return { handoff };
}

export function isNativeIdentityCallback(urlValue: string): boolean {
  try {
    const url = new URL(urlValue);
    return (
      url.protocol === "agentsamstudio:" &&
      url.hostname === "auth" &&
      url.pathname.replace(/\/+$/, "") === "/callback"
    );
  } catch {
    return false;
  }
}

async function acceptDesktopIdentity(
  response: NativeIdentityStatus,
): Promise<NativeIdentityStatus> {
  if (response.ok === false || response.authenticated !== true) {
    throw new Error(response.error || "desktop_identity_session_missing");
  }
  // Native Google login may bypass identity_bridge; invalidate the shared status cache.
  invalidateDesktopIdentityStatus();
  notifyDesktopIdentity(true, response.user || null);
  return response;
}

async function beginGoogleDesktopLogin(
  serviceOrigin?: string,
): Promise<NativeIdentityStatus> {
  const invoke = getTauriInvoke();
  if (!invoke) throw new Error("google_desktop_identity_unavailable");
  const origin = await resolveIdentityServiceOrigin(serviceOrigin);
  const response = (await invoke("google_desktop_identity_login", {
    request: {
      serviceOrigin: origin,
    },
  })) as NativeIdentityStatus;
  return acceptDesktopIdentity(response);
}

export async function beginNativeLogin(
  provider: NativeIdentityProvider,
  serviceOrigin?: string,
): Promise<NativeIdentityStatus | null> {
  if (provider === "google") {
    return beginGoogleDesktopLogin(serviceOrigin);
  }

  const { verifier, challenge } = await createPkcePair();
  const pending: PendingNativeAuth = {
    schema: "agentsam.desktop-native-auth.v1",
    verifier,
    challenge,
    provider,
    created_at_ms: Date.now(),
  };
  await identityPendingSet(JSON.stringify(pending));
  try {
    const origin = await resolveIdentityServiceOrigin(serviceOrigin);
    await openExternalUrl(buildNativeLoginUrl(provider, challenge, origin));
    return null;
  } catch (error) {
    await identityPendingDelete();
    throw error;
  }
}

export async function exchangeNativeHandoff(callbackUrl: string): Promise<NativeIdentityStatus> {
  const { handoff } = parseNativeCallback(callbackUrl);
  const pending = parsePendingNativeAuth(await identityPendingGet());
  if (!pending) {
    await identityPendingDelete();
    throw new Error("native_login_not_pending");
  }
  if (Date.now() - pending.created_at_ms > PENDING_AUTH_MAX_AGE_MS) {
    await identityPendingDelete();
    throw new Error("native_login_expired");
  }

  const response = (await invokeIdentity({
    op: "native_exchange",
    handoff,
    code_verifier: pending.verifier,
  })) as NativeIdentityStatus;

  if (response.ok === false) {
    await identityPendingDelete();
    throw new Error(response.error || "native_exchange_failed");
  }

  await identityPendingDelete();
  return acceptDesktopIdentity({
    ...response,
    authenticated: true,
  });
}

export async function restoreNativeSession(): Promise<NativeIdentityStatus> {
  const status = (await getDesktopIdentityStatus(true)) as NativeIdentityStatus;
  // Only a definitive session rejection means signed out. A transient
  // service/network failure (5xx, identity_unavailable) must not tell the
  // UI the user signed out or discard the Keychain session — the native
  // bridge already deletes the stored session only on a real 401, and the
  // desktop auth_sessions row renews server-side near expiry. Repair is
  // simply retrying status; re-login is required only on session_required.
  const definitiveSignOut = status.authenticated !== true
    && (status.error === "session_required" || status.error === "unauthorized");
  if (definitiveSignOut) notifyDesktopIdentity(false, null);
  return status;
}

export async function logoutNativeSession(): Promise<void> {
  const response = (await invokeIdentity({ op: "logout" })) as NativeIdentityStatus;
  if (response.ok !== true) throw new Error(response.error || "identity_logout_failed");
  await identityPendingDelete();
  notifyDesktopIdentity(false, null);
}

export async function listenForNativeIdentityCallbacks(
  onAuthenticated: (status: NativeIdentityStatus) => void,
  onError: (error: Error) => void,
): Promise<() => void> {
  const handled = new Set<string>();

  function handle(payload: string): void {
    if (handled.has(payload) || !isNativeIdentityCallback(payload)) return;
    handled.add(payload);
    void exchangeNativeHandoff(payload)
      .then(onAuthenticated)
      .catch((error) => onError(error instanceof Error ? error : new Error(String(error))));
  }

  const unlisten = await listenDeepLinks(handle);
  return unlisten;
}
