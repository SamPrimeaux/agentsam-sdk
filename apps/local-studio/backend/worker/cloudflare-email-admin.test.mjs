import test from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import {
  buildCloudflareRoutingRulePayload,
  classifyCloudflareMx,
  CLOUDFLARE_EMAIL_READ_SCOPES,
  CLOUDFLARE_EMAIL_WRITE_SCOPES,
  CLOUDFLARE_EMAIL_ACTIVITY_SCOPE,
  handleCloudflareEmailAdminApi,
} from "./cloudflare-email-admin.js";

test("Cloudflare MX classification distinguishes active routing, external providers, and no MX", () => {
  assert.deepEqual(classifyCloudflareMx([
    "14 route3.mx.cloudflare.net.",
    "60 route2.mx.cloudflare.net.",
    "90 route1.mx.cloudflare.net.",
  ]), {
    state: "cloudflare",
    records: [
      "14 route3.mx.cloudflare.net",
      "60 route2.mx.cloudflare.net",
      "90 route1.mx.cloudflare.net",
    ],
  });
  assert.equal(classifyCloudflareMx(["10 inbound-smtp.us-east-1.amazonaws.com."]).state, "external");
  assert.equal(classifyCloudflareMx([]).state, "none");
});

test("Email Activity is an opt-in capability and is not included in the default email grant", () => {
  assert.equal(CLOUDFLARE_EMAIL_ACTIVITY_SCOPE, "analytics.read");
  assert.ok(!CLOUDFLARE_EMAIL_READ_SCOPES.includes(CLOUDFLARE_EMAIL_ACTIVITY_SCOPE));
  assert.ok(!CLOUDFLARE_EMAIL_WRITE_SCOPES.includes(CLOUDFLARE_EMAIL_ACTIVITY_SCOPE));
});

test("Cloudflare Email permissions include only the required routing and sending read/write scopes", () => {
  assert.deepEqual(CLOUDFLARE_EMAIL_READ_SCOPES, [
    "zone-settings.read", "email-routing-address.read", "email-routing-rule.read", "email-sending.read",
  ]);
  assert.deepEqual(CLOUDFLARE_EMAIL_WRITE_SCOPES, [
    "zone-settings.write", "email-routing-address.write", "email-routing-rule.write", "email-sending.write",
  ]);
});

test("AgentSam Worker routing rule payload is zone-scoped and API-managed", () => {
  const result = buildCloudflareRoutingRulePayload({
    domain: "inneranimalmedia.com", localPart: "agent-inbox", action: "worker",
  });
  assert.equal(result.address, "agent-inbox@inneranimalmedia.com");
  assert.deepEqual(result.payload, {
    actions: [{ type: "worker", value: ["agentsam-sdk"] }],
    matchers: [{ type: "literal", field: "to", value: "agent-inbox@inneranimalmedia.com" }],
    enabled: true,
    name: "AgentSam · agent-inbox@inneranimalmedia.com",
    source: "api",
  });
});

test("forward and drop rules have the correct Cloudflare action contract", () => {
  assert.deepEqual(buildCloudflareRoutingRulePayload({
    domain: "inneranimalmedia.com", localPart: "support", action: "forward", destination: "help@example.net",
  }).payload.actions, [{ type: "forward", value: ["help@example.net"] }]);
  assert.deepEqual(buildCloudflareRoutingRulePayload({
    domain: "inneranimalmedia.com", localPart: "discard", action: "drop",
  }).payload.actions, [{ type: "drop" }]);
});

test("routing rule builder rejects malformed local parts, external destinations, and arbitrary workers", () => {
  assert.throws(() => buildCloudflareRoutingRulePayload({ domain: "inneranimalmedia.com", localPart: "a@evil.com", action: "worker" }), /invalid_email_local_part/);
  assert.throws(() => buildCloudflareRoutingRulePayload({ domain: "inneranimalmedia.com", localPart: "support", action: "forward", destination: "not-an-email" }), /verified_destination_required/);
  assert.throws(() => buildCloudflareRoutingRulePayload({ domain: "inneranimalmedia.com", localPart: "support", action: "worker", workerName: "other-worker" }), /unsupported_email_worker/);
  assert.throws(() => buildCloudflareRoutingRulePayload({ domain: "not_a_domain", localPart: "support", action: "worker" }), /invalid_email_domain/);
});

