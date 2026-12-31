import { normalizePluginManifest } from './contracts.js';
import { createAiPluginProbePatch } from '../models/inventory-core.js';

function clean(value) { return value == null ? '' : String(value).trim(); }
function json(value, fallback) { try { return JSON.parse(String(value ?? '')); } catch { return fallback; } }
function id(prefix) { return `${prefix}_${crypto.randomUUID().replaceAll('-', '').slice(0, 16)}`; }

async function runMutation(db, sql, args = []) {
  const prepared = db.prepare(sql);
  const bound = args.length ? prepared.bind(...args) : prepared;
  if (typeof bound.run === 'function') return bound.run();
  if (typeof bound.all === 'function') return bound.all();
  if (typeof prepared.run === 'function') return prepared.run(...args);
  throw new TypeError('database_statement_runner_unavailable');
}


// Registry (agentsam_plugins) is account-free; per-account state lives in
// agentsam_plugin_installations. Every reader goes through this one projection
// so callers keep seeing {account_id, installation_key, is_enabled, setup_status, health_*}.
const PLUGIN_VIEW_SQL = `
  SELECT p.id, p.plugin_key, p.family_key, p.built_in, p.version, p.provider_key, p.plugin_kind, p.category,
    p.display_name, p.short_name, p.description, p.mention_aliases_json, p.endpoint_url, p.transport,
    p.auth_type, p.oauth_connect_url, p.capabilities_json, p.tool_lanes_json, p.config_json, p.metadata_json,
    p.icon_url, p.icon_dark_url, p.icon_alt, p.icon_fit, p.sort_priority, p.health_strategy,
    i.id AS installation_id, i.account_id, i.instance_key AS installation_key, 'production' AS environment,
    i.enabled AS is_enabled, i.setup_status, i.secret_ref, i.resource_scope_json, i.config_json AS install_config_json,
    i.composer_visible, i.settings_visible, i.health_status, i.last_health_at, i.last_healthy_at,
    i.consecutive_failures, i.avg_latency_ms, i.last_error_code, i.last_error_message, i.created_at, i.updated_at
  FROM agentsam_plugin_installations i JOIN agentsam_plugins p ON p.id = i.plugin_id`;

function hydratePlugin(row) {
  return {
    ...row,
    mention_aliases: json(row.mention_aliases_json, []), capabilities: json(row.capabilities_json, []),
    tool_lanes: json(row.tool_lanes_json, []), resource_scope: json(row.resource_scope_json, {}),
    config: json(row.config_json, {}), install_config: json(row.install_config_json, {}), metadata: json(row.metadata_json, {}),
  };
}

