/**
 * Hosted resource authority. APP manifests declare routes; the registered
 * plugin and OAuth resource decide whether a hosted issuer is available.
 * Registry strings are contracts, never interpolated SQL identifiers.
 */
export async function resolveRcHostAuthority(db, { origin, resource, pluginKey }) {
  if (!db?.prepare || !origin || !resource || !pluginKey) return null;
  const row = await db.prepare(
    `SELECT r.id, r.audience, r.metadata_json, p.config_json
       FROM identity_oauth_resources r
       JOIN agentsam_plugins p ON p.plugin_key = ?
      WHERE r.audience = ? AND r.is_active = 1 AND p.plugin_kind = 'mcp'`,
  ).bind(pluginKey, resource).first();
  if (!row) return null;
  let config, metadata;
  try {
    config = JSON.parse(row.config_json);
    metadata = JSON.parse(row.metadata_json);
  } catch { return null; }
  if (!config || !metadata || Array.isArray(metadata) || typeof metadata !== 'object'
      || config.oauth_issuer !== origin || config.oauth_resource !== row.audience
      || config.protocol !== 'streamable-http'
      || config.scope_source !== 'agentsam_tool_capabilities'
      || config.tool_source !== 'v_agentsam_tools_runtime'
      || config.default_scope_policy !== 'active_non_mutating_capabilities'
      || config.execution?.requires_install !== true) return null;
  return { id: row.id, audience: row.audience, metadata };
}
