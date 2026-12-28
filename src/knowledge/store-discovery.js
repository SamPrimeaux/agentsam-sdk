import fs from 'node:fs';
import path from 'node:path';
import { CONFIG_PATH, readConfig, validateConfig, defaultConfig } from './config.js';
import { parseWranglerTomlBindings } from './wrangler-binding-discovery.js';
import { findCliProjectRoot } from '../lib/cli-preferences.js';
import { runtimeDatabasePath } from '../local/runtime-store.js';
import { getRepositoryId, portableRepositoryIdFromGit, tryReadProjectConfig } from '../lib/project-config.js';
import { createMcpD1Bridge } from '../capabilities/mcp-d1-bridge.js';
import { listLocalD1Databases } from './local-cloudflare.js';

// Configuration evidence only. No connection probes, credential reads, or schema writes.
export async function discoverProjectStores(cwd, env = process.env) {
  const root = findCliProjectRoot(cwd);
  const config = fs.existsSync(path.join(root, CONFIG_PATH)) ? readConfig(root) : null;
  const candidates = [
    { id: 'runtime:sqlite', driver: 'sqlite', role: 'runtime', path: runtimeDatabasePath(root), selected: true },
    { id: 'knowledge:sqlite', driver: 'sqlite', role: 'knowledge', path: path.join(root, '.agentsam/knowledge/index.sqlite'), selected: !config || config.storage.driver === 'sqlite', selectable: true },
  ];
  // Postgres is opt-in: only a connection_env the project explicitly configured is considered.
  const envNames = new Set([config?.storage?.connection_env].filter(Boolean));
  for (const name of envNames) {
    if (!Object.hasOwn(env, name) && name !== config?.storage?.connection_env) continue;
    candidates.push({ id: `knowledge:postgres:${name}`, driver: 'postgres', role: 'knowledge', connection_env: name, configured: Boolean(env[name]), selected: config?.storage?.driver === 'postgres' && config.storage.connection_env === name, selectable: true });
  }
  const warnings = [];
  let visited = 0;
  const skip = new Set(['node_modules', '.git', '.agentsam', '.output', 'dist', 'build', 'vendor', '.wrangler']);
  const configs = [];
  function scan(dir, depth) {
    if (depth > 5 || visited >= 4000) return;
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      if (++visited >= 4000) break;
      if (entry.isSymbolicLink() || skip.has(entry.name)) continue;
      const file = path.join(dir, entry.name);
      if (entry.isDirectory()) scan(file, depth + 1);
      else if (['wrangler.json', 'wrangler.jsonc'].includes(entry.name)) configs.push(file);
      else if (entry.name === 'wrangler.toml') configs.push(file);
    }
  }
  scan(root, 0);
  if (visited >= 4000) warnings.push('Discovery reached its 4000-entry bound; inspect additional config paths explicitly.');
  if (configs.length) {
    const { parseConfigFileTextToJson } = await import('typescript');
    for (const file of configs) {
      const source = path.relative(root, file);
      if (fs.statSync(file).size > 1024 * 1024) { warnings.push(`${source}: configuration too large`); continue; }
      const contents=fs.readFileSync(file, 'utf8');
      if (file.endsWith('.toml')) {
        candidates.push(...parseWranglerTomlBindings(contents, source));
        continue;
      }
      const parsed = parseConfigFileTextToJson(file, contents);
      if (parsed.error) { warnings.push(`${source}: invalid JSONC`); continue; }
      const add = (cfg, environment = null) => {
        for (const [key, driver, label] of [['d1_databases', 'd1', 'database_name'], ['hyperdrive', 'postgres-hyperdrive', 'id'], ['r2_buckets', 'r2', 'bucket_name'], ['vectorize','vectorize','index_name'], ['kv_namespaces','kv','id']]) {
          for (const binding of Array.isArray(cfg?.[key]) ? cfg[key] : []) {
            candidates.push({ id: `${source}:${environment || 'default'}:${binding.binding}`, driver, role: 'application', binding: binding.binding, name: binding[label], source, environment, selectable: false, status: 'declared; connectivity not verified' });
          }
        }
      };
      add(parsed.config);
      for (const [environment, cfg] of Object.entries(parsed.config?.env || {})) add(cfg, environment);
    }
  }
  return { root, candidates, warnings, knowledge_config: CONFIG_PATH };
}

function normalizeConnectedD1Databases(response) {
  const rows = Array.isArray(response?.result)
    ? response.result
    : Array.isArray(response?.databases)
      ? response.databases
      : Array.isArray(response)
        ? response
        : [];
  return rows.map((row) => ({
    name: String(row?.name || row?.database_name || '').trim(),
    database_id: String(row?.uuid || row?.database_id || row?.id || '').trim(),
  })).filter((row) => row.name && /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i.test(row.database_id));
}