export async function installPlugin(db, options = {}) {
  if (!db?.prepare) throw new TypeError('D1-compatible database binding required');
  const accountId = clean(options.accountId);
  const environment = clean(options.environment || 'production');
  if (!accountId) throw new Error('plugin_account_id_required');
  const manifest = normalizePluginManifest(options.manifest);
  const registered = await db.prepare('SELECT id FROM agentsam_plugins WHERE plugin_key = ? LIMIT 1').bind(manifest.plugin_key).first();
  const pluginId = registered?.id || id('plg');
  const registry = [
    manifest.family_key, manifest.version, manifest.provider_key, manifest.plugin_kind, manifest.category, manifest.display_name,
    manifest.short_name, manifest.description, JSON.stringify(manifest.mention_aliases), manifest.endpoint_url, manifest.transport,
    manifest.auth_type, manifest.oauth_connect_url,
    JSON.stringify(manifest.capabilities.map((row) => row.capability_key)), JSON.stringify(manifest.tool_lanes),
    JSON.stringify(manifest.config), JSON.stringify(manifest.metadata),
    manifest.icon_url, manifest.icon_dark_url, manifest.icon_alt, manifest.icon_fit,
    manifest.composer_visible ? 1 : 0, manifest.settings_visible ? 1 : 0, manifest.sort_priority, manifest.health_strategy,
  ];
  if (registered?.id && options.preserveRegistry === true) {
    // shared registry row is left untouched; only the account install below is written
  } else if (registered?.id) {
    await runMutation(db, `
      UPDATE agentsam_plugins SET
        family_key=?, version=?, provider_key=?, plugin_kind=?, category=?, display_name=?, short_name=?, description=?,
        mention_aliases_json=?, endpoint_url=?, transport=?, auth_type=?, oauth_connect_url=?, capabilities_json=?,
        tool_lanes_json=?, config_json=?, metadata_json=?, icon_url=?, icon_dark_url=?, icon_alt=?, icon_fit=?,
        composer_visible=?, settings_visible=?, sort_priority=?, health_strategy=?, updated_at=unixepoch()
      WHERE id=?
    `, [...registry, pluginId]);
  } else {
    await runMutation(db, `
      INSERT INTO agentsam_plugins (
        family_key, version, provider_key, plugin_kind, category, display_name, short_name, description,
        mention_aliases_json, endpoint_url, transport, auth_type, oauth_connect_url, capabilities_json,
        tool_lanes_json, config_json, metadata_json, icon_url, icon_dark_url, icon_alt, icon_fit,
        composer_visible, settings_visible, sort_priority, health_strategy, plugin_key, id
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `, [...registry, manifest.plugin_key, pluginId]);
  }
  await runMutation(db, `
    INSERT INTO agentsam_plugin_installations (
      account_id, plugin_id, instance_key, enabled, setup_status, secret_ref, resource_scope_json,
      composer_visible, settings_visible
    ) VALUES (?, ?, ?, ?, 'unconfigured', ?, ?, ?, ?)
    ON CONFLICT(account_id, plugin_id, instance_key) DO UPDATE SET
      secret_ref=CASE WHEN ? THEN secret_ref ELSE excluded.secret_ref END, resource_scope_json=CASE WHEN ? THEN resource_scope_json ELSE excluded.resource_scope_json END,
      enabled=CASE WHEN ? THEN enabled ELSE 1 END, updated_at=unixepoch()
  `, [accountId, pluginId, manifest.installation_key, options.startDisabled === true ? 0 : 1, manifest.secret_ref, JSON.stringify(manifest.resource_scope),
      manifest.composer_visible ? 1 : 0, manifest.settings_visible ? 1 : 0, options.startDisabled ? 1 : 0, options.startDisabled ? 1 : 0, options.preserveEnabled === true ? 1 : 0]);

  for (const capability of manifest.capabilities) {
    await runMutation(db, `
      INSERT INTO agentsam_capabilities (capability_key, domain, verb, description, is_mutating, is_active, created_at, updated_at)
      VALUES (?, ?, ?, ?, ?, 1, unixepoch(), unixepoch())
      ON CONFLICT(capability_key) DO UPDATE SET
        domain=excluded.domain, verb=excluded.verb, description=excluded.description,
        is_mutating=excluded.is_mutating, is_active=1, updated_at=unixepoch()
    `, [capability.capability_key, capability.domain, capability.verb, capability.description, capability.is_mutating ? 1 : 0]);
  }

  for (const tool of manifest.tools) {
    const existing = await db.prepare(`
      SELECT id, tool_name FROM agentsam_tools
      WHERE plugin_key = ? AND account_id = ? AND tool_key = ?
      LIMIT 1
    `).bind(manifest.plugin_key, accountId, tool.tool_key).first();
    const toolId = existing?.id || id('ast');
    // tool_key is the stable model-facing identity. tool_name remains the
    // legacy globally unique function alias until its readers are migrated.
    const installedToolName = existing?.tool_name || `${tool.tool_name}__${toolId}`;
    if (existing?.id) {
      const assignments = [
        'display_name=?', 'tool_category=?', 'description=?', 'input_schema=?', 'output_schema=?',
        'handler_config=?', 'intent_tags=?', 'risk_level=?', 'requires_approval=?',
        'requires_confirmation=?', 'is_active=?', 'tool_key=?', 'capability_key=?',
        'handler_key=?', 'domain=?', 'oauth_visible=1', 'connector_visible=?',
        'connector_priority=?', 'connector_access_class=?', 'account_id=?', 'plugin_key=?', 'plugin_id=?',
      ];
      const values = [
        tool.display_name, tool.tool_category, tool.description, JSON.stringify(tool.input_schema),
        tool.output_schema ? JSON.stringify(tool.output_schema) : null, JSON.stringify(tool.handler_config),
        JSON.stringify(tool.intent_tags), tool.risk_level, tool.requires_approval ? 1 : 0,
        tool.requires_confirmation ? 1 : 0, tool.is_active ? 1 : 0, tool.tool_key,
        tool.capability_key, tool.handler_key, manifest.provider_key,
        tool.connector_visible ? 1 : 0, manifest.sort_priority, tool.connector_access_class,
        accountId, manifest.plugin_key, pluginId,
      ];
      if (tool.dispatch_target) {
        assignments.push('dispatch_target=?');
        values.push(tool.dispatch_target);
      }
      assignments.push('updated_at=unixepoch()');
      values.push(toolId);
      await runMutation(db, `UPDATE agentsam_tools SET ${assignments.join(', ')} WHERE id=?`, values);
    } else {
      const columns = [
        'id', 'tool_name', 'display_name', 'tool_category', 'description', 'input_schema', 'output_schema',
        'handler_config', 'intent_tags', 'risk_level', 'requires_approval', 'requires_confirmation', 'is_active',
        'tool_key', 'capability_key', 'handler_key', 'domain', 'oauth_visible', 'connector_visible',
        'connector_priority', 'connector_access_class', 'account_id', 'plugin_key', 'plugin_id',
      ];
      const values = [
        toolId, installedToolName, tool.display_name, tool.tool_category, tool.description,
        JSON.stringify(tool.input_schema), tool.output_schema ? JSON.stringify(tool.output_schema) : null,
        JSON.stringify(tool.handler_config), JSON.stringify(tool.intent_tags), tool.risk_level,
        tool.requires_approval ? 1 : 0, tool.requires_confirmation ? 1 : 0, tool.is_active ? 1 : 0,
        tool.tool_key, tool.capability_key, tool.handler_key, manifest.provider_key, 1,
        tool.connector_visible ? 1 : 0, manifest.sort_priority, tool.connector_access_class,
        accountId, manifest.plugin_key, pluginId,
      ];
      if (tool.dispatch_target) {
        const at = columns.indexOf('connector_visible');
        columns.splice(at, 0, 'dispatch_target');
        values.splice(at, 0, tool.dispatch_target);
      }
      await runMutation(db, `
        INSERT INTO agentsam_tools (${columns.join(', ')}, created_at, updated_at)
        VALUES (${columns.map(() => '?').join(', ')}, unixepoch(), unixepoch())
      `, values);
    }
    for (const [index, capabilityKey] of tool.capability_keys.entries()) {
      await runMutation(db, `
        INSERT INTO agentsam_tool_capabilities
          (tool_id, capability_key, requirement_type, is_primary, operations_json, created_at)
        VALUES (?, ?, ?, ?, ?, unixepoch())
        ON CONFLICT(tool_id, capability_key) DO UPDATE SET
          requirement_type=excluded.requirement_type,
          is_primary=excluded.is_primary,
          operations_json=excluded.operations_json
      `, [toolId, capabilityKey, tool.requirement_type, index === 0 ? 1 : 0, JSON.stringify(tool.operations)]);
    }
  }
  return { plugin_id: pluginId, account_id: accountId, plugin_key: manifest.plugin_key, tools: manifest.tools.length };
}

