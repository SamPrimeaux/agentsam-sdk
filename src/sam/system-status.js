import path from 'node:path';
import fs from 'node:fs';
import { collectWhoami } from '../lib/whoami-capabilities.js';
import { collectModelsStatus } from '../commands/models.js';
import { collectCloudflareDeploymentStatus } from '../cloudflare/index.js';
import { getJson } from '../lib/core-client.js';
import { collectLocalStatus } from '../lib/local-status.js';
import {
  tryReadProjectConfig, PROJECT_CONFIG_PATH, getProjectName, getRepositoryId,
  getProjectPreset, getDefaultProfile, getDefaultRuntime, getDefaultModel,
  getDeployTarget, getProjectRulesPath, getLocalDatabasePath, getLocalSchemaPath,
} from '../lib/project-config.js';

function objectValue(value) {
  if (value && typeof value === 'object' && !Array.isArray(value)) return value;
  if (typeof value !== 'string' || !value.trim()) return {};
  try {
    const parsed = JSON.parse(value);
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : {};
  } catch {
    return {};
  }
}

function terminalConnection(row = {}) {
  const lastSeen = row.last_seen_at ?? null;
  const id = row.id || row.connection_id || null;
  const compute = row.compute_provider || row.provider || null;
  return {
    id,
    connection_id: id,
    instance_id: row.instance_id || null,
    name: row.name || row.connection_name || null,
    kind: row.kind || row.target_type || null,
    provider: compute,
    compute_provider: compute,
    provider_product: row.provider_product || null,
    lifecycle: row.lifecycle || null,
    runtime_adapter: row.runtime_adapter || null,
    transport: row.transport || null,
    transport_provider: row.transport_provider || null,
    auth_mode: row.auth_mode || null,
    capabilities: objectValue(row.capabilities || row.capabilities_json),
    endpoint_url: row.endpoint_url || null,
    route_hostname: row.route_hostname || null,
    public_url: row.public_url || row.endpoint_url || null,
    active: row.is_active === true || Number(row.is_active) === 1 || row.active === true,
    default: row.is_default === true || Number(row.is_default) === 1 || row.default === true,
    health: row.last_health_status || row.health_status || row.health || 'unknown',
    last_seen_at: lastSeen,
    last_seen_at_iso: row.last_seen_at_iso || (Number.isFinite(Number(lastSeen)) && Number(lastSeen) > 0
      ? new Date((Number(lastSeen) > 1e12 ? Number(lastSeen) : Number(lastSeen) * 1000)).toISOString()
      : null),
  };
}

function terminalInstance(row = {}) {
  const lastSeen = row.last_seen_at ?? null;
  const id = row.id || row.instance_id || null;
  const compute = row.compute_provider || row.provider || null;
  return {
    id,
    instance_id: id,
    name: row.name || null,
    kind: row.kind || null,
    provider: compute,
    compute_provider: compute,
    substrate: row.substrate || null,
    provider_product: row.provider_product || null,
    lifecycle: row.lifecycle || null,
    runtime_adapter: row.runtime_adapter || null,
    capabilities: objectValue(row.capabilities || row.capabilities_json),
    status: row.status || null,
    platform: row.platform || row.os || null,
    os: row.os || row.platform || null,
    arch: row.arch || row.architecture || null,
    architecture: row.architecture || row.arch || null,
    active_connection_count: Number(row.active_connection_count || 0),
    default_connection_id: row.default_connection_id || null,
    last_seen_at: lastSeen,
    last_seen_at_iso: row.last_seen_at_iso || (Number.isFinite(Number(lastSeen)) && Number(lastSeen) > 0
      ? new Date((Number(lastSeen) > 1e12 ? Number(lastSeen) : Number(lastSeen) * 1000)).toISOString()
      : null),
  };
}

