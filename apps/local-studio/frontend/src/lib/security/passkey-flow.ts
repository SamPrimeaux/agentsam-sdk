/** Shared, recoverable error and challenge handling for approval and security changes. */
const MESSAGES: Record<string, string> = {
  passkey_required: "Confirm with your registered passkey to continue.",
  passkey_verification_failed: "That passkey could not be verified. Choose a passkey registered to this account and try again.",
  passkey_challenge_expired: "The confirmation timed out. Try again for a fresh challenge.",
  passkey_challenge_used: "That confirmation was already used. Try again.",
  passkey_action_changed: "The action changed while you were confirming. Refresh the request, review it, and try again.",
  passkey_unknown: "That key is not registered to this account. Choose a registered key or check Settings, General, Security.",
  passkey_not_registered: "No browser passkey is registered for this account. Use an enrolled Mac in AgentSam.app to confirm, or review your keys in Security settings.",
  approval_not_pending: "This request is no longer pending. Refresh approvals for its current status.",
  approval_expired: "This request expired. Refresh approvals and ask the agent to submit a new request if needed.",
  unauthorized: "Your session needs attention. Sign in again, then retry.",
  device_key_not_enrolled: "This account has no AgentSam approval key for a Mac. Set up this Mac in AgentSam Security, or approve in your browser with a registered passkey.",
  local_device_key_missing: "AgentSam could not find this Mac’s local approval key. Open AgentSam Security to register it again.",
  device_request_expired: "That request expired. Start again in AgentSam.app.",
  device_key_invalid: "This Mac's approval key could not be read.",
};

export const needsDeviceKeySetup = (message: string) =>
  message === MESSAGES.device_key_not_enrolled || message === MESSAGES.local_device_key_missing;
export const securityMessage = (code: string | undefined, fallback: string) => (code && MESSAGES[code]) || fallback;

export function securityErrorCode(payload: unknown): string | undefined {
  if (!payload || typeof payload !== "object" || !("error" in payload)) return undefined;
  const error = payload.error;
  if (typeof error === "string") return error;
  if (error && typeof error === "object" && "code" in error && typeof error.code === "string") return error.code;
  return undefined;
}

export async function securityResponseError(response: Response, fallback: string): Promise<Error> {
  const payload: unknown = await response.clone().json().catch(() => null);
  return new Error(securityMessage(securityErrorCode(payload), response.status === 401
    ? MESSAGES.unauthorized : fallback));
}

/** SimpleWebAuthn may wrap the original DOMException in a cause. */
export function browserPasskeyError(error: unknown): Error {
  const details = (value: unknown) => value && typeof value === "object"
    ? value as { name?: string; code?: string; cause?: unknown } : {};
  const outer = details(error);
  const inner = details(outer.cause);
  const names = [outer.name, outer.code, inner.name, inner.code];
  if (names.some(name => name === "NotAllowedError" || name === "AbortError" || name === "ERROR_CEREMONY_ABORTED")) {
    return new Error("Passkey confirmation was cancelled, timed out, or could not find a matching key. Try again and select the Apple, Google, or security-key provider where your registered passkey is saved.");
  }
  if (names.includes("SecurityError") || names.includes("ERROR_INVALID_DOMAIN") || names.includes("ERROR_INVALID_RP_ID")) {
    return new Error("This browser cannot verify a passkey for this site. Open AgentSam directly at its signed-in address and try again.");
  }
  return new Error("Browser passkey confirmation failed. Try again, or review your registered keys in Security settings.");
}

/** Server decides when step-up is required. Cancellation never sends a second request. */
export async function fetchWithPasskey(
  url: string,
  init: RequestInit,
  body: Record<string, unknown>,
  prove: (action?: string) => Promise<unknown>,
): Promise<Response> {
  const send = (extra: Record<string, unknown>) => fetch(url, { ...init, body: JSON.stringify({ ...body, ...extra }) });
  const first = await send({});
  if (first.status !== 409) return first;
  const payload: unknown = await first.clone().json().catch(() => null);
  if (securityErrorCode(payload) !== "passkey_required") return first;
  const action = (payload as { action?: unknown }).action;
  return send({ passkey: await prove(typeof action === "string" ? action : undefined) });
}

const SYNC_CONFIRMATION = "vault_sync_service_error:409:passkey_required:";

/** The action a native key sync must confirm, or null for any other failure. */
export function passkeyActionFromSyncError(error: unknown): string | null {
  const message = error instanceof Error ? error.message : String(error);
  return message.startsWith(SYNC_CONFIRMATION) ? message.slice(SYNC_CONFIRMATION.length) || null : null;
}

/** What the Touch ID sheet says it is confirming. */
export function changeReason(action: string): string {
  if (action.startsWith("stripe-webhook:")) return "manage this account’s Stripe webhook";
  if (action.startsWith("stripe-billing:rotate:")) return "create a replacement Stripe billing webhook";
  if (action.startsWith("stripe-billing:finalize:")) return "disable the previous Stripe billing webhook";
  if (action.startsWith("vault:reveal:")) return "copy a saved key to this Mac";
  if (action.startsWith("vault:replace:")) return "replace a saved key";
  if (action.startsWith("vault:delete:")) return "delete a saved key";
  return "change your security settings";
}

/** Presentation hint only: the server, not this view, enforces the step-up policy. */
export function approvalAction(
  desktop: boolean,
  security: { passkeys: Array<{ kind: "webauthn" | "device" }>; level: "high" | "all" } | null,
  risk?: string,
): "approve" | "passkey" | "touch-id" | "desktop" | "setup" {
  if (!security?.passkeys.length || (security.level !== "all" && risk !== "high" && risk !== "critical")) return "approve";
  if (desktop) return security.passkeys.some(key => key.kind === "device") ? "touch-id" : "setup";
  return security.passkeys.some(key => key.kind === "webauthn") ? "passkey" : "desktop";
}
