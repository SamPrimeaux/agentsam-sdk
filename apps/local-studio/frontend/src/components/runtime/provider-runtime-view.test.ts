import test from "node:test";
import assert from "node:assert/strict";
import { providerRuntimeView } from "./provider-runtime-view.ts";

const now = Math.floor(Date.now() / 1000);
const evidence = (patch: Record<string, unknown> = {}) => ({
  observed_at: new Date().toISOString(),
  providers: {
    cloudflare: {
      grant: { state: "grant_recorded", accounts: [{ cloudflare_account_id: "acct", label: "Sam", containers_scope: true }] },
      discovery: { state: "verified", verified_at: "2026-12-22T00:00:00.000Z" },
      resources: [
        {
          instance_id: "tinst_go", name: "agentsam-go-worker", provider: "cloudflare", substrate: "container",
          provider_product: "cloudflare_container", status: "ready", classification: "agentsam_go_worker",
          registered: true, image: "registry.example/agentsam-go-worker:latest",
          instances: { active: 1, assigned: 0, declared: 1, reported: [{ id: "i1", state: "running" }] },
          attachable: false, exec_available: false,
          exec_unavailable_reason: "No AgentSam sandbox/container Worker binding is deployed yet.",
        },
        {
          instance_id: "tinst_sb", name: "agentsam-sandbox", provider: "cloudflare", substrate: "sandbox",
          provider_product: "cloudflare_sandbox", status: "stopped", classification: "agentsam_sandbox",
          registered: true, image: "registry.example/sandbox:latest",
          instances: { active: 0, assigned: 0, declared: 0, reported: [] },
          attachable: false, exec_available: false,
        },
      ],
      create: { available: false, reason: "sandbox_worker_not_deployed", remediation: "Deploy and bind an AgentSam sandbox/container Worker (Sam deploys)." },
      capabilities: { exec: false, pty: false, reason: "exec needs a deployed Worker binding" },
    },
    google_cloud: {
      grant: { state: "grant_recorded", connections: [{ account_identifier: "sam@example.com", read_scope: true, create_scope: false, projects: [{ project_id: "proj-one", name: "Proj One" }] }] },
      discovery: { state: "verified", verified_at: "2026-12-22T00:00:00.000Z" },
      resources: [{
        instance_id: "tinst_vm", name: "agentsam-vm-1", provider: "google_cloud", substrate: "vm",
        provider_product: "compute_engine", status: "ready", provider_state: "RUNNING",
        project_id: "proj-one", zone: "us-central1-a", machine_type: "e2-medium",
        registered: true, attachable: false, exec_available: false,
        exec_unavailable_reason: "No agentsamd connection verified.",
      }],
      create: { available: false, reason: "oauth_scope_upgrade_required", required_scope: "https://www.googleapis.com/auth/cloud-platform", remediation: "Reconnect with cloud-platform scope." },
      capabilities: { exec: false, pty: false, reason: "needs verified agentsamd" },
    },
    local_containers: {
      docker: {
        state: "reported", verified_at: "2026-12-22T01:00:00.000Z",
        containers: [{ instance_id: "tinst_c", name: "web", provider: "local", substrate: "container", provider_product: "docker", status: "ready", image: "nginx", registered: true, engine_verified: true, verified_at: "2026-12-22T01:00:00.000Z", attachable: false }],
      },
      apple_container: { state: "not_verified", verified_at: null, containers: [] },
      capabilities: { exec: false, pty: false },
    },
    ...patch,
  },
}) as never;

const machine = (patch: Record<string, unknown> = {}) => ({
  id: "tinst_mac", name: "Sam iMac", provider: "agentsam", substrate: "host", provider_product: "agentsamd",
  hostname: "Sams-iMac", platform: "darwin", arch: "arm64", last_seen_at: now,
  connection_id: "conn_mac", connection_name: "Sam iMac", transport: "direct_https",
  runtime_adapter: "agentsamd", endpoint_url: "https://mac.example.com", execution_lane: "local",
  is_active: true, health_status: "unknown", health_checked_at: null,
  status: { code: "paired_not_verified", label: "Paired · not verified", enrollment: "paired", reachability: "remote", verification: "not_verified", heartbeat: { lastSeenAt: now, fresh: true } },
  ...patch,
}) as never;

