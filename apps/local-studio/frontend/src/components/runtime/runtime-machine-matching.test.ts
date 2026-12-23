import assert from "node:assert/strict";
import test from "node:test";
import { isVerifiedMachine, machineMatchesRuntime, selectRuntimeMachine } from "./runtime-machine-matching.ts";

const now = Math.floor(Date.now() / 1000);
const status = (code: string) => ({ code, label: code, enrollment: "paired", reachability: "remote", verification: "not_verified", heartbeat: { lastSeenAt: now, fresh: true } });
const machine = (patch: Record<string, unknown>) => ({
  id: "tinst_a", name: "Sam iMac", provider: "agentsam", substrate: "host", provider_product: "agentsamd",
  last_seen_at: now, connection_id: "conn_a", connection_name: "Sam iMac", transport: "direct_https",
  runtime_adapter: "agentsamd", endpoint_url: "https://mac.example.com", execution_lane: "local",
  is_active: true, is_default: false, priority: 50, health_status: "unknown", health_checked_at: null,
  status: status("paired_not_verified"), ...patch,
}) as never;

test("structured matching does not cross-match providers by name", () => {
  // A local agentsamd machine named like a cloud product is still local.
  assert.equal(machineMatchesRuntime("local", machine({ name: "google-cloud-box" })), true);
  assert.equal(machineMatchesRuntime("gcp", machine({ name: "google-cloud-box" })), false);
  assert.equal(machineMatchesRuntime("gcp", machine({ provider: "google_cloud", execution_lane: "remote" })), true);
  assert.equal(machineMatchesRuntime("local", machine({ execution_lane: "remote" })), false);
  assert.equal(machineMatchesRuntime("local", machine({ substrate: "container" })), false);
  assert.equal(machineMatchesRuntime("cf-sandbox", machine({ runtime_adapter: "cloudflare_container" })), false);
  assert.equal(machineMatchesRuntime("cf-container", machine({ runtime_adapter: "cloudflare_container" })), true);
  assert.equal(machineMatchesRuntime("docker", machine({ runtime_adapter: "docker_engine" })), true);
  assert.equal(machineMatchesRuntime("local", machine({ connection_id: null })), false);
});

test("duplicate candidates rank verified first and are surfaced, not hidden", () => {
  const stale = machine({ connection_id: "conn_stale", is_default: true, priority: 1, status: status("probe_failed") });
  const live = machine({ connection_id: "conn_live", priority: 90, status: status("verified_online") });
  const localOnly = machine({ connection_id: "conn_local", endpoint_url: null, is_active: false, status: status("paired_local_only") });
  const { machine: selected, duplicateCount } = selectRuntimeMachine("local", [stale, localOnly, live] as never);
  assert.equal((selected as { connection_id: string }).connection_id, "conn_live");
  assert.equal(duplicateCount, 2);
});

test("heartbeat never proves health; only server-verified status does", () => {
  assert.equal(isVerifiedMachine(machine({ last_seen_at: now, health_status: "healthy", health_checked_at: now - 3600 })), false);
  assert.equal(isVerifiedMachine(machine({ status: status("verified_online") })), true);
  assert.equal(isVerifiedMachine(machine({ status: status("paired_local_only") })), false);
  assert.equal(isVerifiedMachine(undefined), false);
});
