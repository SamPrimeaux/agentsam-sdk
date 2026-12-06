import assert from "node:assert/strict";
import test from "node:test";
import { DatabaseSync } from "node:sqlite";
import { readPluginWorkspace } from "../backend/worker/plugin-workspace.js";

const endpoint = "https://plugins.inneranimalmedia.com/mcp/brand";
const accountId = "au_owner";

function fixture({ pluginKey = "agentsam-demo" } = {}) {
  const sqlite = new DatabaseSync(":memory:");
  sqlite.exec(`
    CREATE TABLE agentsam_plugins(id TEXT, plugin_key TEXT, endpoint_url TEXT);
    CREATE TABLE agentsam_plugin_installations(
      id TEXT PRIMARY KEY, plugin_id TEXT, account_id TEXT, instance_key TEXT,
      setup_status TEXT, enabled INTEGER, secret_ref TEXT
    );
    CREATE TABLE agentsam_tools(
      id TEXT, account_id TEXT, plugin_key TEXT, tool_key TEXT, tool_name TEXT,
      input_schema TEXT, handler_config TEXT, is_active INTEGER, sort_priority INTEGER,
      connector_visible INTEGER, risk_level TEXT, requires_approval INTEGER,
      requires_confirmation INTEGER, connector_access_class TEXT, dispatch_target TEXT,
      handler_key TEXT, description TEXT, output_schema TEXT, intent_tags TEXT, tool_category TEXT
    );
    CREATE TABLE brands (
      id TEXT PRIMARY KEY, parent_brand_id TEXT, name TEXT NOT NULL, slug TEXT NOT NULL UNIQUE,
      display_name TEXT, tagline TEXT, description TEXT, mission TEXT, architecture_model TEXT,
      status TEXT, priority INTEGER, tags TEXT, domain TEXT, alternate_domains TEXT, subdomain TEXT,
      meta_title TEXT, meta_description TEXT, meta_keywords TEXT, og_image_url TEXT,
      twitter_handle TEXT, canonical_base_url TEXT, theme_json TEXT, settings_json TEXT,
      timezone TEXT, service_tier TEXT, is_public INTEGER, requires_oauth INTEGER, notes TEXT,
      usage_notes TEXT, project_id TEXT, metadata_json TEXT, created_at TEXT, updated_at TEXT
    );
    CREATE TABLE brand_asset (
      id TEXT PRIMARY KEY, account_id TEXT NOT NULL, brand_slug TEXT NOT NULL,
      asset_key TEXT NOT NULL, version TEXT, category TEXT NOT NULL, title TEXT,
      alt_text TEXT, description TEXT, meta_json TEXT, created_at INTEGER, updated_at INTEGER
    );
  `);
  sqlite.prepare("INSERT INTO agentsam_plugins VALUES (?,?,?)")
    .run("plg_brand", pluginKey, endpoint);
  sqlite.prepare("INSERT INTO agentsam_plugin_installations VALUES (?,?,?,?,?,?,?)")
    .run("pinst_brand", "plg_brand", accountId, "catalog-v1", "connected", 1, null);
  sqlite.prepare(`INSERT INTO brands (
    id,name,slug,display_name,architecture_model,status,priority,theme_json,settings_json,metadata_json
  ) VALUES (?,?,?,?,?,?,?,?,?,?)`).run(
    "brand_primetech", "PrimeTech", "primetech", "PrimeTech", "master_brand", "active", 1, "{}", "{}", "{}"
  );

  const env = { DB: {
    prepare(sql) {
      const stmt = sqlite.prepare(sql);
      let args = [];
      const bound = {
        bind(...values) { args = values; return bound; },
        first() { return stmt.get(...args) || null; },
        all() { return { results: stmt.all(...args) }; },
        run() { const result = stmt.run(...args); return { success: true, meta: { changes: result.changes } }; },
      };
      return bound;
    },
  } };
  return { sqlite, env };
}

function registerContextTool(sqlite, toolName, { brandSlug = true, sortPriority = 10 } = {}) {
  const inputSchema = brandSlug
    ? { type: "object", properties: { brandSlug: { type: "string" } } }
    : { type: "object", properties: {} };
  sqlite.prepare(`INSERT INTO agentsam_tools (
    id,account_id,plugin_key,tool_key,tool_name,input_schema,handler_config,is_active,
    sort_priority,connector_visible,risk_level,requires_approval,requires_confirmation,
    connector_access_class,dispatch_target,handler_key,description,output_schema,intent_tags,tool_category
  ) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`).run(
    `tool_${toolName.replaceAll(".", "_")}`, accountId, "agentsam-brand", toolName,
    `remote_plg_brand_${toolName.replaceAll(".", "_")}`, JSON.stringify(inputSchema),
    JSON.stringify({ remote_tool: toolName, server_url: endpoint }), 1, sortPriority, 1, "low", 0, 0,
    "read", "mcp", toolName, "Brand workspace context", null, '["agentsam-brand"]', "integrations"
  );
}

