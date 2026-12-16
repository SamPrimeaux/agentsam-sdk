import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";

const migration = readFileSync(new URL("../migrations/1476_cloudflare_email_activity_permission.sql", import.meta.url), "utf8");

test("Cloudflare Email Activity adds Analytics Read as a separate opt-in capability, idempotently", () => {
  const db = new DatabaseSync(":memory:");
  try {
    db.exec("CREATE TABLE agentsam_plugins (plugin_key TEXT, provider_key TEXT, plugin_kind TEXT, config_json TEXT, metadata_json TEXT);");
    const config = {
      oauth_permissions: {
        capabilities: [
          { id: "cloudflare.email.routing", label: "Email Routing", scopes: ["zone-settings.read", "zone-settings.write"] },
          { id: "cloudflare.email.sending", label: "Email Sending", scopes: ["email-sending.read", "email-sending.write"] },
        ],
        available_permissions: [
          { scope: "zone-settings.read", label: "Zone Settings Read", category: "email-messaging" },
        ],
      },
    };
    db.prepare("INSERT INTO agentsam_plugins VALUES (?,?,?,?,?)").run(
      "cloudflare-media-messaging", "cloudflare", "oauth", JSON.stringify(config),
      JSON.stringify({ permission_scope_count: 22, requested_scope_count: 22 }),
    );

    db.exec(migration);
    db.exec(migration);

    const row = db.prepare("SELECT config_json,metadata_json FROM agentsam_plugins").get();
    const migrated = JSON.parse(row.config_json).oauth_permissions;
    const activity = migrated.capabilities.filter(item => item.id === "cloudflare.email.routing.activity");
    const analytics = migrated.available_permissions.filter(item => item.scope === "analytics.read");
    assert.equal(activity.length, 1);
    assert.deepEqual(activity[0].scopes, ["analytics.read"]);
    assert.equal(analytics.length, 1);
    assert.equal(analytics[0].category, "analytics-logs");
    assert.equal(JSON.parse(row.metadata_json).permission_scope_count, 23);
    assert.equal(JSON.parse(row.metadata_json).requested_scope_count, 23);
    assert.deepEqual(migrated.capabilities[0].scopes, ["zone-settings.read", "zone-settings.write"]);
    assert.deepEqual(migrated.capabilities[1].scopes, ["email-sending.read", "email-sending.write"]);
  } finally {
    db.close();
  }
});
