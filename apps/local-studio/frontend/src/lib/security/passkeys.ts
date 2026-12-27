/** Browser side of passkeys and step-up approval. */
import { startAuthentication, startRegistration } from "@simplewebauthn/browser";

const ROOT = "/api/security/passkeys";

export type PasskeyRecord = { id: string; label: string; createdAt: number; lastUsedAt: number | null };
export type StepUpLevel = "high" | "all";

const MESSAGES: Record<string, string> = {
  passkey_required: "Confirm with your passkey to continue.",
  passkey_verification_failed: "That passkey could not be verified on this site.",
  passkey_challenge_expired: "The confirmation timed out. Try again.",
  passkey_challenge_used: "That confirmation was already used. Try again.",
  passkey_action_changed: "The action changed while you were confirming. Review it and try again.",
  passkey_unknown: "That passkey is not registered to this account.",
  unauthorized: "Sign in again to manage passkeys.",
};

async function call<T>(path: string, body?: unknown): Promise<T> {
  const response = await fetch(ROOT + path, {
    method: body === undefined ? "GET" : "POST",
    credentials: "same-origin",
    cache: "no-store",
    ...(body === undefined ? {} : { headers: { "content-type": "application/json" }, body: JSON.stringify(body) }),
  });
  const payload = (await response.json().catch(() => null)) as (T & { error?: string }) | null;
  if (!response.ok || !payload) {
    throw new Error(MESSAGES[payload?.error ?? ""] ?? `Security request failed (${response.status}).`);
  }
  return payload;
}

/** Prompts Face ID / Touch ID / PIN for one specific approval. */
export async function passkeyForApproval(approvalId: string) {
  const { options } = await call<{ options: Parameters<typeof startAuthentication>[0]["optionsJSON"] }>(
    "/approval-options", { approvalId });
  return startAuthentication({ optionsJSON: options });
}

/** Proof for an account change; undefined when no passkey exists yet. */
export async function passkeyForChange(action: string) {
  const { options } = await call<{ options: Parameters<typeof startAuthentication>[0]["optionsJSON"] | null }>(
    "/manage-options", { action });
  return options ? startAuthentication({ optionsJSON: options }) : undefined;
}

export const loadPasskeys = () => call<{ passkeys: PasskeyRecord[]; level: StepUpLevel }>("");

export async function addPasskey(label: string) {
  const assertion = await passkeyForChange("add");
  const { options } = await call<{ options: Parameters<typeof startRegistration>[0]["optionsJSON"] }>(
    "/register-options", { assertion });
  const response = await startRegistration({ optionsJSON: options });
  await call("/register", { response, label });
}

export async function removePasskey(id: string) {
  await call("/remove", { id, assertion: await passkeyForChange(`remove:${id}`) });
}

export async function setStepUpLevel(level: StepUpLevel) {
  await call("/level", { level, assertion: await passkeyForChange(`level:${level}`) });
}

/**
 * Send a request; when the server answers passkey_required, prompt once and
 * resend the same body with the proof attached.
 */
export async function fetchWithPasskey(
  url: string,
  init: RequestInit,
  body: Record<string, unknown>,
  prove: () => Promise<unknown>,
): Promise<Response> {
  const send = (extra: Record<string, unknown>) => fetch(url, { ...init, body: JSON.stringify({ ...body, ...extra }) });
  const first = await send({});
  if (first.status !== 409) return first;
  const payload = await first.clone().json().catch(() => null) as { error?: string | { code?: string } } | null;
  const code = typeof payload?.error === "string" ? payload.error : payload?.error?.code;
  return code === "passkey_required" ? send({ passkey: await prove() }) : first;
}