export async function listPlugins(db, options = {}) {
  const accountId = clean(options.accountId);
  const includeDisabled = options.includeDisabled === true;
  const result = await db.prepare(`${PLUGIN_VIEW_SQL}
    WHERE i.account_id = ? AND (? = 1 OR i.enabled = 1)
    ORDER BY p.sort_priority, p.display_name
  `).bind(accountId, includeDisabled ? 1 : 0).all();
  return (result?.results || []).map(hydratePlugin);
}

export async function listPluginTools(db, options = {}) {
  const accountId = clean(options.accountId);
  const includeDisabledPlugins = options.includeDisabledPlugins === true;
  // Start from the account's distinct installed plugins rather than scanning
  // the full tool catalog and checking the installation for each candidate.
  // DISTINCT preserves the old EXISTS semantics for multiple installations.
  // Global definitions remain visible only via an eligible installation.
  const result = await db.prepare(`
    SELECT t.*, p.transport AS plugin_transport, p.plugin_kind AS plugin_kind
    FROM (
      SELECT DISTINCT plugin_id
      FROM agentsam_plugin_installations
      WHERE account_id = ? AND (? = 1 OR enabled = 1)
    ) installed
    JOIN agentsam_plugins p ON p.id = installed.plugin_id
    CROSS JOIN (SELECT ? AS account_id UNION ALL SELECT NULL) visibility
    JOIN agentsam_tools t ON t.plugin_key = p.plugin_key AND t.account_id IS visibility.account_id
    WHERE t.is_active = 1
    ORDER BY t.connector_priority, t.sort_priority, t.tool_name
  `).bind(accountId, includeDisabledPlugins ? 1 : 0, accountId).all();
  return (result?.results || []).map((row) => ({
    ...row, input_schema: json(row.input_schema, {}), output_schema: json(row.output_schema, null),
    handler_config: json(row.handler_config, {}), intent_tags: json(row.intent_tags, []),
  }));
}


