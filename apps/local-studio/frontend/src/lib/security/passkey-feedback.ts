/** Stable failure semantics shared by the settings and approval surfaces. */
const MESSAGES: Record<string, string> = {
  passkey_required: "Confirm with your passkey to continue.",
  passkey_not_registered: "No browser passkey is registered for this account. Use an already enrolled AgentSam.app device to confirm the action.",
  passkey_verification_failed: "That passkey could not be verified on this site. Use a registered credential and retry.",
  passkey_challenge_expired: "The confirmation timed out. Try again.",
  passkey_challenge_used: "That confirmation was already used. Try again.",
  passkey_action_changed: "The action changed while you were confirming. Review it and try again.",
  passkey_unknown: "That passkey is not registered to this account.",
  unauthorized: "Sign in again to manage passkeys.",
  device_key_not_enrolled: "This Mac is not enrolled for approval. Open Settings → General → Security to enroll it, or confirm on an already enrolled device.",
  device_request_expired: "That request expired. Start again in AgentSam.app.",
  device_key_invalid: "This Mac's approval key could not be read.",
  passkey_unavailable: "No usable passkey was selected. Try the registered passkey on a synced or nearby device, or approve in an already enrolled AgentSam.app. The action remains pending.",
  touch_id_declined: "Touch ID was cancelled or did not match. The action remains pending.",
};
export class SecurityConfirmationError extends Error {
  readonly code: string;
  constructor(code: string, fallback?: string) {
    super(MESSAGES[code] ?? fallback ?? "Security confirmation failed. Try again.");
    this.name = "SecurityConfirmationError";
    this.code = code;
  }
}

export function securityErrorCode(payload: unknown): string {
  if (!payload || typeof payload !== "object" || !("error" in payload)) return "";
  const error = payload.error;
  if (typeof error === "string") return error;
  return error && typeof error === "object" && "code" in error && typeof error.code === "string" ? error.code : "";
}

export function browserPasskeyFailure(error: unknown): Error {
  const fields = error && typeof error === "object" ? error as { name?: string; code?: string; message?: string } : {};
  // WebAuthn intentionally does not distinguish a missing local credential from cancellation reliably.
  if (fields.name === "NotAllowedError" || fields.code === "ERROR_PASSTHROUGH_SEE_CAUSE" ||
      fields.code === "ERROR_CEREMONY_ABORTED" || fields.code === "ERROR_AUTHENTICATOR_PREVIOUSLY_REGISTERED" ||
      fields.name === "NotSupportedError") {
    return new SecurityConfirmationError("passkey_unavailable");
  }
  return error instanceof Error ? error : new SecurityConfirmationError("passkey_unavailable");
}

export function needsCredentialRecovery(error: unknown): boolean {
  return error instanceof SecurityConfirmationError &&
    ["passkey_not_registered", "passkey_unavailable", "device_key_not_enrolled", "passkey_unknown", "passkey_verification_failed"].includes(error.code);
}

/** An unavailable method is not evidence that other registered credentials are unusable. */
export function canConfirmOnSurface(keys: ReadonlyArray<{ kind: string; thumbprint: string | null }>, inApp: boolean, thumbprint: string | null): boolean {
  return keys.length === 0 || (inApp
    ? Boolean(thumbprint && keys.some(key => key.kind === "device" && key.thumbprint === thumbprint))
    : keys.some(key => key.kind === "webauthn"));
}
