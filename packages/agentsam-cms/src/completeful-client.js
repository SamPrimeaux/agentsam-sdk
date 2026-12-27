// Host configuration adapter. Provider transport, serialization, error
// contracts and mutation enforcement are owned by agentsam-provider-completeful.
// The host resolves CAPP_KEY through the authenticated account's credential
// authority and injects it for the request only.
import {
  DEFAULT_COMPLETEFUL_API_ORIGIN,
  completefulApiBase as providerApiBase,
  completefulKeyMode as providerKeyMode,
  createCompletefulClient,
} from "@inneranimalmedia/agentsam-provider-completeful/client";

export { CompletefulApiError } from "@inneranimalmedia/agentsam-provider-completeful/client";

/** Resolve the existing integration-registry endpoint through provider semantics. */
export async function completefulApiBase(env) {
  const { resolveCompletefulApiOrigin } = await import("./integration-config.js");
  const resolved = await resolveCompletefulApiOrigin(env);
  return providerApiBase(resolved.origin || DEFAULT_COMPLETEFUL_API_ORIGIN);
}

export function completefulKeyMode(env) {
  return providerKeyMode(env?.CAPP_KEY);
}

export function completefulLiveWritesAllowed(env) {
  const value = env?.COMPLETEFUL_ALLOW_LIVE_WRITES;
  return typeof value === "boolean" ? value : String(value || "").toLowerCase() === "true";
}

function createHostClient(env, apiUrl = DEFAULT_COMPLETEFUL_API_ORIGIN) {
  return createCompletefulClient({
    apiKey: env?.CAPP_KEY,
    apiUrl,
    allowLiveWrites: completefulLiveWritesAllowed(env),
  });
}

export async function completefulRequest(env, method, path, options = {}) {
  const client = createHostClient(env, await completefulApiBase(env));
  return client.request(method, path.startsWith("/") ? path : "/" + path, options);
}

export function assertCompletefulMutationAllowed(env) {
  return createHostClient(env).assertMutationAllowed();
}