export async function updatePluginPreferences(db, options = {}) {
  if (!db?.prepare) throw new TypeError('D1-compatible database binding required');
  const accountId = clean(options.accountId);
  const pluginId = clean(options.pluginId);
  if (!accountId) throw new Error('plugin_account_id_required');
  if (!pluginId) throw new Error('plugin_id_required');

  const fields = [];
  const values = [];
  const profileAssignments = [];
  const profileValues = [];
  if (typeof options.enabled === 'boolean') {
    fields.push('enabled=?');
    values.push(options.enabled ? 1 : 0);
    if (options.userInitiated === true) {
      profileAssignments.push("'$.user_disabled'", '?');
      profileValues.push(options.enabled ? 0 : 1);
    }
  }
  if (typeof options.composerVisible === 'boolean') {
    fields.push('composer_visible=?');
    values.push(options.composerVisible ? 1 : 0);
  }
  if (typeof options.settingsVisible === 'boolean') {
    fields.push('settings_visible=?');
    values.push(options.settingsVisible ? 1 : 0);
  }
  if (typeof options.displayName === 'string') {
    profileAssignments.push("'$.profile.display_name'", '?');
    profileValues.push(options.displayName.trim().slice(0, 80));
  }
  if (typeof options.description === 'string') {
    profileAssignments.push("'$.profile.description'", '?');
    profileValues.push(options.description.trim().slice(0, 500));
  }
  if (profileAssignments.length) {
    fields.push(`config_json=json_set(CASE WHEN json_valid(config_json) THEN config_json ELSE '{}' END, ${profileAssignments.join(', ')})`);
    values.push(...profileValues);
  }
  if (!fields.length) throw new Error('plugin_preferences_empty');

  await runMutation(db, `
    UPDATE agentsam_plugin_installations
    SET ${fields.join(', ')}, updated_at=unixepoch()
    WHERE plugin_id=? AND account_id=?
  `, [...values, pluginId, accountId]);

  const row = await db.prepare(`${PLUGIN_VIEW_SQL}
    WHERE p.id=? AND i.account_id=?
    ORDER BY i.created_at LIMIT 1
  `).bind(pluginId, accountId).first();
  if (!row) throw new Error('plugin_not_found');
  return hydratePlugin(row);
}

