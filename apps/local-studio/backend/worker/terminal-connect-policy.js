import { accountPolicyFor } from "./account-policy.js";

// The generic terminal/runtime endpoints do not own environment definitions
// and cannot enforce these per-workload constraints. Both entry points use
// this guard until canonical environment policy can be resolved by identity.
const ENVIRONMENT_CONSTRAINT_FIELDS = new Set([
  "environment_id", "environmentId", "execution_environment_id", "executionEnvironmentId",
  "network_policy", "networkPolicy", "secret_grants", "secretGrants", "vault_grants", "vaultGrants",
  "secret_refs", "secretRefs", "workload_identity", "workloadIdentity",
  "environment_revision", "environmentRevision",
]);
export function unsupportedRuntimeEnvironmentConstraints(body = {}) {
  const input = body.input && typeof body.input === "object" && !Array.isArray(body.input) ? body.input : {};
  return [...ENVIRONMENT_CONSTRAINT_FIELDS].some(field => Object.hasOwn(body, field) || Object.hasOwn(input, field));
}

export async function terminalWorkloadPolicyFailure(db, accountId) {
  let policy;
  try { policy = await accountPolicyFor(db, accountId); }
  catch { return { status: 503, error: "account_policy_unavailable", message: "Account execution policy is unavailable. Try again." }; }
  if (!policy) return { status: 503, error: "account_policy_unavailable", message: "Account execution policy is unavailable. Try again." };
  if (Number(policy.terminal_enabled) !== 1) return { status: 403, error: "terminal_disabled", message: "Terminal workload execution is disabled by account policy." };
  return null;
}

/**
 * Keep terminal location, isolation and provider independent. Reject ambiguous
 * defaults before the request reaches the shared ExecOS control plane.
 */
export function validateTerminalRuntimeTarget(body = {}) {
  if (!body || typeof body !== "object" || Array.isArray(body)) {
    return { status: 400, error: "input_invalid", message: "Select a valid runtime target." };
  }
  if (unsupportedRuntimeEnvironmentConstraints(body)) {
    return { status: 422, error: "runtime_environment_constraints_unsupported", message: "The runtime endpoint cannot enforce the requested environment restrictions." };
  }
  const lane = String(body.kind || "").trim().toLowerCase();
  const providerId = String(body.runtime_provider_id || "").trim().toLowerCase();
  const isolationMode = String(body.isolation_mode || "").trim().toLowerCase();
  const executionLocation = String(body.execution_location || "").trim().toLowerCase();
  const connectionId = String(body.connection_id || "").trim();
  // Reconnect identity: the daemon/ExecOS session id and the durable
  // terminal_sessions row id travel with the request so a reconnect
  // re-attaches the same PTY instead of silently starting a new shell.
  for (const field of ["session_id", "terminal_session_id"]) {
    const value = String(body[field] || "").trim();
    if (value && !/^[a-z0-9][a-z0-9_-]{2,127}$/i.test(value)) {
      return { status: 400, error: "invalid_terminal_session_id", message: "Reconnect session id is malformed." };
    }
  }

  const surface = String(body.surface || "").trim().toLowerCase();
  if (surface && !["desktop", "web", "cli", "rc", "sandbox"].includes(surface)) {
    return { status: 400, error: "invalid_terminal_surface" };
  }
  if (lane && !["local", "remote", "sandbox"].includes(lane)) {
    return { status: 400, error: "invalid_terminal_lane" };
  }
  if (lane === "sandbox" && !providerId && (!connectionId || connectionId === "runtime-auto")) {
    return { status: 400, error: "sandbox_provider_required", message: "Select a sandbox provider or an explicit registered connection." };
  }
  if (providerId === "docker_engine" && lane === "local" && (!connectionId || connectionId === "runtime-auto")) {
    return { status: 400, error: "docker_connection_required", message: "Docker must be selected through an explicit Docker connection; local machine execution uses agentsamd." };
  }
  if ((providerId === "cloudflare_container" && isolationMode !== "container") || (providerId === "cloudflare_sandbox" && isolationMode !== "sandbox")) {
    return { status: 400, error: "runtime_isolation_mismatch" };
  }
  if ((providerId === "agentsamd" || providerId === "docker_engine") && executionLocation && executionLocation !== "local") {
    return { status: 400, error: "runtime_location_mismatch" };
  }
  if ((providerId === "google_cloud" || providerId.startsWith("cloudflare_")) && executionLocation && executionLocation !== "remote") {
    return { status: 400, error: "runtime_location_mismatch" };
  }
  return null;
}
