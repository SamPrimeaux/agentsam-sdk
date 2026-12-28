/**
 * Cloudflare D1 knowledge store.
 *
 * Connected stores use the account's Cloudflare plugin grant and the D1
 * database UUID discovered through it. Wrangler is
 * retained only for legacy project configs that explicitly use that transport.
 */
import fs from 'node:fs';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { createPluginD1Bridge } from '../../capabilities/plugin-d1-bridge.js';

const exec = promisify(execFile);
const PART_CHARS = 4_800;
const SCHEMA_STATEMENTS = [
  'CREATE TABLE IF NOT EXISTS knowledge_blobs (owner TEXT NOT NULL, seq INTEGER NOT NULL, body TEXT NOT NULL, PRIMARY KEY (owner, seq))',
  'CREATE TABLE IF NOT EXISTS knowledge_cache (key TEXT PRIMARY KEY)',
  'CREATE TABLE IF NOT EXISTS knowledge_generations (id TEXT PRIMARY KEY, scope TEXT NOT NULL, created_at TEXT NOT NULL, summary TEXT NOT NULL)',
  'CREATE INDEX IF NOT EXISTS knowledge_history ON knowledge_generations(scope, created_at)',
  'CREATE TABLE IF NOT EXISTS knowledge_active (scope TEXT PRIMARY KEY, id TEXT NOT NULL REFERENCES knowledge_generations(id))',
  'CREATE TABLE IF NOT EXISTS knowledge_observations (id TEXT PRIMARY KEY, namespace TEXT NOT NULL, created_at TEXT NOT NULL)',
  'CREATE INDEX IF NOT EXISTS knowledge_obs_ns ON knowledge_observations(namespace, created_at)',
];