export async function discoverConnectedD1Databases(options = {}) {
  // An explicitly supplied bridge wins. Otherwise ask Cloudflare with the
  // user's own login, and use the AgentSam connection only without one.
  if (!options.bridge) {
    const own = await listLocalD1Databases(options);
    if (own) return { available: true, source: 'wrangler', databases: normalizeConnectedD1Databases(own) };
  }
  const bridge = options.bridge || createMcpD1Bridge({ home: options.home });
  if (!bridge?.available || typeof bridge.invoke !== 'function') {
    return { available: false, reason: bridge?.reason || 'mcp_d1_connection_unavailable', databases: [] };
  }
  try {
    const response = await bridge.invoke('agentsam_cf_d1_list', {});
    if (response?.ok === false || response?.success === false) {
      throw new Error(response.error || response.code || 'cloudflare_d1_list_failed');
    }
    return { available: true, source: bridge.source || 'mcp_oauth', databases: normalizeConnectedD1Databases(response) };
  } catch (error) {
    return { available: false, reason: String(error?.code || error?.message || 'cloudflare_d1_list_failed').slice(0, 180), databases: [] };
  }
}

export async function resolveD1Storage(cwd, selector, options = {}) {
  const inventory = await discoverProjectStores(cwd);
  const declared = inventory.candidates.filter((c) => c.driver === 'd1' && c.role === 'application' && c.name);
  const selected = String(selector || '').trim();

  // A database the project declares in its Wrangler config is reached with the
  // user's own Cloudflare access. The AgentSam MCP connection is only used for
  // databases the project does not declare.
  const own = selected ? declared.filter((c) => c.binding === selected || c.name === selected) : declared;
  if (new Set(own.map((c) => c.name)).size === 1) {
    const local = own[0];
    return {
      driver: 'd1',
      database: local.name,
      binding: local.binding,
      config: local.source,
      ...(local.environment ? { environment: local.environment } : {}),
      transport: 'wrangler',
    };
  }

  const connection = await discoverConnectedD1Databases({ root: cwd, ...options });
  const connected = connection.databases;

  let localMatches = selected
    ? declared.filter((c) => c.binding === selected || c.name === selected)
    : declared;
  const remoteMatches = selected
    ? connected.filter((c) => c.name === selected || c.database_id === selected)
    : [];

  let chosen = null;
  if (remoteMatches.length === 1) {
    chosen = remoteMatches[0];
  } else if (remoteMatches.length > 1) {
    throw new Error('d1_database_ambiguous: ' + selected);
  } else if (!selected && connected.length === 1) {
    chosen = connected[0];
  } else if (localMatches.length) {
    const distinct = [...new Map(localMatches.map((row) => [row.name, row])).values()];
    if (distinct.length !== 1) {
      const names = [...new Set(localMatches.map((c) => c.binding + ' (' + c.name + ')'))].join(', ');
      throw new Error('d1_binding_ambiguous: choose one of ' + names + '; e.g. agentsam db select knowledge d1 <database-name>');
    }
    const local = distinct[0];
    chosen = connected.find((row) => row.name === local.name) || null;
    if (!chosen) {
      return {
        driver: 'd1',
        database: local.name,
        binding: local.binding,
        config: local.source,
        ...(local.environment ? { environment: local.environment } : {}),
        transport: 'wrangler',
      };
    }
    localMatches = [local];
  }

  if (!chosen) {
    const names = connected.map((row) => row.name).join(', ');
    const declaredNames = declared.map((row) => row.binding + ' (' + row.name + ')').join(', ');
    throw new Error('d1_binding_not_found: ' + (selected
      ? 'no connected or declared D1 database matches ' + selected
      : (declaredNames || names || 'no D1 database is declared or connected')));
  }

  const local = declared.find((row) => row.name === chosen.name) || null;
  if (connection.source === 'wrangler') {
    return { driver: 'd1', database: chosen.name, database_id: chosen.database_id, transport: 'wrangler' };
  }
  return {
    driver: 'd1',
    database: chosen.name,
    database_id: chosen.database_id,
    transport: 'mcp',
    ...(local?.binding ? { binding: local.binding } : {}),
    ...(local?.source ? { config: local.source } : {}),
    ...(local?.environment ? { environment: local.environment } : {}),
  };
}

export async function selectKnowledgeStore(cwd, driver, selector, options = {}) {
  const root = findCliProjectRoot(cwd);
  if (!['sqlite', 'd1', 'postgres'].includes(driver)) throw new Error('knowledge_store_adapter_unavailable: choose sqlite, d1 or postgres');
  const filename = path.join(root, CONFIG_PATH);
  let config;
  if (fs.existsSync(filename)) config = readConfig(root);
  else {
    const repositoryId = getRepositoryId(tryReadProjectConfig(root)) || portableRepositoryIdFromGit(root);
    if (!repositoryId) throw new Error('repository_identity_required: run agentsam init . --yes first');
    config = defaultConfig({ repositoryId });
  }
  if (driver === 'd1') {
    config.storage = await resolveD1Storage(cwd, selector, options);
  } else if (driver === 'postgres') {
    if (!selector) throw new Error('postgres_connection_env_required: Postgres is opt-in; name the environment variable that holds your connection string, e.g. agentsam db storage postgres MY_DATABASE_URL');
    config.storage = { driver, connection_env: selector };
  } else config.storage = { driver };
  config = validateConfig(config);
  fs.mkdirSync(path.dirname(filename), { recursive: true, mode: 0o700 });
  const temp = `${filename}.${process.pid}.tmp`;
  fs.writeFileSync(temp, JSON.stringify(config, null, 2) + '\n', { mode: 0o600 });
  fs.renameSync(temp, filename);
  return { storage: config.storage, config: CONFIG_PATH, next: driver === 'postgres' ? 'agentsam index setup-store' : 'agentsam index run', note: 'Selection saved. Existing data remains in its original store; no migration or connection probe ran.' };
}
