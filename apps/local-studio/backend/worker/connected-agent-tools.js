/** Model-facing discovery over the existing authenticated plugin runtime.
 * No new grants, credentials, execution policy, or persisted registry.
 */
export async function searchConnectedAgentTools(runtime, query, authorize = async () => true, pluginKey = null) {
  const terms = String(query || '').trim().toLowerCase().split(/\s+/).filter(Boolean).slice(0, 8);
  const candidates = [];
  for (const tool of runtime.tools) {
    if (pluginKey !== null && tool.plugin_key !== pluginKey) continue;
    const text = [tool.tool_key, tool.plugin_key, tool.capability_key, tool.display_name, tool.description,
      ...(Array.isArray(tool.intent_tags) ? tool.intent_tags : [])].join(' ').toLowerCase();
    const score = terms.reduce((n, term) => n + Number(text.includes(term)), 0);
    if (terms.length && !score) continue;
    if (!(await authorize(tool))) continue;
    candidates.push({ tool, score });
  }
  candidates.sort((a, b) => b.score - a.score || a.tool.tool_key.localeCompare(b.tool.tool_key));
  return {
    total: candidates.length,
    tools: candidates.slice(0, 8).map(({ tool }) => ({
      tool_key: tool.tool_key, provider: tool.plugin_key,
      capability: tool.capability_key || null,
      description: tool.description || '',
      input_schema: tool.input_schema || { type: 'object', properties: {} },
      risk: tool.risk_level || null,
      access: tool.connector_access_class || null,
    })),
    state: 'registered_connected_not_execution_verified',
  };
}
