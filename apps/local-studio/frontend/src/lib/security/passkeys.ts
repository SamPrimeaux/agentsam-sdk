/** Browser side of passkeys and step-up approval. */
import { startAuthentication, startRegistration } from "@simplewebauthn/browser";
import { getIdentityRuntimeConfig, getTauriInvoke, openExternalUrl } from "@/lib/desktop/tauri";
import { browserPasskeyError, changeReason, securityErrorCode, securityMessage } from "./passkey-flow";
export { fetchWithPasskey, needsDeviceKeySetup, securityResponseError } from "./passkey-flow";

const ROOT = "/api/security/passkeys";

export type PasskeyRecord = {
  id: string; kind: "webauthn" | "device"; thumbprint: string | null;
  label: string; createdAt: number; lastUsedAt: number | null;
};
export type DeviceRequest = { thumbprint: string; label: string };
type ApprovalKey = { thumbprint: string; publicKeyJwk: string; signature: string | null };
export type StepUpLevel = "high" | "all";

async function call<T>(path: string, body?: unknown): Promise<T> {
  const response = await fetch(ROOT + path, {
    method: body === undefined ? "GET" : "POST",
    credentials: "same-origin",
    cache: "no-store",
    ...(body === undefined ? {} : { headers: { "content-type": "application/json" }, body: JSON.stringify(body) }),
  });
  const payload = (await response.json().catch(() => null)) as T | null;
  if (!response.ok || !payload) {
    throw new Error(securityMessage(securityErrorCode(payload), securityMessage(response.status === 401 ? "unauthorized" : undefined, `Security request failed (${response.status}).`)));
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
  if (!invoke) {
    return startAuthentication({ optionsJSON: options }).catch((error: unknown) => { throw browserPasskeyError(error); });
  }
  const signed = (await invoke("approval_key_sign", { challenge: options.challenge, reason }).catch((error: unknown) => {
    throw new Error(String(error).includes("no_key_enrolled")
      ? securityMessage("local_device_key_missing", "This Mac has no local approval key.") : "Touch ID was cancelled or did not match. Try again.");
  })) as ApprovalKey;
  return { type: "device", id: signed.thumbprint, signature: signed.signature };
}

/** Prompts Face ID / Touch ID / PIN for one specific approval. */
export const passkeyForApproval = (approvalId: string) =>
  prove("/approval-options", { approvalId }, "approve this action");

/** Proof for an account change; undefined when no key exists yet. */
export const passkeyForChange = (action: string) =>
  prove("/manage-options", { action }, changeReason(action));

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
  if (!invoke) throw new Error("Open AgentSam.app to register this Mac for approvals.");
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

/** Send the user to the same account host using their browser's own sign-in. */
export async function openSecurityInBrowser(path: "/admin/agentsam" | "/admin/settings/general?view=security") {
  const config = await getIdentityRuntimeConfig();
  if (config.authority !== "service" || !config.service_origin) {
    throw new Error("No hosted AgentSam account is configured on this Mac.");
  }
  const origin = new URL(config.service_origin);
  if (origin.protocol !== "https:") throw new Error("The AgentSam account URL must use HTTPS.");
  await openExternalUrl(new URL(path, origin.origin).href);
}
