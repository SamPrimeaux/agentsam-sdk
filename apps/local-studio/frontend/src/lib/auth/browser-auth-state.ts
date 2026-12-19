/** Shared browser-auth state, kept below both the auth client and identity store. */
const BEARER_KEY = "grok-auth.bearer-token";

export function isHostedBrowserAuthSurface(): boolean {
  if (typeof window === "undefined") return true;
  return window.location.protocol === "http:" || window.location.protocol === "https:";
}

/** True when sign-in UI should be shown on a hosted browser surface. */
export const authEnabled =
  import.meta.env.VITE_AUTH_ENABLED !== "false" && isHostedBrowserAuthSurface();

/** The stored live-preview bearer token, or null. */
export function getBearerToken(): string | null {
  if (typeof window === "undefined") return null;
  try {
    return window.sessionStorage.getItem(BEARER_KEY);
  } catch {
    return null;
  }
}

export function setBearerToken(token: string | null): void {
  if (typeof window === "undefined") return;
  try {
    if (token) window.sessionStorage.setItem(BEARER_KEY, token);
    else window.sessionStorage.removeItem(BEARER_KEY);
  } catch {
    /* storage unavailable — ignore */
  }
}