const TEST_ZONE_ID = "a".repeat(32);
const TEST_RULE_ID = "c".repeat(32);

function cloudflareEmailAdminFixture({ scopes = ["analytics.read", "email-routing-rule.read", "email-routing-rule.write"] } = {}) {
  const sqlite = new DatabaseSync(":memory:");
  sqlite.exec(
    "CREATE TABLE account_cloudflare_resources (account_id TEXT NOT NULL, resource_id TEXT NOT NULL, resource_name TEXT NOT NULL, resource_type TEXT NOT NULL);" +
    "CREATE TABLE domains (id TEXT PRIMARY KEY, zone_id TEXT, domain_name TEXT);" +
    "CREATE TABLE email_domain_providers (id TEXT PRIMARY KEY, account_id TEXT, domain_id TEXT, provider TEXT, can_send INTEGER, can_receive INTEGER, verification_status TEXT);"
  );
  sqlite.prepare("INSERT INTO account_cloudflare_resources VALUES (?,?,?,?)")
    .run("acct_1", TEST_ZONE_ID, "inneranimalmedia.com", "zone");
  sqlite.prepare("INSERT INTO domains VALUES (?,?,?)")
    .run("domain_1", TEST_ZONE_ID, "inneranimalmedia.com");
  sqlite.prepare("INSERT INTO email_domain_providers VALUES (?,?,?,?,?,?,?)")
    .run("provider_1", "acct_1", "domain_1", "cloudflare", 1, 1, "verified");

  const DB = {
    prepare(sql) {
      const statement = sqlite.prepare(sql);
      let values = [];
      return {
        bind(...args) { values = args; return this; },
        async all() { return { results: statement.all(...values) }; },
        async first() { return statement.get(...values) || null; },
        async run() {
          const result = statement.run(...values);
          return { changes: Number(result.changes || 0), meta: { changes: Number(result.changes || 0) } };
        },
      };
    },
  };
  return {
    DB,
    sqlite,
    env: {
      DB,
      pluginOAuthStore: {
        async resolveAccessToken(accountId) {
          assert.equal(accountId, "acct_1");
          return {
            bearerToken: "test-cloudflare-token",
            accountId: "cf_account_1",
            accountLabel: "Test Cloudflare account",
            grantedScopes: scopes,
          };
        },
      },
    },
    close() { sqlite.close(); },
  };
}

test("Email Activity queries the documented zone-level GraphQL dataset with optional Analytics Read", async t => {
  const fixture = cloudflareEmailAdminFixture();
  t.after(() => fixture.close());
  const calls = [];
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async (input, init = {}) => {
    calls.push({ url: String(input), body: init.body ? JSON.parse(init.body) : null });
    return Response.json({
      data: { viewer: { zones: [{ emailRoutingAdaptive: [{
        datetime: "2026-12-16T04:00:00Z",
        from: "sender@example.net",
        to: "support@inneranimalmedia.com",
        subject: "Support request",
        status: "Forwarded",
        action: "forward",
        ruleMatched: TEST_RULE_ID,
        messageId: "mail_1",
        errorDetail: "",
        dkim: "pass",
        dmarc: "pass",
        spf: "pass",
        isSpam: 0,
      }] }] } },
    });
  };
  t.after(() => { globalThis.fetch = originalFetch; });

  const response = await handleCloudflareEmailAdminApi(
    new Request("https://studio.example/api/mail/cloudflare/domains/" + TEST_ZONE_ID + "/activity?range=24h"),
    fixture.env,
    "acct_1",
  );
  const body = await response.json();
  assert.equal(response.status, 200, JSON.stringify(body));
  assert.equal(body.events.length, 1);
  assert.equal(body.events[0].messageId, "mail_1");
  assert.equal(calls.length, 1);
  assert.equal(calls[0].url, "https://api.cloudflare.com/client/v4/graphql");
  assert.ok(calls[0].body.query.includes("emailRoutingAdaptive"));
  assert.ok(calls[0].body.query.includes("datetime_geq: $start"));
  assert.ok(calls[0].body.query.includes("datetime_leq: $end"));
  assert.equal(calls[0].body.variables.zoneTag, TEST_ZONE_ID);
  assert.equal(calls[0].body.variables.start.endsWith("Z"), true);
  assert.equal(calls[0].body.variables.end.endsWith("Z"), true);
});

