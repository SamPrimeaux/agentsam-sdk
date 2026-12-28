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
      if (name === 'agentsam_cf_d1_list') {
        return { ok: true, databases: (await sources()).map((row) => ({ uuid: row.database_id, name: row.database_name })) };
      }
      const source = (await sources()).find((row) => row.database_id === input.database_id);
      if (!source) throw new Error('d1_database_not_in_cloudflare_connection: reconnect Cloudflare in Settings > Integrations');
      const write = name === 'agentsam_d1_write';
      const payload = await call('/api/database/query', {
        method: 'POST',
        body: {
          source_id: source.id,
          sql: input.sql,
          ...(input.params ? { params: input.params } : {}),
          ...(write ? { studio_approved: true } : {}),
          // Only the knowledge store's own tables are confirmed for replacement or removal.
          ...(write && /\bknowledge_[a-z_]+\b/i.test(input.sql) ? { destructive_confirmed: true } : {}),
        },
      });
      if (payload?.ok !== true) throw new Error(String(payload?.error || 'cloudflare_d1_query_failed'));
      return [{ success: true, results: payload.objects || [], meta: payload.meta || {} }];
    },
  });
}