export async function collectTerminalAuthorityStatus(options = {}) {
  if (options.offline === true) return { connected: false, offline: true, instances: [], connections: [], error: null };
  const loader = options.getJsonImpl || getJson;
  const requestOptions = {
    env: options.env || process.env,
    home: options.home,
    explicit: options.token || '',
    fetchImpl: options.fetchImpl,
  };
  try {
    const [instances, connections] = await Promise.all([
      loader('/api/terminal/instances', requestOptions),
      loader('/api/terminal/connections', requestOptions),
    ]);
    return {
      connected: true,
      offline: false,
      instances: (instances?.instances || []).map(terminalInstance),
      connections: (connections?.connections || []).map(terminalConnection),
      error: null,
    };
  } catch (error) {
    return { connected: false, offline: false, instances: [], connections: [], error: error?.message || String(error) };
  }
}

export async function collectRuntimeStatus(options = {}) {
  const cwd = options.cwd || process.cwd();
  const localCollector = options.collectLocal || collectLocalStatus;
  const identityCollector = options.collectIdentity || collectWhoami;
  const modelCollector = options.collectModels || collectModelsStatus;
  const cloudflareCollector = options.collectCloudflare || collectCloudflareDeploymentStatus;
  const terminalCollector = options.collectTerminal || collectTerminalAuthorityStatus;
  const offline = options.offline === true;

  const local = await localCollector(cwd, { offline });
  const projectConfig = options.projectConfig || tryReadProjectConfig(local.root);
  const [identity, models, cloudflare] = await Promise.all([
    offline
      ? identityCollector({
          ...options, env: options.env || process.env, discoverRemote: false,
          authorityLoader: async () => ({ kind: null, error: 'offline' }),
          contextLoader: async () => { throw new Error('offline'); },
        })
      : identityCollector({ ...options, discoverRemote: options.discoverModels !== false }),
    modelCollector({ ...options, ...(offline ? { includeAccount: false } : {}), discoverRemote: !offline && options.discoverModels !== false }),
    cloudflareCollector({ ...options, root: local.root, projectConfig, offline }),
  ]);
  const terminal = identity.authenticated
    ? identity.terminal?.available === true
      ? {
          connected: true,
          offline: false,
          instances: identity.terminal.instances.map(terminalInstance),
          connections: identity.terminal.connections.map(terminalConnection),
          error: null,
        }
      : await terminalCollector({ ...options, offline })
    : { connected: false, offline, instances: [], connections: [], error: identity.active_auth?.error || 'account_auth_required' };

  const providerModelCount = Object.values(models.providerModels || {}).reduce((total, rows) => total + (Array.isArray(rows) ? rows.length : 0), 0);
  const activeConnections = terminal.connections.filter((row) => row.active);
  const healthyConnections = activeConnections.filter(row => ['online', 'healthy'].includes(String(row.health || '').toLowerCase()));
  const modelStatus = {
    schemaVersion: models.schemaVersion,
    generatedAt: models.generatedAt,
    authority: models.authority,
    providers: models.providers || [],
    discovery: models.discovery || {},
    local: {
      online: models.local?.online === true,
      endpoint: models.local?.endpoint || null,
      chatModel: models.local?.chatModel || null,
      embedModel: models.local?.embedModel || null,
      models: (models.local?.models || []).map((row) => ({ name: row?.name || null })),
      error: models.local?.error || null,
    },
  };
  const checks = {
    account: identity.authenticated === true,
    models: providerModelCount > 0 || models.local?.online === true,
    terminal: local.pty?.online === true || healthyConnections.length > 0,
    cloudflare: cloudflare.configured !== true || (
      cloudflare.connected === true
      && cloudflare.bindings?.match === true
      && cloudflare.health?.ok === true
    ),
  };

  return {
    schema_version: 'agentsam-runtime-status-v1',
    generated_at: new Date().toISOString(),
    offline,
    ready: Object.values(checks).every(Boolean),
    local_ready: local.db?.ready === true || local.db?.exists === false,
    checks,
    local,
    state_storage: {
      runtime: 'sqlite',
      project_root: local.root,
      path: local.db?.path || path.join(local.root, '.agentsam/data/agentsam.sqlite'),
      migrated: local.db?.ready === true,
      actor_runtime: 'none',
      connected_bindings: (cloudflare.bindings?.live || []).map((row) => ({ name: row.name, type: row.type })),
    },
    identity,
    models: modelStatus,
    model_summary: {
      verified_provider_models: providerModelCount,
      local_models: models.local?.models?.length || 0,
      configured_providers: (models.providers || []).filter((row) => row.configured).map((row) => row.id),
    },
    terminal: {
      ...terminal,
      local_pty: local.pty,
      active_connection_count: activeConnections.length,
      healthy_connection_count: healthyConnections.length,
    },
    cloudflare,
  };
}