test("Email Activity fails closed when Analytics Read was not granted", async t => {
  const fixture = cloudflareEmailAdminFixture({ scopes: ["email-routing-rule.read"] });
  t.after(() => fixture.close());
  const originalFetch = globalThis.fetch;
  let called = false;
  globalThis.fetch = async () => { called = true; return Response.json({ data: {} }); };
  t.after(() => { globalThis.fetch = originalFetch; });

  const response = await handleCloudflareEmailAdminApi(
    new Request("https://studio.example/api/mail/cloudflare/domains/" + TEST_ZONE_ID + "/activity"),
    fixture.env,
    "acct_1",
  );
  const body = await response.json();
  assert.equal(response.status, 409);
  assert.equal(body.error, "cloudflare_email_scopes_required");
  assert.deepEqual(body.missingScopes, ["analytics.read"]);
  assert.equal(called, false);
});

test("Email Activity rejects foreign zones and unsupported ranges before querying Cloudflare", async t => {
  const fixture = cloudflareEmailAdminFixture();
  t.after(() => fixture.close());
  const originalFetch = globalThis.fetch;
  let called = false;
  globalThis.fetch = async () => { called = true; return Response.json({ data: {} }); };
  t.after(() => { globalThis.fetch = originalFetch; });

  const foreign = await handleCloudflareEmailAdminApi(
    new Request("https://studio.example/api/mail/cloudflare/domains/" + "b".repeat(32) + "/activity"),
    fixture.env,
    "acct_1",
  );
  assert.equal(foreign.status, 404);
  assert.equal((await foreign.json()).error, "cloudflare_zone_not_owned");

  const invalidRange = await handleCloudflareEmailAdminApi(
    new Request("https://studio.example/api/mail/cloudflare/domains/" + TEST_ZONE_ID + "/activity?range=90d"),
    fixture.env,
    "acct_1",
  );
  assert.equal(invalidRange.status, 400);
  assert.equal((await invalidRange.json()).error, "invalid_email_activity_range");
  assert.equal(called, false);
});

test("AgentSam rule toggle uses PUT internally and PATCH with Cloudflare", async t => {
  const fixture = cloudflareEmailAdminFixture();
  t.after(() => fixture.close());
  const currentRule = {
    id: TEST_RULE_ID,
    name: "Support",
    enabled: true,
    source: "api",
    priority: 10,
    actions: [{ type: "forward", value: ["support@example.net"] }],
    matchers: [{ type: "literal", field: "to", value: "support@inneranimalmedia.com" }],
  };
  const calls = [];
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async (input, init = {}) => {
    calls.push({ url: String(input), method: init.method || "GET", body: init.body ? JSON.parse(init.body) : null });
    if ((init.method || "GET") === "GET") return Response.json({ success: true, result: [currentRule] });
    return Response.json({ success: true, result: { ...currentRule, enabled: false } });
  };
  t.after(() => { globalThis.fetch = originalFetch; });

  const response = await handleCloudflareEmailAdminApi(
    new Request(
      "https://studio.example/api/mail/cloudflare/domains/" + TEST_ZONE_ID + "/rules/" + TEST_RULE_ID,
      { method: "PUT", headers: { "content-type": "application/json" }, body: JSON.stringify({ enabled: false }) },
    ),
    fixture.env,
    "acct_1",
  );
  const body = await response.json();
  assert.equal(response.status, 200, JSON.stringify(body));
  assert.equal(calls.length, 2);
  assert.equal(calls[0].method, "GET");
  assert.equal(calls[1].method, "PATCH");
  assert.equal(calls[1].body.enabled, false);
  assert.deepEqual(calls[1].body.actions, currentRule.actions);
  assert.deepEqual(calls[1].body.matchers, currentRule.matchers);
  assert.equal(calls[1].body.priority, 10);
});
