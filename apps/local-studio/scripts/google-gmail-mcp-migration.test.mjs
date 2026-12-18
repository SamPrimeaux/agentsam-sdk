import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";
import { isEngineEligible, migrationEngine, POSTGRES_ENGINE } from "./migration-plan.mjs";

const MIGRATIONS = new URL("../backend/migrations/", import.meta.url);
const FILE = "1484_google_gmail_mcp_provider_managed.sql";
const sql = readFileSync(new URL(FILE, MIGRATIONS), "utf8");

const SCHEMA = `
  CREATE TABLE agentsam_plugins(
    id TEXT PRIMARY KEY, plugin_key TEXT, provider_key TEXT, plugin_kind TEXT, endpoint_url TEXT, transport TEXT,
    oauth_connect_url TEXT, capabilities_json TEXT, tool_lanes_json TEXT, health_strategy TEXT,
    config_json TEXT, metadata_json TEXT, updated_at INTEGER);
  CREATE TABLE agentsam_capabilities(capability_key TEXT PRIMARY KEY, domain TEXT, is_active INTEGER);
  CREATE TABLE agentsam_tools(
    id TEXT PRIMARY KEY, tool_name TEXT UNIQUE, plugin_id TEXT, handler_key TEXT, handler_config TEXT,
    mcp_service_url TEXT, capability_key TEXT, updated_at INTEGER);
  CREATE TABLE agentsam_tool_policy(
    tool_id TEXT PRIMARY KEY, dispatch_target TEXT, connector_access_class TEXT, requires_approval INTEGER,
    requires_confirmation INTEGER, oauth_visible INTEGER, connector_visible INTEGER, updated_at INTEGER);
  CREATE TABLE agentsam_tool_capabilities(tool_id TEXT, capability_key TEXT);
  INSERT INTO agentsam_capabilities VALUES ('email.read','email',1),('email.send','email',1),('email.modify','email',1),('email.draft','email',1),('crm.read','crm',1);
  INSERT INTO agentsam_plugins VALUES ('plg_gmail','google-gmail','google_gmail','oauth','https://legacy.example/mcp','http_rest',NULL,'[]','[]','none','{"keep":true}','{}',0);
  INSERT INTO agentsam_plugins VALUES ('plg_other','github','github','oauth','https://github.example/mcp','http_rest',NULL,'[]','[]','none','{}','{}',0);
  INSERT INTO agentsam_tools VALUES
    ('t_search','agentsam_gmail_mcp_search_threads','plg_gmail',NULL,'{}',NULL,'email.read',0),
    ('t_send','agentsam_gmail_mcp_send_message','plg_gmail',NULL,'{}',NULL,'email.send',0),
    ('t_label','agentsam_gmail_mcp_create_label','plg_gmail',NULL,'{}',NULL,'email.draft',0),
    ('t_other','agentsam_github_tree','plg_other','tree','{}','https://github.example/mcp','crm.read',0);
  INSERT INTO agentsam_tool_policy VALUES
    ('t_search','internal','read',1,1,0,0,0),('t_send','internal','read',1,1,0,0,0),
    ('t_label','internal','read',1,1,0,0,0),('t_other','internal','read',1,1,0,0,0);
  INSERT INTO agentsam_tool_capabilities VALUES ('t_label','email.draft'),('t_other','crm.read');
`;

const snapshot = (db, table) => db.prepare(`SELECT * FROM ${table} ORDER BY 1`).all();

test("migration number is unique (no collision with another migration)", () => {
  const names = readdirSync(MIGRATIONS).filter((name) => name.endsWith(".sql"));
  const number = FILE.split("_")[0];
  assert.deepEqual(names.filter((name) => name.startsWith(number + "_")), [FILE]);
});

test("Gmail MCP migration is D1-only and creates no tables", () => {
  assert.equal(migrationEngine(sql), "d1");
  assert.equal(isEngineEligible(sql, POSTGRES_ENGINE), false);
  assert.doesNotMatch(sql, /\b(CREATE|DROP|ALTER)\s+(TABLE|VIEW|INDEX|TRIGGER)\b/i);
  assert.doesNotMatch(sql, /\bINSERT\s+INTO\b/i);
});

