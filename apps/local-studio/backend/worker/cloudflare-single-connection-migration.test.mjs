import assert from "node:assert/strict";
import fs from "node:fs";
import test from "node:test";
import { DatabaseSync } from "node:sqlite";

test("Cloudflare permission packs are connectable plugins after 1473", () => {
  const db = new DatabaseSync(":memory:");
  try {
    db.exec("CREATE TABLE agentsam_plugins (plugin_key TEXT PRIMARY KEY, provider_key TEXT, plugin_kind TEXT, config_json TEXT, composer_visible INTEGER, settings_visible INTEGER, updated_at INTEGER)");
    const insert = db.prepare("INSERT INTO agentsam_plugins VALUES (?,?,?,?,?,?,?)");
    insert.run("cloudflare", "cloudflare", "oauth", "{}", 1, 1, 1);
    insert.run("cloudflare-developer-platform", "cloudflare", "oauth",
      JSON.stringify({oauth_permissions:{version:1,packs:[{id:"cloudflare-developer-platform"}]}}), 1, 1, 1);
    insert.run("cloudflare-network-observability", "cloudflare", "oauth",
      JSON.stringify({oauth_permissions:{version:1,packs:[{id:"cloudflare-network-observability"}]}}), 1, 1, 1);
    insert.run("github", "github", "oauth", "{}", 1, 1, 1);
    const migration = fs.readFileSync(new URL("../migrations/1472_cloudflare_single_connection_permissions.sql", import.meta.url), "utf8");
    db.exec(migration);
    db.exec(fs.readFileSync(new URL("../migrations/1473_cloudflare_permission_packs_visible.sql", import.meta.url), "utf8"));
    const rows = db.prepare("SELECT plugin_key,composer_visible,settings_visible FROM agentsam_plugins ORDER BY plugin_key").all();
    const byKey = new Map(rows.map(row => [row.plugin_key,row]));
    assert.equal(byKey.get("cloudflare").settings_visible, 1);
    assert.equal(byKey.get("cloudflare").composer_visible, 1);
    assert.equal(byKey.get("cloudflare-developer-platform").settings_visible, 1);
    assert.equal(byKey.get("cloudflare-developer-platform").composer_visible, 1);
    assert.equal(byKey.get("cloudflare-network-observability").settings_visible, 1);
    assert.equal(byKey.get("cloudflare-network-observability").composer_visible, 1);
    assert.equal(byKey.get("github").settings_visible, 1);
    assert.equal(byKey.get("github").composer_visible, 1);
  } finally {
    db.close();
  }
});
