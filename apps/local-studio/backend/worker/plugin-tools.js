/** Registered tools owned by an account's plugin installation. */
const RISK_WRITE = new Set(['write', 'destructive', 'high', 'medium']);

export async function listPluginTools(db, accountId, pluginId) {
  if (!/^plg_[a-z0-9]+$/i.test(String(pluginId))) { const e = new Error('plugin_id_invalid'); e.code = 'plugin_id_invalid'; throw e; }
  const plugin = await db.prepare(`SELECT p.id, p.plugin_key FROM agentsam_plugins p
    JOIN agentsam_plugin_installations i ON i.plugin_id=p.id AND i.account_id=? WHERE p.id=? LIMIT 1`)
    .bind(accountId, pluginId).first();
  if (!plugin) { const e = new Error('plugin_installation_not_found'); e.code = 'plugin_installation_not_found'; throw e; }
  const { results } = await db.prepare(`SELECT tool_name, display_name, description, risk_level,
      connector_access_class, capability_key, requires_approval
    FROM agentsam_tools WHERE plugin_key=? AND is_active=1 AND (account_id=? OR is_global=1)
    ORDER BY COALESCE(sort_priority,50), tool_name LIMIT 500`).bind(plugin.plugin_key, accountId).all();
  const tools = (results || []).map((row) => {
    const risk = String(row.risk_level || 'read').toLowerCase();
    const accessClass = String(row.connector_access_class || '').toLowerCase();
    const access = accessClass === 'write' || accessClass === 'read'
      ? accessClass
      : RISK_WRITE.has(risk) ? 'write' : 'read';
    return {
      name: String(row.tool_name),
      displayName: row.display_name ? String(row.display_name) : null,
      description: row.description ? String(row.description).slice(0, 400) : null,
      access,
      capabilityKey: row.capability_key ? String(row.capability_key) : null,
      requiresApproval: row.requires_approval === 1 || row.requires_approval === true,
    };
  });
  return { pluginId, tools, read: tools.filter((t) => t.access === 'read').length, write: tools.filter((t) => t.access === 'write').length };
}