test("Gmail MCP migration is idempotent and only repoints the google-gmail plugin and its provider tools", () => {
  const db = new DatabaseSync(":memory:");
  try {
    db.exec(SCHEMA);
    const tablesBefore = db.prepare("SELECT name FROM sqlite_master WHERE type='table' ORDER BY name").all();
    const otherBefore = db.prepare("SELECT * FROM agentsam_plugins WHERE plugin_key='github'").get();
    db.exec(sql);
    const afterFirst = { plugins: snapshot(db, "agentsam_plugins").map(({ updated_at, ...row }) => row), tools: snapshot(db, "agentsam_tools").map(({ updated_at, ...row }) => row), policy: snapshot(db, "agentsam_tool_policy").map(({ updated_at, ...row }) => row), caps: snapshot(db, "agentsam_tool_capabilities") };
    db.exec(sql);
    const afterSecond = { plugins: snapshot(db, "agentsam_plugins").map(({ updated_at, ...row }) => row), tools: snapshot(db, "agentsam_tools").map(({ updated_at, ...row }) => row), policy: snapshot(db, "agentsam_tool_policy").map(({ updated_at, ...row }) => row), caps: snapshot(db, "agentsam_tool_capabilities") };
    assert.deepEqual(afterSecond, afterFirst);
    assert.deepEqual(db.prepare("SELECT name FROM sqlite_master WHERE type='table' ORDER BY name").all(), tablesBefore);

    const plugin = db.prepare("SELECT * FROM agentsam_plugins WHERE plugin_key='google-gmail'").get();
    assert.equal(plugin.endpoint_url, "https://gmailmcp.googleapis.com/mcp/v1");
    assert.equal(plugin.transport, "remote_jsonrpc");
    assert.equal(plugin.health_strategy, "oauth_probe");
    const config = JSON.parse(plugin.config_json);
    assert.equal(config.keep, true, "existing plugin config is preserved");
    assert.equal(config.mcp.protocol_version, "2026-07-28");
    assert.ok(config.oauth_permissions.required_scopes.includes("https://www.googleapis.com/auth/gmail.send"));
    // Capabilities come from the DB registry, not from the migration text.
    assert.deepEqual(JSON.parse(plugin.capabilities_json).sort(), ["email.draft", "email.modify", "email.read", "email.send"]);

    const other = db.prepare("SELECT * FROM agentsam_plugins WHERE plugin_key='github'").get();
    assert.deepEqual(other, otherBefore);
    assert.equal(db.prepare("SELECT mcp_service_url FROM agentsam_tools WHERE tool_name='agentsam_github_tree'").get().mcp_service_url, "https://github.example/mcp");

    const send = db.prepare("SELECT t.handler_key, t.mcp_service_url, t.handler_config, p.dispatch_target, p.connector_access_class, p.requires_approval FROM agentsam_tools t JOIN agentsam_tool_policy p ON p.tool_id=t.id WHERE t.tool_name='agentsam_gmail_mcp_send_message'").get();
    assert.equal(send.handler_key, "send_message");
    assert.equal(send.mcp_service_url, "https://gmailmcp.googleapis.com/mcp/v1");
    assert.equal(JSON.parse(send.handler_config).dispatch_target_override, "mcp");
    assert.equal(JSON.parse(send.handler_config).remote_tool, "send_message");
    assert.equal(send.dispatch_target, "mcp");
    assert.equal(send.connector_access_class, "write");
    assert.equal(send.requires_approval, 0, "approval is Google's elicitation plus account policy, not a second local gate");
    assert.equal(db.prepare("SELECT connector_access_class FROM agentsam_tool_policy WHERE tool_id='t_search'").get().connector_access_class, "read");
    assert.equal(db.prepare("SELECT capability_key FROM agentsam_tools WHERE tool_name='agentsam_gmail_mcp_create_label'").get().capability_key, "email.modify");
    assert.equal(db.prepare("SELECT capability_key FROM agentsam_tool_capabilities WHERE tool_id='t_label'").get().capability_key, "email.modify");
  } finally {
    db.close();
  }
});
