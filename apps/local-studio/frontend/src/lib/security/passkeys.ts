/** Browser side of passkeys and step-up approval. */
import { startAuthentication, startRegistration } from "@simplewebauthn/browser";
import { getTauriInvoke } from "@/lib/desktop/tauri";

const ROOT = "/api/security/passkeys";

export type PasskeyRecord = {
  id: string; kind: "webauthn" | "device"; thumbprint: string | null;
  label: string; createdAt: number; lastUsedAt: number | null;
};
export type DeviceRequest = { thumbprint: string; label: string };
type ApprovalKey = { thumbprint: string; publicKeyJwk: string; signature: string | null };
export type StepUpLevel = "high" | "all";

const MESSAGES: Record<string, string> = {
  passkey_required: "Confirm with your passkey to continue.",
  passkey_verification_failed: "That passkey could not be verified on this site.",
  passkey_challenge_expired: "The confirmation timed out. Try again.",
  passkey_challenge_used: "That confirmation was already used. Try again.",
  passkey_action_changed: "The action changed while you were confirming. Review it and try again.",
  passkey_unknown: "That passkey is not registered to this account.",
  unauthorized: "Sign in again to manage passkeys.",
  device_key_not_enrolled: "Turn on Touch ID for this Mac in Settings, General, Security.",
  device_request_expired: "That request expired. Start again in AgentSam.app.",
  device_key_invalid: "This Mac's approval key could not be read.",
};

/** True when an error is the one the Security settings page resolves. */
export const needsDeviceKeySetup = (message: string) => message === MESSAGES.device_key_not_enrolled;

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

/** True inside AgentSam.app, which signs with Touch ID instead of WebAuthn. */
export const usesDeviceKey = () => getTauriInvoke() !== null;

type Options = Parameters<typeof startAuthentication>[0]["optionsJSON"];

/** One confirmation: a Touch ID signature in the app, a passkey in a browser. */
async function prove(path: string, body: Record<string, unknown>, reason: string): Promise<unknown> {
  const invoke = getTauriInvoke();
  const { options } = await call<{ options: Options | null }>(path, invoke ? { ...body, method: "device" } : body);
  if (!options) return undefined;
  if (!invoke) return startAuthentication({ optionsJSON: options });
  const signed = (await invoke("approval_key_sign", { challenge: options.challenge, reason }).catch((error: unknown) => {
    throw new Error(String(error).includes("no_key_enrolled")
      ? MESSAGES.device_key_not_enrolled : "Touch ID was cancelled or did not match.");
  })) as ApprovalKey;
  return { type: "device", id: signed.thumbprint, signature: signed.signature };
}

/** Prompts Face ID / Touch ID / PIN for one specific approval. */
export const passkeyForApproval = (approvalId: string) =>
  prove("/approval-options", { approvalId }, "approve this action");

/** Proof for an account change; undefined when no key exists yet. */
export const passkeyForChange = (action: string) =>
  prove("/manage-options", { action }, "change your security settings");

export const loadPasskeys = () =>
  call<{ passkeys: PasskeyRecord[]; level: StepUpLevel; deviceRequest: DeviceRequest | null }>("");

/** Thumbprint of this Mac's approval key; null outside AgentSam.app. */
export async function thisDeviceKey(): Promise<string | null> {
  const invoke = getTauriInvoke();
  return invoke ? ((await invoke("approval_key_ensure")) as ApprovalKey).thumbprint : null;
}

/** Register this Mac. `enrolled: false` means an existing passkey must authorize it. */
export async function enableDeviceApproval() {
  const invoke = getTauriInvoke();
  if (!invoke) throw new Error("Open AgentSam.app to turn on Touch ID for this Mac.");
  const key = (await invoke("approval_key_ensure")) as ApprovalKey;
  return call<{ enrolled: boolean; thumbprint: string }>(
    "/device-request", { publicKeyJWK: key.publicKeyJwk, label: "AgentSam.app Touch ID" });
}

export async function authorizeDevice(thumbprint: string) {
  await call("/device-authorize", { thumbprint, assertion: await passkeyForChange(`device:${thumbprint}`) });
}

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