/** Project the existing status response without raw binding values. */
export function initializationSystemView(system) {
  if (!system?.cloudflare?.bindings) return system;
  const safe = row => {
    const { value, text, json, ...metadata } = row;
    return metadata;
  };
  const bindings = system.cloudflare.bindings;
  const projected = Array.isArray(bindings) ? bindings.map(safe) : Object.fromEntries(
    Object.entries(bindings).map(([key, value]) => [key, Array.isArray(value) ? value.map(safe) : value])
  );
  return { ...system, cloudflare: { ...system.cloudflare, bindings: projected } };
}

/**
 * Repository adoption evidence. Configuration references and storage roles are
 * distinct from executable verification. Never serialize raw config, vars,
 * credential values, connection strings or repository file contents.
 */
export async function describeRepositoryInitialization({
  root, projectConfig, knowledgeConfig, system, collectSnapshot,
} = {}) {
  const project = projectConfig || tryReadProjectConfig(root) || {};
  const knowledge = knowledgeConfig || {};
  const sources = new Map();
  const addSource = (file, kind) => {
    if (typeof file !== 'string' || !file || path.isAbsolute(file)) return;
    const absolute = path.resolve(root, file);
    const relative = path.relative(root, absolute);
    if (relative === '..' || relative.startsWith('..' + path.sep) || path.isAbsolute(relative)) return;
    const normalized = relative.split(path.sep).join('/');
    if (!sources.has(normalized)) sources.set(normalized, { path: normalized, kind });
  };
  for (const [file, kind] of [
    [PROJECT_CONFIG_PATH, 'project'], ['.agentsam/knowledge.json', 'knowledge'],
    [getProjectRulesPath(project), 'rules'], [getLocalSchemaPath(project), 'database_schema'],
    [system?.cloudflare?.config, 'deployment'],
  ]) {
    if (typeof file === 'string' && fs.existsSync(path.resolve(root, file))) addSource(file, kind);
  }
  let repository;
  try {
    const snapshot = await (collectSnapshot || (await import('../capabilities/repository-snapshot.js')).repositorySnapshot)({ cwd: root });
    for (const row of snapshot.intelligence?.manifests || []) addSource(row.path, row.kind || 'manifest');
    for (const file of snapshot.tree?.paths || []) {
      const basename = path.basename(file);
      if (/^(wrangler\.(toml|jsonc?|yaml)|Dockerfile(?:\..+)?|(?:docker-)?compose\.ya?ml|(?:ts|js)config(?:\..+)?\.json|(?:vite|next|nuxt|nitro|astro|tailwind|eslint)\.config\.[a-z]+|CMakeLists\.txt|binding\.gyp|agentsam\.app\.json|Cargo\.toml|go\.mod|pyproject\.toml)$/.test(basename) || /\.tf$/.test(basename)) addSource(file, 'configuration');
    }
    const observed = snapshot.repository || {};
    repository = {
      identity: { repository_id: observed.repository_id || getRepositoryId(project),
        branch: observed.branch ?? null, revision: observed.revision_sha ?? null, dirty: observed.dirty ?? null },
      inspection: 'observed', snapshot_id: snapshot.snapshot_id, content_hash: snapshot.content_hash,
      files: snapshot.tree?.stats?.files ?? null,
      directories: snapshot.tree?.stats?.directories ?? null,
      bytes: snapshot.tree?.stats?.bytes ?? null,
      ast_entries: snapshot.tree?.semantic_stats?.ast_indexed ?? null,
      languages: snapshot.tree?.semantic_stats?.by_language || {},
      manifest_count: snapshot.intelligence?.manifests?.length ?? null,
      packages: (snapshot.packages || []).map(row => ({
        path: row.path, name: row.name ?? null, version: row.version ?? null,
        exports: row.exports || [], dependencies: row.dependencies || [],
        dev_dependencies: row.dev_dependencies || [], invalid: row.invalid === true,
        verification: 'not_tested',
      })),
    };
  } catch {
    repository = { identity: { repository_id: getRepositoryId(project), ...system?.local?.git },
      inspection: 'unavailable', next: 'agentsam inspect .' };
  }
  const bindings = system?.cloudflare?.bindings || {};
  const rows = new Map();
  const keyOf = row => row.name + ':' + row.type;
  const safeBinding = row => ({
    name: row.name, type: row.type,
    ...(row.database_name ? { database: row.database_name } : {}),
    ...(row.bucket_name ? { bucket: row.bucket_name } : {}),
    ...(row.index_name ? { index: row.index_name } : {}),
  });
  for (const row of bindings.declared || []) {
    if (!row?.name || !row?.type) continue;
    rows.set(keyOf(row), { ...safeBinding(row), declared: true, live: null });
  }
  for (const row of bindings.live || []) {
    if (!row?.name || !row?.type) continue;
    const key = keyOf(row);
    rows.set(key, { declared: false, ...rows.get(key), ...safeBinding(row), live: true });
  }
  const resources = [...rows.values()].map(row => ({
    ...row,
    live: row.live === true ? true : system?.cloudflare?.connected === true ? false : null,
    operation_verification: 'not_tested',
  })).sort((a, b) => a.name.localeCompare(b.name));
  const storageTypes = new Set(['d1','r2','r2_bucket','kv','kv_namespace','hyperdrive','vectorize','durable_object_namespace','durable_objects','assets','pipeline','pipelines','postgres','sqlite']);
  const knowledgeStorage = knowledge.storage || {};
  return {
    schema_version: 'agentsam.repository-init.v2',
    repository,
    config: {
      project: { path: PROJECT_CONFIG_PATH, name: getProjectName(project, path.basename(root)),
        repository_id: getRepositoryId(project), schema_version: project.schema_version ?? null,
        preset: getProjectPreset(project), defaults: { profile: getDefaultProfile(project),
          runtime: getDefaultRuntime(project), model: getDefaultModel(project), deploy_target: getDeployTarget(project) },
        rules: getProjectRulesPath(project), plugins: Object.keys(project.plugins || project.integrations || {}) },
      knowledge: { path: '.agentsam/knowledge.json', version: knowledge.version ?? null,
        scope: knowledge.scope || null,
        embedding: knowledge.embedding ? { provider: knowledge.embedding.provider, model: knowledge.embedding.model,
          dimensions: knowledge.embedding.dimensions } : null },
      deployment: { configured: system?.cloudflare?.configured ?? null,
        worker: system?.cloudflare?.worker_name ?? null, source: system?.cloudflare?.config ?? null },
      sources: [...sources.values()].sort((a,b) => a.path.localeCompare(b.path)),
    },
    storage: {
      local_state: { driver: 'sqlite', path: system?.state_storage?.path || getLocalDatabasePath(project),
        exists: system?.local?.db?.exists ?? null, migrated: system?.state_storage?.migrated ?? null },
      knowledge: { driver: knowledgeStorage.driver ?? null,
        ...(knowledgeStorage.driver === 'sqlite' ? { path: '.agentsam/knowledge/index.sqlite' } : {}),
        ...(knowledgeStorage.database ? { database: knowledgeStorage.database } : {}),
        ...(knowledgeStorage.binding ? { binding: knowledgeStorage.binding } : {}),
        ...(knowledgeStorage.connection_env ? { connection_env: knowledgeStorage.connection_env } : {}),
        ...(knowledgeStorage.transport ? { transport: knowledgeStorage.transport } : {}),
        lane: knowledge.lane?.backend ?? null, operation_verification: 'not_tested' },
      resources: resources.filter(row => storageTypes.has(row.type)),
    },
    bindings: { declared_count: bindings.declared?.length ?? null, live_count: bindings.live?.length ?? null,
      contract_match: bindings.match ?? null, resources },
    observation: { system: system?.observation_error ? 'unavailable' : 'observed',
      repository: repository.inspection, ready: system?.ready === true,
      scope: 'repository_and_system_observation', operation_verification: 'not_tested' },
  };
}