export const d1KnowledgeSchema = SCHEMA_STATEMENTS.join(';\n') + ';';
const lit = (value) => "'" + String(value).replace(/'/g, "''") + "'";
const asciiJson = (value) => JSON.stringify(value).replace(/[\u007f-\uffff]/g, (c) => '\\u' + c.charCodeAt(0).toString(16).padStart(4, '0'));
const blobStatements = (owner, value) => {
  const text = asciiJson(value);
  const out = [];
  for (let i = 0, seq = 0; i < text.length || seq === 0; i += PART_CHARS, seq++) {
    out.push('INSERT OR REPLACE INTO knowledge_blobs VALUES (' + lit(owner) + ', ' + seq + ', ' + lit(text.slice(i, i + PART_CHARS)) + ')');
  }
  return out;
};
const summarize = (g) => ({
  files: g.files?.length || 0, chunks: g.chunks?.length || 0,
  provider: g.config?.embedding?.provider || 'none', model: g.config?.embedding?.model || null,
  embedded: Boolean(g.profile_id), source_scope: g.config?.scope || null,
});

function normalizeMcpBlocks(response) {
  if (response?.ok === false || response?.success === false) {
    throw new Error(String(response.error || response.code || 'mcp_d1_call_failed'));
  }
  let payload = response?.result ?? response;
  if (payload?.ok === false || payload?.success === false) {
    throw new Error(String(payload.error || payload.code || 'mcp_d1_call_failed'));
  }
  if (payload && typeof payload === 'object' && !Array.isArray(payload) && payload.result != null) {
    payload = payload.result;
  }
  if (Array.isArray(payload)) return payload;
  if (payload && typeof payload === 'object') {
    const numericKeys = Object.keys(payload).filter((key) => /^\d+$/.test(key));
    if (numericKeys.length === 1) {
      const nested = payload[numericKeys[0]];
      return Array.isArray(nested) ? nested : [nested];
    }
    return [payload];
  }
  return [{ success: true, results: [], meta: { changes: 0 } }];
}

/**
 * @param {{ root: string, storage: { database: string, database_id?: string, transport?: 'mcp'|'wrangler', config?: string, environment?: string|null } }} target
 * @param {{ readOnly?: boolean, wrangler?: string, runner?: Function, bridge?: object }} [options]
 */
export async function openD1Store(target, { readOnly = false, wrangler, runner = exec, bridge, schemaApproved = false } = {}) {
  const { root, storage } = target;
  if (!storage?.database) throw new Error('d1_store_requires_database: select a connected D1 database first');

  const mcpBacked = storage.transport === 'mcp' || Boolean(storage.database_id);
  let runOne;

  if (mcpBacked) {
    if (!storage.database_id) throw new Error('d1_mcp_database_id_required: reselect the knowledge D1 store using the connected account');
    const mcp = bridge || createPluginD1Bridge();
    if (!mcp?.available || typeof mcp.invoke !== 'function') {
      throw new Error('d1_cloudflare_connection_required: connect Cloudflare in Settings > Integrations, then run agentsam login');
    }
    const allowed = new Set(Array.isArray(mcp.allowedTools) ? mcp.allowedTools : []);
    if (!allowed.has('agentsam_d1_query')) throw new Error('d1_mcp_query_scope_required: authorize D1 query access on the selected connection');
    if (!readOnly && !allowed.has('agentsam_d1_write')) {
      throw new Error('d1_mcp_write_scope_required: authorize the required write operation on the selected D1 connection');
    }
    runOne = async (sql) => {
      const statement = String(sql || '').trim().replace(/;\s*$/, '');
      const isRead = /^(SELECT|EXPLAIN)\b/i.test(statement);
      const tool = isRead ? 'agentsam_d1_query' : 'agentsam_d1_write';
      if (!allowed.has(tool)) throw new Error('d1_mcp_write_scope_required: authorize the required write operation on the selected D1 connection');
      try {
        // Generated knowledge SQL contains arbitrary code and prose in escaped
        // string literals. Bind those values instead of submitting them as SQL
        // tokens (the database editor's approval classifier must see only SQL).
        const params=[];
        const parameterized=statement.replace(/'(?:''|[^'])*'/g, value => {
          params.push(value.slice(1,-1).replace(/''/g,"'"));
          return '?';
        });
        return normalizeMcpBlocks(await mcp.invoke(tool, { database_id: storage.database_id, sql: parameterized, ...(params.length?{params}:{}), ...(schemaApproved && /^CREATE\b/i.test(statement)?{schema_approved:true}:{}) }));
      } catch (error) {
        throw new Error('d1_mcp_store_failed:' + String(error?.code || error?.message || 'mcp_call_failed').slice(0, 120));
      }
    };
  } else {
    const bin = wrangler || (fs.existsSync(path.join(root, 'node_modules/.bin/wrangler')) ? path.join(root, 'node_modules/.bin/wrangler') : 'wrangler');
    const base = ['d1', 'execute', storage.database, '--remote', '--json'];
    if (storage.config) base.push('--config', path.resolve(root, storage.config));
    if (storage.environment) base.push('--env', storage.environment);
    runOne = async (sql) => {
      try {
        const args = [...base, '--command', String(sql || '').trim().replace(/;\s*$/, '')];
        const { stdout } = await runner(bin, args, { cwd: root, timeout: 120_000, maxBuffer: 32 * 1024 * 1024, encoding: 'utf8' });
        const parsed = JSON.parse(stdout);
        const blocks = Array.isArray(parsed) ? parsed : [parsed];
        if (blocks.some((b) => b?.success === false)) throw new Error('d1_query_failed');
        return blocks;
      } catch (error) {
        throw new Error('d1_store_failed:' + String(error?.code || error?.message || 'command_failed').slice(0, 80));
      }
    };
  }

  async function runBatch(statements) {
    const results = [];
    for (const sql of statements) results.push(...await runOne(sql));
    return results;
  }
  const rows = async (sql) => (await runOne(sql)).flatMap((block) => block.results || []);
  const blob = async (owner) => {
    const parts = [];
    const pageSize = 8;
    for (let offset = 0; ; offset += pageSize) {
      const page = await rows('SELECT body FROM knowledge_blobs WHERE owner=' + lit(owner) + ' ORDER BY seq LIMIT ' + pageSize + ' OFFSET ' + offset);
      parts.push(...page);
      if (page.length < pageSize) break;
    }
    return parts.length ? JSON.parse(parts.map((part) => part.body).join('')) : null;
  };

  const exists = await rows("SELECT name FROM sqlite_schema WHERE type='table' AND name='knowledge_generations'");
  if (!exists.length) {
    if (readOnly) return null;
    if (!schemaApproved) throw new Error("d1_knowledge_schema_approval_required: review the selected database and run agentsam index setup-store --approve-schema");
    await runBatch(SCHEMA_STATEMENTS);
  }

  return {
    async active(scope) {
      const [row] = await rows('SELECT id FROM knowledge_active WHERE scope=' + lit(scope));
      return row ? blob('gen:' + row.id) : null;
    },
    async scopeStatus(scope) {
      const [active] = await rows('SELECT id FROM knowledge_active WHERE scope=' + lit(scope));
      const [total] = await rows('SELECT COUNT(*) AS n FROM knowledge_generations');
      return { active_id: active?.id || null, existing_generations: Number(total?.n || 0) };
    },
    async getGeneration(scope, id) {
      const [row] = await rows('SELECT id FROM knowledge_generations WHERE scope=' + lit(scope) + ' AND id=' + lit(id));
      return row ? blob('gen:' + id) : null;
    },
    async cacheGet(key) {
      const [row] = await rows('SELECT key FROM knowledge_cache WHERE key=' + lit(key));
      return row ? blob('cache:' + key) : null;
    },
    async cachePut(key, value) {
      await runBatch([
        ...blobStatements('cache:' + key, value),
        'INSERT OR IGNORE INTO knowledge_cache VALUES (' + lit(key) + ')',
      ]);
    },
    async publish(generation, expectedId) {
      const summary = asciiJson(summarize(generation));
      await runBatch([
        ...blobStatements('gen:' + generation.id, generation),
        'INSERT OR IGNORE INTO knowledge_generations VALUES (' + lit(generation.id) + ', ' + lit(generation.scope_key) + ', ' + lit(generation.created_at) + ', ' + lit(summary) + ')',
      ]);
      const swapSql = expectedId
        ? 'UPDATE knowledge_active SET id=' + lit(generation.id) + ' WHERE scope=' + lit(generation.scope_key) + ' AND id=' + lit(expectedId)
        : 'INSERT INTO knowledge_active (scope, id) SELECT ' + lit(generation.scope_key) + ', ' + lit(generation.id)
          + ' WHERE NOT EXISTS (SELECT 1 FROM knowledge_active WHERE scope=' + lit(generation.scope_key) + ')';
      const swap = await runOne(swapSql);
      const changes = swap.reduce((n, block) => n + Number(block.meta?.changes || 0), 0);
      if (!changes) throw new Error('Index changed concurrently; rerun to publish against the current generation.');
    },
    async history(scope) {
      const list = await rows('SELECT id FROM knowledge_generations WHERE scope=' + lit(scope) + ' ORDER BY created_at, id');
      const out = [];
      for (const row of list) out.push(await blob('gen:' + row.id));
      return out;
    },
    async historicalSummaries() {
      const list = await rows('SELECT g.id, g.scope, g.created_at, g.summary, (a.id IS NOT NULL) AS active FROM knowledge_generations g LEFT JOIN knowledge_active a ON a.scope=g.scope AND a.id=g.id ORDER BY g.created_at DESC');
      return list.map((row) => ({
        scope_key: row.scope, generation_id: row.id, created_at: row.created_at,
        ...JSON.parse(row.summary), active: Boolean(row.active),
      }));
    },
    async observe(namespace, observation) {
      await runBatch([
        ...blobStatements('obs:' + observation.id, observation),
        'INSERT INTO knowledge_observations VALUES (' + lit(observation.id) + ', ' + lit(namespace) + ', ' + lit(observation.created_at) + ')',
      ]);
    },
    async observations(namespace) {
      const list = await rows('SELECT id FROM knowledge_observations WHERE namespace=' + lit(namespace) + ' ORDER BY created_at, id');
      const out = [];
      for (const row of list) out.push(await blob('obs:' + row.id));
      return out;
    },
    async close() {},
  };
}
