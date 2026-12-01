/**
 * Keep terminal location, isolation and provider independent. Reject ambiguous
 * defaults before the request reaches the shared ExecOS control plane.
 */
export function validateTerminalRuntimeTarget(body = {}) {
  const lane = String(body.kind || "").trim().toLowerCase();
  const providerId = String(body.runtime_provider_id || "").trim().toLowerCase();
  const isolationMode = String(body.isolation_mode || "").trim().toLowerCase();
  const executionLocation = String(body.execution_location || "").trim().toLowerCase();
  const connectionId = String(body.connection_id || "").trim();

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