test("cloudflare applications table shows classification, image, instances, registered and exec reason", () => {
  const view = providerRuntimeView({ kind: "cf-container", evidence: evidence(), hasActiveSession: false });
  assert.equal(view.grantPresent, true);
  assert.equal(view.canRefreshDiscovery, true);
  assert.equal(view.attachable, false);
  const [table] = view.tables;
  assert.deepEqual(table.headers, ["Application", "Classification", "Image", "Instances", "Status", "Registered", "Exec/PTY"]);
  assert.equal(table.rows[0][0], "agentsam-go-worker");
  assert.equal(table.rows[0][1], "agentsam_go_worker");
  assert.match(table.rows[0][2], /agentsam-go-worker/);
  assert.match(table.rows[0][3], /1 active/);
  assert.equal(table.rows[0][5], "yes");
  assert.equal(table.rows[0][6], "not available");
  assert.match(view.exec, /Worker binding/);
  assert.doesNotMatch(view.nextAction, /^Connect Cloudflare/);
  assert.match(view.nextAction, /registered-only/);
  assert.equal(view.createAction?.label, "Create container");
  assert.match(view.createAction?.prerequisite || "", /sandbox profile/);
  assert.equal(view.sandboxProfile?.profile, "sandbox");
  assert.deepEqual(view.sandboxProfile?.hosts, ["cloudflare_container"]);
  assert.match(view.sandboxProfile?.cost || "", /per use/);
});

test("grant present never falls back to generic connect-provider next action", () => {
  for (const kind of ["cf-sandbox", "cf-container", "gcp"] as const) {
    const view = providerRuntimeView({ kind, evidence: evidence(), hasActiveSession: false });
    assert.doesNotMatch(view.nextAction, /Connect (Cloudflare|Google Cloud) in provider settings/);
  }
  const noGrant = providerRuntimeView({
    kind: "gcp",
    evidence: evidence({ google_cloud: { grant: { state: "not_connected", connections: [] }, discovery: { state: "not_run" }, resources: [], create: { available: false }, capabilities: { exec: false, pty: false } } }),
    hasActiveSession: false,
  });
  assert.match(noGrant.nextAction, /Connect Google Cloud/);
  assert.equal(noGrant.canRefreshDiscovery, false);
});

test("gcp projects and VM table are separate from exec; create names its prerequisite", () => {
  const view = providerRuntimeView({ kind: "gcp", evidence: evidence(), hasActiveSession: false });
  assert.deepEqual(view.projects, ["Proj One (proj-one)"]);
  assert.equal(view.tables[0].rows[0][0], "agentsam-vm-1");
  assert.equal(view.tables[0].rows[0][2], "us-central1-a");
  assert.match(view.tables[0].rows[0][4], /RUNNING/);
  assert.equal(view.attachable, false);
  assert.match(view.nextAction, /pair the machine daemon on the VM/);
  assert.match(view.createAction?.prerequisite || "", /cloud-platform/);
});

test("my computer auto-probes when registered but unverified; verified is attachable", () => {
  const unverified = providerRuntimeView({ kind: "local", evidence: null, machine: machine(), hasActiveSession: false });
  assert.equal(unverified.canVerify, true);
  assert.equal(unverified.shouldAutoProbe, true);
  assert.equal(unverified.attachable, false);
  assert.match(unverified.nextAction, /Verify machine/);

  const failed = providerRuntimeView({
    kind: "local", evidence: null, machine: machine(), hasActiveSession: false,
    probe: { state: "failed", error: "could not reach the device" },
  });
  assert.equal(failed.shouldAutoProbe, false);
  assert.match(failed.exec, /could not reach/);

  const verified = providerRuntimeView({
    kind: "local", evidence: null, hasActiveSession: false,
    machine: machine({ status: { code: "verified_online", label: "Verified online", enrollment: "paired", reachability: "remote", verification: "verified", heartbeat: { lastSeenAt: now, fresh: true } }, health_checked_at: now }),
  });
  assert.equal(verified.attachable, true);
  assert.equal(verified.shouldAutoProbe, false);
  assert.match(verified.nextAction, /Connect terminal/);
});

test("docker verified timestamp is lifted to the card; containers alone are not attachable", () => {
  const view = providerRuntimeView({ kind: "docker", evidence: evidence(), hasActiveSession: false });
  assert.match(view.grant, /Docker verified/);
  assert.equal(view.attachable, false);
  assert.equal(view.tables[0].rows[0][0], "web");
  assert.equal(view.tables[1].title, "Apple containers");
  assert.match(view.nextAction, /Details/);
  assert.equal(view.sandboxProfile?.profile, "sandbox");
  assert.deepEqual(view.sandboxProfile?.hosts, ["docker", "apple_container"]);
  assert.match(view.sandboxProfile?.cost || "", /no cloud per-use/);
  assert.equal(view.createAction?.label, "Create sandbox");
});

