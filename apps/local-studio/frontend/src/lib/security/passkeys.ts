/** Browser side of passkeys and step-up approval. */
import { startAuthentication, startRegistration } from "@simplewebauthn/browser";
import { getIdentityRuntimeConfig, getTauriInvoke, openExternalUrl } from "@/lib/desktop/tauri";
import { choosePasskeyMethod, hostedSecuritySettingsUrl } from "./passkey-method";

const ROOT = "/api/security/passkeys";

export type PasskeyRecord = {
  id: string; kind: "webauthn" | "device"; thumbprint: string | null;
  label: string; createdAt: number; lastUsedAt: number | null;
};
export type DeviceRequest = { thumbprint: string; label: string };
type ApprovalKey = { thumbprint: string; publicKeyJwk: string; signature: string | null };
export type StepUpLevel = "security" | "high" | "all";

const MESSAGES: Record<string, string> = {
  passkey_required: "Confirm with your passkey to continue.",
  passkey_verification_failed: "That passkey could not be verified on this site.",
  passkey_challenge_expired: "The confirmation timed out. Try again.",
  passkey_challenge_used: "That confirmation was already used. Try again.",
  passkey_action_changed: "The action changed while you were confirming. Review it and try again.",
  passkey_unknown: "That passkey is not registered to this account.",
  unauthorized: "Sign in again to manage passkeys.",
  device_key_not_enrolled: "This Mac is not authorized for approvals. Open Security settings to connect a passkey.",
  passkey_not_registered: "No browser passkey is registered. Use an existing authorized device to add a passkey in Security settings.",
  device_request_expired: "That request expired. Start again in AgentSam.app.",
  device_key_invalid: "This Mac's approval key could not be read.",
  browser_passkey_required: "Use a passkey in Safari or Chrome on the AgentSam website, or authorize this Mac in Security settings.",
};

/** True when an error is the one the Security settings page resolves. */
export const needsDeviceKeySetup = (message: string) => [MESSAGES.device_key_not_enrolled, MESSAGES.passkey_not_registered, MESSAGES.browser_passkey_required].includes(message);

async function call<T>(path: string, body?: unknown): Promise<T> {
  const response = await fetch(ROOT + path, {
    method: body === undefined ? "GET" : "POST",
    credentials: "same-origin",
    cache: "no-store",
    ...(body === undefined ? {} : { headers: { "content-type": "application/json" }, body: JSON.stringify(body) }),
  });
  const payload = (await response.json().catch(() => null)) as (T & { error?: string }) | null;
  if (!response.ok || !payload) {
    const code = payload?.error ?? "";
    throw Object.assign(new Error(MESSAGES[code] ?? `Security request failed (${response.status}).`), { code });
  }
  return payload;
}

/** True inside AgentSam.app, which signs with Touch ID instead of WebAuthn. */
export const usesDeviceKey = () => getTauriInvoke() !== null;

type Options = Parameters<typeof startAuthentication>[0]["optionsJSON"];

/** One confirmation: a Touch ID signature in the app, a passkey in a browser. */
async function prove(path: string, body: Record<string, unknown>, reason: string): Promise<unknown> {
  const invoke = getTauriInvoke();
  let method: "device" | "webauthn" = "webauthn";
  if (invoke) {
    const { passkeys } = await loadPasskeys();
    // Only request a native challenge for this Mac if its exact key is registered.
    // Another Mac's key must never prevent a valid WebAuthn credential from being used.
    let thumbprint: string | null = null;
    if (passkeys.some(key => key.kind === "device")) {
      try { thumbprint = (await invoke("approval_key_ensure") as ApprovalKey).thumbprint; }
      catch { /* A missing native capability is not authorization. */ }
    }
    const selected = choosePasskeyMethod(passkeys, thumbprint);
    if (selected === "unavailable") throw new Error(MESSAGES.device_key_not_enrolled);
    method = selected === "device" ? "device" : "webauthn";
    if (passkeys.length && method === "webauthn" &&
        (!window.isSecureContext || typeof window.PublicKeyCredential === "undefined")) {
      throw new Error(MESSAGES.browser_passkey_required);
    }
  }
  const { options } = await call<{ options: Options | null }>(path, method === "device" ? { ...body, method } : body);
  if (!options) return undefined;
  if (method === "webauthn") {
    try { return await startAuthentication({ optionsJSON: options }); }
    catch (error) {
      if (error instanceof Error && error.name === "NotAllowedError") {
        throw new Error("Passkey confirmation was cancelled or unavailable. Select a saved passkey or use another device in the browser prompt.");
      }
      if (invoke && error instanceof Error && ["SecurityError", "NotSupportedError"].includes(error.name)) {
        throw new Error(MESSAGES.browser_passkey_required);
      }
      throw error;
    }
  }
  if (!invoke) throw new Error(MESSAGES.device_key_not_enrolled);
  const signed = (await invoke("approval_key_sign", { challenge: options.challenge, reason }).catch((error: unknown) => {
    throw new Error(String(error).includes("no_key_enrolled")
      ? MESSAGES.device_key_not_enrolled : "Device verification was cancelled or unavailable. Try again.");
  })) as ApprovalKey;
  return { type: "device", id: signed.thumbprint, signature: signed.signature };
}

/** Prompts Face ID / Touch ID / PIN for one specific approval. */
export const passkeyForApproval = (approvalId: string) =>
  prove("/approval-options", { approvalId }, "approve this action");

/** Proof for an account change; undefined when no key exists yet. */
export const passkeyForChange = (action: string) =>
  prove("/manage-options", { action }, "change your security settings");

/** Open the configured identity authority, never a guessed host or loopback URL. */
export async function openPasskeySettingsInBrowser() {
  const config = await getIdentityRuntimeConfig();
  await openExternalUrl(hostedSecuritySettingsUrl(config));
}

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
    "/device-request", { publicKeyJWK: key.publicKeyJwk, label: "AgentSam.app device approval" });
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

export async function testPasskey(id: string) {
  const { options } = await call<{ options: Options }>("/test-options", { id });
  const assertion = await startAuthentication({ optionsJSON: options });
  const result = await call<{ ok: boolean; id: string }>("/test", { id, assertion });
  if (!result.ok || result.id !== id) throw new Error("The selected passkey could not be verified.");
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