export async function recordPluginHealthCheck(db, value = {}) {
  // Page loads probe constantly. They update the installation's current state, but only write a history
  // row when that state changed, so the log records transitions instead of one row per visit.
  const quietSource = (value.checkSource || 'manual') === 'page_load';
  let unchanged = false;
  if (quietSource) {
    const current = await db.prepare(
      'SELECT health_status FROM agentsam_plugin_installations WHERE plugin_id=? AND account_id=? ORDER BY updated_at DESC LIMIT 1'
    ).bind(value.pluginId, value.accountId).first().catch(() => null);
    unchanged = current?.health_status === value.status;
  }
  const startedAt = Number(value.startedAt || Math.floor(Date.now() / 1000));
  const completedAt = Number(value.completedAt || Math.floor(Date.now() / 1000));
  const checkId = id('plgh');
  if (!unchanged) await runMutation(db, `
    INSERT INTO agentsam_plugin_health_checks (
      id, plugin_id, plugin_key, account_id, environment, check_kind, check_source, status,
      started_at, completed_at, latency_ms, http_status, provider_request_id, error_code, error_message, details_json, created_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, unixepoch())
  `, [
    checkId, value.pluginId, value.pluginKey, value.accountId, value.environment || 'production', value.checkKind || 'adapter',
    value.checkSource || 'manual', value.status, startedAt, completedAt, value.latencyMs ?? null, value.httpStatus ?? null,
    value.providerRequestId || null, value.errorCode || null, value.errorMessage || null, JSON.stringify(value.details || {}),
  ]);
  const healthy = value.status === 'healthy';
  await runMutation(db, `
    UPDATE agentsam_plugin_installations SET health_status=?, last_health_at=?,
      last_healthy_at=CASE WHEN ? THEN ? ELSE last_healthy_at END,
      consecutive_failures=CASE WHEN ? THEN 0 ELSE consecutive_failures + 1 END,
      avg_latency_ms=CASE
        WHEN ? IS NULL THEN avg_latency_ms
        WHEN avg_latency_ms IS NULL THEN ?
        ELSE ((avg_latency_ms * 4) + ?) / 5
      END,
      last_error_code=?, last_error_message=?, updated_at=unixepoch()
    WHERE plugin_id=? AND account_id=?
  `, [
    value.status, completedAt, healthy ? 1 : 0, completedAt, healthy ? 1 : 0,
    value.latencyMs ?? null, value.latencyMs ?? null, value.latencyMs ?? null,
    value.errorCode || null, value.errorMessage || null,
    value.pluginId, value.accountId,
  ]);
  return { id: checkId, status: value.status };
}

/**
 * Persist credential-verified AI model availability in the existing plugin
 * installation metadata. A failed probe records health evidence but preserves
 * the last successful model snapshot.
 */