test("healthy sandbox probe makes the sandbox card attachable and create available", () => {
  const healthy = evidence();
  (healthy as never as { providers: { cloudflare: Record<string, unknown> } }).providers.cloudflare.sandbox =
    { state: "healthy", exec: true, pty: true, sandbox_id: "acct-x" };
  (healthy as never as { providers: { cloudflare: Record<string, unknown> } }).providers.cloudflare.create =
    { available: true, reason: null, remediation: "Create registers your sandbox." };
  (healthy as never as { providers: { cloudflare: Record<string, unknown> } }).providers.cloudflare.capabilities =
    { exec: true, pty: true, reason: "health probe passed" };
  const view = providerRuntimeView({ kind: "cf-sandbox", evidence: healthy, hasActiveSession: false });
  assert.equal(view.attachable, true);
  assert.equal(view.createAction?.available, true);
  assert.match(view.exec, /health probe passed/);
  assert.match(view.nextAction, /Connect terminal/);
});

test("gcp create consent scopes and available create are surfaced", () => {
  const view = providerRuntimeView({ kind: "gcp", evidence: evidence(), hasActiveSession: false });
  assert.deepEqual(view.createAction?.consentScopes,
    ["https://www.googleapis.com/auth/cloud-platform"]);
  const ready = evidence();
  (ready as never as { providers: { google_cloud: Record<string, unknown> } }).providers.google_cloud.create =
    { available: true, reason: null, cost_confirmation_required: true, remediation: "Choose and confirm." };
  const readyView = providerRuntimeView({ kind: "gcp", evidence: ready, hasActiveSession: false });
  assert.equal(readyView.createAction?.available, true);
  assert.equal(readyView.createAction?.consentScopes, undefined);
});

test("sandbox is one profile across hosts; non-sandbox cards carry none", () => {
  for (const kind of ["docker", "cf-sandbox", "cf-container"] as const) {
    const view = providerRuntimeView({ kind, evidence: evidence(), hasActiveSession: false });
    assert.equal(view.sandboxProfile?.profile, "sandbox", kind);
    assert.ok(view.sandboxProfile?.hosts.length, kind);
    assert.ok(view.sandboxProfile?.cost, kind);
  }
  for (const kind of ["local", "gcp"] as const) {
    const view = providerRuntimeView({ kind, evidence: evidence(), machine: machine(), hasActiveSession: false });
    assert.equal(view.sandboxProfile, undefined, kind);
  }
});

test("apple container card actions are real, with truthful unavailable reasons", () => {
  const unpaired = providerRuntimeView({ kind: "docker", evidence: evidence(), hasActiveSession: false });
  assert.deepEqual(unpaired.actions?.map((action) => action.id),
    ["health", "create_sandbox", "connect_terminal", "logs", "stop", "delete"]);
  assert.ok(unpaired.actions?.every((action) => !action.available && /Pair this computer/.test(action.reason || "")));

  const paired = providerRuntimeView({
    kind: "docker", evidence: evidence(), hasActiveSession: false, localConnectionId: "conn_mac",
  });
  const byId = Object.fromEntries((paired.actions || []).map((action) => [action.id, action]));
  assert.equal(byId.health.available, true);
  assert.equal(byId.create_sandbox.available, true);
  // No Apple containers registered: connect/logs/stop/delete stay unavailable
  // with the exact prerequisite, never a generic connect.
  assert.equal(byId.connect_terminal.available, false);
  assert.match(byId.connect_terminal.reason || "", /No running Apple container/);
  assert.equal(byId.logs.available, false);
  assert.match(byId.delete.reason || "", /No Apple containers registered/);

  const withApple = evidence();
  (withApple as never as { providers: { local_containers: { apple_container: unknown } } })
    .providers.local_containers.apple_container = {
      state: "reported", verified_at: "2026-12-22T01:00:00.000Z",
      containers: [{ instance_id: "tinst_a", name: "sandbox", provider: "local", substrate: "container", provider_product: "apple_container", status: "ready", image: "node:22", registered: true, attachable: false }],
    };
  const ready = providerRuntimeView({
    kind: "docker", evidence: withApple, hasActiveSession: false, localConnectionId: "conn_mac",
  });
  assert.ok(ready.actions?.every((action) => action.available), JSON.stringify(ready.actions));
  assert.match(ready.sandboxProfile?.cost || "", /no cloud per-use/);
  assert.match(ready.sandboxProfile?.lifecycle || "", /delete when done/);
});