function unavailableTool() {
  const error = new Error("plugin_oauth_remote_tool_unavailable");
  error.code = "plugin_oauth_remote_tool_unavailable";
  return error;
}

test("workspace requires plugin installation ownership", async () => {
  const { env } = fixture();
  await assert.rejects(readPluginWorkspace(env, "au_other", "plg_brand"), /plugin_installation_not_found/);
  await assert.rejects(readPluginWorkspace(env, accountId, "plg_fake"), /plugin_installation_not_found/);
});

test("workspace cannot execute unregistered context tools for a non-brand plugin", async () => {
  const { env, sqlite } = fixture();
  await assert.rejects(readPluginWorkspace(env, accountId, "plg_brand"), /plugin_workspace_context_tool_unavailable/);
  sqlite.prepare("UPDATE agentsam_plugin_installations SET enabled=0").run();
  await assert.rejects(readPluginWorkspace(env, accountId, "plg_brand"), /plugin_workspace_not_connected/);
});

test("brand workspace lazily registers the new builder and preserves the canonical registry", async () => {
  const { env, sqlite } = fixture({ pluginKey: "agentsam-brand" });
  const ensureCalls = [];
  let receivedArgs;
  const result = await readPluginWorkspace(env, accountId, "plg_brand", async () => {
    throw new Error("network should be stubbed");
  }, {
    brandSlug: "primetech",
    ensureRemoteTool: async (_env, _accountId, _pluginId, toolName) => {
      ensureCalls.push(toolName);
      if (toolName !== "brand.workspace.build") throw unavailableTool();
      registerContextTool(sqlite, toolName);
      return { registered: true };
    },
    runRemoteTool: async (_env, _accountId, tool, args) => {
      assert.equal(tool.tool_key, "brand.workspace.build");
      receivedArgs = args;
      return { data: { brands: [{ slug: "primetech", contract: { name: "PrimeTech BrandContract" } }] } };
    },
  });

  assert.deepEqual(ensureCalls, ["brand.workspace.build"]);
  assert.deepEqual(receivedArgs, { brandSlug: "primetech" });
  assert.equal(result.contextTool, "brand.workspace.build");
  assert.equal(result.result.data.registrySource, "brands");
  assert.equal(result.result.data.brands[0].slug, "primetech");
  assert.equal(result.result.data.brands[0].contract.name, "PrimeTech BrandContract");
});

test("brand workspace prefers the purpose-built builder over a lower-sorted legacy context tool", async () => {
  const { env, sqlite } = fixture({ pluginKey: "agentsam-brand" });
  registerContextTool(sqlite, "brand.get_context", { brandSlug: false, sortPriority: 1 });
  registerContextTool(sqlite, "brand.workspace.build", { sortPriority: 99 });
  const result = await readPluginWorkspace(env, accountId, "plg_brand", async () => {
    throw new Error("network should be stubbed");
  }, {
    ensureRemoteTool: async () => { throw new Error("existing tools should not be re-registered"); },
    runRemoteTool: async (_env, _accountId, tool) => ({ data: { contextTool: tool.tool_key } }),
  });

  assert.equal(result.contextTool, "brand.workspace.build");
  assert.equal(result.result.data.brands[0].slug, "primetech");
});

test("brand workspace falls back to the legacy context tool when the builder is not published", async () => {
  const { env, sqlite } = fixture({ pluginKey: "agentsam-brand" });
  const ensureCalls = [];
  const result = await readPluginWorkspace(env, accountId, "plg_brand", async () => {
    throw new Error("network should be stubbed");
  }, {
    ensureRemoteTool: async (_env, _accountId, _pluginId, toolName) => {
      ensureCalls.push(toolName);
      if (toolName === "brand.workspace.build") throw unavailableTool();
      registerContextTool(sqlite, toolName, { brandSlug: false });
    },
    runRemoteTool: async (_env, _accountId, tool) => ({ data: { contextTool: tool.tool_key } }),
  });

  assert.deepEqual(ensureCalls, ["brand.workspace.build", "brand.get_context"]);
  assert.equal(result.contextTool, "brand.get_context");
  assert.equal(result.result.data.registrySource, "brands");
});

test("brand workspace retains registry data when neither context tool is published", async () => {
  const { env } = fixture({ pluginKey: "agentsam-brand" });
  const ensureCalls = [];
  const result = await readPluginWorkspace(env, accountId, "plg_brand", async () => {
    throw new Error("network should be stubbed");
  }, {
    ensureRemoteTool: async (_env, _accountId, _pluginId, toolName) => {
      ensureCalls.push(toolName);
      throw unavailableTool();
    },
  });

  assert.deepEqual(ensureCalls, ["brand.workspace.build", "brand.get_context"]);
  assert.equal(result.contextTool, "");
  assert.equal(result.result.data.registrySource, "brands");
  assert.equal(result.result.data.brands[0].slug, "primetech");
  assert.match(result.result.data.warnings[0], /No BrandContract context tool is registered/);
});
