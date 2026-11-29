import fs from 'node:fs';
import path from 'node:path';
import { createHash, randomUUID } from 'node:crypto';
import { execFileSync } from 'node:child_process';

export const CONFIG_PATH = '.agentsam/knowledge.json';
export function canonical(value) {
  if (Array.isArray(value)) return value.map(canonical);
  if (value && typeof value === 'object') return Object.fromEntries(Object.keys(value).sort().map(k => [k, canonical(value[k])]));
  return value;
}
export const fingerprint = value => createHash('sha256').update(JSON.stringify(canonical(value))).digest('hex');
export function repositoryRoot(cwd = process.cwd()) {
  const root = fs.realpathSync(cwd);
  try { return execFileSync('git', ['rev-parse', '--show-toplevel'], { cwd: root, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim(); }
  catch { return root; }
}
export function gitEvidence(root) {
  const read = args => { try { return execFileSync('git', args, { cwd: root, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim(); } catch { return null; } };
  return { commit: read(['rev-parse', 'HEAD']), branch: read(['branch', '--show-current']), dirty: Boolean(read(['status', '--porcelain'])) };
}
function relativeSelection(value) {
  if (typeof value !== 'string' || !value || path.isAbsolute(value) || value.includes('\\') || /[*?\[\]\0]/.test(value)) throw new Error('Scope entries must be literal relative files/directories, not globs.');
  const clean = value.replace(/^\.\//, '').replace(/\/$/, '') || '.';
  if (clean.split('/').includes('..')) throw new Error('Scope paths cannot escape the repository.');
  return clean;
}
export function validateConfig(input) {
  const c = structuredClone(input);
  const allowed = (object, keys, label) => {
    if (!object || typeof object !== 'object' || Array.isArray(object)) throw new Error(`${label} must be an object.`);
    for (const key of Object.keys(object)) if (!keys.includes(key)) throw new Error(`Unknown ${label} field: ${key}`);
  };
  allowed(c, ['version', 'repository_id', 'project_key', 'workspace_id', 'scope', 'chunking', 'embedding', 'storage', 'lane'], 'configuration');
  allowed(c.scope, ['name', 'include', 'exclude'], 'scope');
  allowed(c.chunking, ['max_chars'], 'chunking');
  allowed(c.embedding, ['provider', 'model', 'revision', 'dimensions', 'parameters'], 'embedding');
  allowed(c.storage, ['driver', 'connection_env', 'database', 'database_id', 'transport', 'binding', 'config', 'environment'], 'storage');
  if (c.lane != null) allowed(c.lane, ['id', 'backend', 'resource', 'binding', 'index', 'metric'], 'lane');
  if (![1, 2].includes(c.version)) throw new Error('Unsupported knowledge configuration version.');
  if (typeof c.repository_id !== 'string' || !c.repository_id.trim()) throw new Error('repository_id is required.');
  if (c.project_key != null && (typeof c.project_key !== 'string' || !c.project_key.trim())) throw new Error('project_key must be a non-empty string when present.');
  if (c.workspace_id != null && (typeof c.workspace_id !== 'string' || !c.workspace_id.trim())) throw new Error('workspace_id must be a non-empty string when present.');
  if (typeof c.scope?.name !== 'string' || !c.scope.name.trim() || !Array.isArray(c.scope.include) || !c.scope.include.length) throw new Error('A named scope with at least one include path is required.');
  c.scope.include = [...new Set(c.scope.include.map(relativeSelection))].sort();
  c.scope.exclude = [...new Set((c.scope.exclude || []).map(relativeSelection))].sort();
  if (!Number.isInteger(c.chunking?.max_chars) || c.chunking.max_chars < 256 || c.chunking.max_chars > 12000) throw new Error('chunking.max_chars must be 256..12000.');
  const e = c.embedding;
  const disabledEmbedding = e?.provider === 'none' && e?.model === 'none' && e?.dimensions === 0;
  if (!e || ['provider', 'model', 'revision'].some(k => typeof e[k] !== 'string' || !e[k].trim()) || !Number.isInteger(e.dimensions) || (!disabledEmbedding && (e.dimensions < 1 || e.dimensions > 3072))) throw new Error('Embedding provider, model, revision and dimensions (1..3072, or explicit none/0) are required.');
  if (!e.parameters || typeof e.parameters !== 'object' || Array.isArray(e.parameters)) throw new Error('Embedding parameters must be an object.');
  if (!['sqlite', 'd1', 'postgres'].includes(c.storage?.driver)) throw new Error('storage.driver must be sqlite, d1 or postgres.');
  if (c.storage.driver === 'd1' && (typeof c.storage.database !== 'string' || !/^[A-Za-z0-9_-]{1,64}$/.test(c.storage.database))) throw new Error('D1 storage requires the database name from this project\'s wrangler config.');
  if (c.storage.driver === 'd1' && c.storage.database_id != null && !/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i.test(c.storage.database_id)) throw new Error('D1 database_id must be a Cloudflare D1 UUID.');
  if (c.storage.driver === 'd1' && c.storage.transport != null && !['mcp', 'wrangler'].includes(c.storage.transport)) throw new Error('D1 transport must be mcp or wrangler.');
  if (c.storage.driver === 'd1' && c.storage.transport === 'mcp' && !c.storage.database_id) throw new Error('MCP-backed D1 storage requires the authorized database_id.');
  if (c.storage.driver === 'postgres' && !/^[A-Z_][A-Z0-9_]*$/.test(c.storage.connection_env || '')) throw new Error('Postgres requires a connection_env name, never a connection string in config.');
  if (c.lane) {
    if (typeof c.lane.id !== 'string' || !c.lane.id.trim() || !['local_exact', 'postgres_pgvector', 'supabase_pgvector', 'cloudflare_vectorize'].includes(c.lane.backend)) throw new Error('Knowledge lane requires an explicit supported backend.');
    if (c.lane.backend === 'cloudflare_vectorize' && (!c.lane.binding || !c.lane.index)) throw new Error('Cloudflare Vectorize lanes require explicit binding and index.');
  }
  return c;
}
export function defaultConfig({ include = ['.'], exclude = [], scope = 'default', target = 'local', dimensions = 768, repositoryId = '' } = {}) {
  if (!['local', 'production'].includes(target)) throw new Error('target must be local or production.');
  return validateConfig({ version: 2, repository_id: String(repositoryId || '').trim() || randomUUID(), project_key: String(repositoryId || '').trim() || undefined,
    scope: { name: scope, include, exclude }, chunking: { max_chars: 4000 },
    embedding: { provider: 'gemini', model: 'gemini-embedding-2', revision: '1', dimensions, parameters: { task: 'code retrieval' } },
    storage: { driver: 'sqlite' },
    lane: { id: `${scope}-default`, backend: 'local_exact', resource: null, binding: null, index: null, metric: 'cosine' } });
}
export function readConfig(root) { return validateConfig(JSON.parse(fs.readFileSync(path.join(root, CONFIG_PATH), 'utf8'))); }
export function initRepository(root, options = {}) {
  const config = defaultConfig(options);
  const target = path.join(root, CONFIG_PATH);
  fs.mkdirSync(path.dirname(target), { recursive: true });
  fs.writeFileSync(target, JSON.stringify(config, null, 2) + '\n', { flag: 'wx', mode: 0o600 });
  return config;
}
// New portable configs are repository-scoped. Legacy configs that still carry
// workspace_id retain their original namespace so existing local generations stay readable.
export const scopeKey = config => config.workspace_id
  ? fingerprint([config.workspace_id, config.repository_id, config.scope.name])
  : fingerprint([config.repository_id, config.scope.name]);
export const cacheNamespace = config => config.workspace_id
  ? fingerprint([config.workspace_id, config.repository_id])
  : fingerprint([config.repository_id]);
