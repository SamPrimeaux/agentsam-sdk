/**
 * D1 through the account's Cloudflare plugin: the OAuth grant the user already
 * connected, reached with their `agentsam login`. No second sign-in, and no
 * provider token is handed to the CLI.
 */
import { studioRequest } from '../remote-control/studio-client.js';

const TOOLS = Object.freeze(['agentsam_cf_d1_list', 'agentsam_d1_query', 'agentsam_d1_write']);

export function createPluginD1Bridge({ request = studioRequest, home } = {}) {
  let cached = null;
  const call = (pathname, options = {}) => request(pathname, { home, signal: AbortSignal.timeout(60_000), ...options });
  async function sources() {
    if (cached) return cached;
    const payload = await call('/api/database/sources');
    cached = (payload?.sources || []).filter((row) => row.provider === 'cloudflare-d1');
    return cached;
  }

  return Object.freeze({
    available: true,
    source: 'cloudflare_plugin',
    readiness: 'available',
    allowedTools: [...TOOLS],
    async invoke(name, input = {}) {
      if (!TOOLS.includes(name)) throw new Error('knowledge_d1_tool_not_supported');
      if (name === 'agentsam_cf_d1_list') {
        return { ok: true, databases: (await sources()).map((row) => ({ uuid: row.database_id, name: row.database_name })) };
      }
      const source = (await sources()).find((row) => row.database_id === input.database_id);
      if (!source) throw new Error('d1_database_not_in_cloudflare_connection: reconnect Cloudflare in Settings > Integrations');
      const write = name === 'agentsam_d1_write';
      const sql = String(input.sql || '').trim();
      if (/[;]|--|\/\*/.test(sql) || (!write && !/^(?:SELECT|EXPLAIN)\b/i.test(sql))) throw new Error('knowledge_d1_statement_not_allowed');
      if (write && /^CREATE\b/i.test(sql) && input.schema_approved !== true) throw new Error('d1_knowledge_schema_approval_required');
      // This is an internal knowledge-store adapter, not a generic approved SQL
      // proxy. Do not approve arbitrary or destructive statements on behalf of
      // an agent. DDL is limited to the store's additive IF NOT EXISTS schema.
      if (write && !/^\s*(?:CREATE TABLE IF NOT EXISTS knowledge_(?:blobs|cache|generations|active|observations)\b|CREATE INDEX IF NOT EXISTS knowledge_(?:history|obs_ns)\b|INSERT(?: OR (?:REPLACE|IGNORE))? INTO knowledge_(?:blobs|cache|generations|active|observations)\b|UPDATE knowledge_active\b)/i.test(input.sql || '')) {
        throw new Error('knowledge_d1_write_outside_store');
      }
      if (write && source.writable === false) throw new Error('knowledge_d1_write_permission_required');
      const payload = await call('/api/database/query', {
        method: 'POST',
        body: {
          source_id: source.id,
          sql: input.sql,
          ...(input.params ? { params: input.params } : {}),
          ...(write ? { studio_approved: true } : {}),
        },
      });
      if (payload?.ok !== true) throw new Error(String(payload?.error || 'cloudflare_d1_query_failed'));
      return [{ success: true, results: payload.objects || [], meta: payload.meta || {} }];
    },
  });
}