export async function recordAiPluginModelDiscovery(db, value = {}) {
  if (!db?.prepare) throw new TypeError('D1-compatible database binding required');
  const pluginId = clean(value.pluginId);
  const accountId = clean(value.accountId);
  if (!pluginId) throw new Error('plugin_id_required');
  if (!accountId) throw new Error('plugin_account_id_required');
  const plugin = await db.prepare(`
    SELECT p.id, p.plugin_key, p.provider_key, 'production' AS environment, p.plugin_kind, i.config_json AS metadata_json
    FROM agentsam_plugin_installations i JOIN agentsam_plugins p ON p.id = i.plugin_id
    WHERE p.id = ? AND i.account_id = ? LIMIT 1
  `).bind(pluginId, accountId).first();
  if (!plugin) throw new Error(`plugin_not_found:${pluginId}`);
  if (clean(plugin.plugin_kind) !== 'ai') throw new Error(`plugin_not_ai:${pluginId}`);

  const probe = createAiPluginProbePatch(json(plugin.metadata_json, {}), value.discovery || {}, {
    provider: value.provider || plugin.provider_key,
    fetchedAtUnix: value.completedAt,
  });
  await runMutation(db, `
    UPDATE agentsam_plugin_installations SET config_json = ?, updated_at = unixepoch()
    WHERE plugin_id = ? AND account_id = ?
  `, [JSON.stringify(probe.metadata), pluginId, accountId]);

  const snapshot = probe.metadata.model_snapshot || null;
  const health = await recordPluginHealthCheck(db, {
    pluginId,
    pluginKey: plugin.plugin_key,
    accountId,
    environment: plugin.environment,
    checkKind: 'model_inventory',
    checkSource: value.checkSource || 'manual',
    status: probe.health_status,
    startedAt: value.startedAt,
    completedAt: probe.last_health_at,
    latencyMs: value.latencyMs,
    httpStatus: value.httpStatus,
    providerRequestId: value.providerRequestId,
    errorCode: probe.last_error_code,
    errorMessage: probe.last_error_message,
    details: snapshot ? {
      schema: snapshot.schema,
      provider: snapshot.provider,
      model_count: snapshot.model_count,
      models_hash: snapshot.models_hash,
      fetched_at_unix: snapshot.fetched_at_unix,
      ...(value.discovery?.ok === true ? {} : { snapshot_preserved: true }),
    } : { provider: clean(value.provider || plugin.provider_key), snapshot_preserved: true },
  });
  return Object.freeze({ ...health, plugin_id: pluginId, health_status: probe.health_status, model_snapshot: snapshot });
}

export async function recordToolCall(db, value = {}) {
  const callId = value.id || id('atcl');
  const common = [
    callId, value.accountId, value.agentRunId || null, value.conversationId || null, value.callIndex ?? null,
    value.toolKey, value.status, Math.max(0, Number(value.durationMs || 0)), value.errorCode || '', value.failureOrigin || null,
    Math.max(0, Number(value.costUsd || 0)), Math.max(0, Number(value.inputTokens || 0)), Math.max(0, Number(value.outputTokens || 0)),
    value.costBasis || 'unknown', value.sourceClient || 'agentsam-sdk', value.cacheHit ? 1 : 0,
    value.externalExecution === false ? 0 : 1, value.resultSource || 'live', value.cacheEligible ? 1 : 0,
  ];
  const baseSql = `INSERT INTO agentsam_tool_call_log (
    id, account_id, agent_run_id, conversation_id, call_index, tool_key, status, duration_ms,
    error_code, failure_origin, cost_usd, input_tokens, output_tokens, cost_basis, source_client,
    cache_hit, external_execution, result_source, created_at_unix, cache_eligible
  ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, unixepoch(), ?)`;
  const hasWorkflowContext = Boolean(value.workflowRunId || value.executionStepId || value.workflowNodeKey || value.workflowRevision != null);
  if (!hasWorkflowContext) {
    await runMutation(db, baseSql, common);
    return callId;
  }

  const workflowSql = `INSERT INTO agentsam_tool_call_log (
    id, account_id, agent_run_id, conversation_id, call_index, tool_key, status, duration_ms,
    error_code, failure_origin, cost_usd, input_tokens, output_tokens, cost_basis, source_client,
    cache_hit, external_execution, result_source, created_at_unix, cache_eligible,
    workflow_run_id, execution_step_id, workflow_node_key, workflow_revision
  ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, unixepoch(), ?, ?, ?, ?, ?)`;
  try {
    await runMutation(db, workflowSql, [
      ...common, value.workflowRunId || null, value.executionStepId || null,
      value.workflowNodeKey || null, value.workflowRevision ?? null,
    ]);
  } catch (error) {
    // Older Postgres/plugin registries may not yet have the D1 workflow-correlation
    // columns. Preserve ordinary telemetry there; D1 enforces the full correlation.
    if (!/no such column|has no column named|column .* does not exist/i.test(String(error?.message || error))) throw error;
    await runMutation(db, baseSql, common);
  }
  return callId;
}
