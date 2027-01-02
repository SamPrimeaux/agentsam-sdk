import assert from 'node:assert/strict';
import path from 'node:path';
import fs from 'node:fs';
import os from 'node:os';
import test from 'node:test';
import {
  collectCloudflareDeploymentStatus,
  readCloudflareDeploymentContract,
  parseWranglerToml,
  resolveProjectD1Database,
} from '../../src/cloudflare/runtime-status.js';
import { collectRuntimeStatus } from '../../src/commands/runtime-status.js';
import { readProjectConfig } from '../../src/lib/project-config.js';
import { runStatus } from '../../src/commands/status.js';
import { renderRuntimeStatus } from '../../src/ui/ansi.js';
import { runRepositoryInit } from '../../src/commands/knowledge.js';
import { runInteractive } from '../../src/commands/interactive.js';
import { writeCliPreferences } from '../../src/lib/cli-preferences.js';
import { AgentSamClient, createSamOS } from '../../src/sam/index.js';
import { collectRuntimeStatus as canonicalStatus } from '../../src/sam/system-status.js';

const root = path.resolve(new URL('../..', import.meta.url).pathname);

test('Wrangler TOML parser preserves Vectorize declarations', () => {
  const parsed = parseWranglerToml([
    'name = "demo"',
    '[ai]',
    'binding = "AGENTSAM_WAI"',
    '',
    '[[vectorize]]',
    'binding = "SEARCH_INDEX"',
    'index_name = "demo-search-1024"',
  ].join('\n'));
  assert.deepEqual(parsed.vectorize, [{ binding: 'SEARCH_INDEX', index_name: 'demo-search-1024' }]);
  assert.equal(parsed.ai.binding, 'AGENTSAM_WAI');
});

test('checked-in Cloudflare deployment contract resolves the real Worker and portable bindings', () => {
  const contract = readCloudflareDeploymentContract(root, readProjectConfig(root));
  assert.equal(contract.worker_name, 'agentsam-sdk');
  assert.equal(contract.config, 'apps/local-studio/backend/wrangler.jsonc');
  assert.deepEqual(contract.bindings.map((row) => row.name), [
    'AGENTSAM_MEMORY_VECTORIZE', 'AGENTSAM_NODE_API_URL', 'AGENTSAM_WAI', 'ARTIFACTS', 'ASRUST', 'ASSETS', 'CAD_PROJECT_ASSETS', 'CLOUDFLARE_ACCOUNT_ID', 'CMS_CONTENT',
    'COMMUNICATIONS', 'DB', 'EXECOS',
    'GITHUB_APP_ID', 'GITHUB_CLIENT_ID', 'GOOGLE_AGENT_DESKTOP_CLIENT_ID', 'GOOGLE_CLIENT_ID', 'GOOGLE_DESKTOP_CLIENT_ID',
    'HYPERDRIVE', 'IDENTITY_CHROME_EXTENSION_REDIRECT', 'OPENAI_CLIENT_ID', 'OPENAI_REDIRECT_URI', 'PLUGIN_CATALOG', 'PTY_SERVICE',
    'TERMINAL_OUTPUT_RETENTION_DAYS', 'TERMINAL_OUTPUT_STORAGE_PREFIX', 'WEBSITE_ASSETS',
  ]);
  assert.equal(contract.bindings.some((row) => row.name === 'CMS_FNF' || row.name === 'CMS_SITE_BRIDGES'), false,
    'generic SDK Worker must not ship tenant-specific CMS service bindings');
});

test('Cloudflare runtime status compares the active deployed version to the checked-in binding contract', async () => {
  const projectConfig = readProjectConfig(root);
  const contract = readCloudflareDeploymentContract(root, projectConfig);
  const liveBindings = contract.bindings.map((row) => ({ name: row.name, type: row.type }));
  liveBindings.push({ name: 'OPENAI_API_KEY', type: 'secret_text' });
  const calls = [];
  const result = await collectCloudflareDeploymentStatus({
    root,
    projectConfig,
    runWrangler: async (command, input) => {
      calls.push({ command, input });
      if (command === 'whoami') return { data: { loggedIn: true } };
      if (command === 'deployments.list') return { data: [{ id: 'dep_1', created_on: '2026-09-18T12:00:00Z', versions: [{ version_id: 'ver_1', percentage: 100 }] }] };
      if (command === 'versions.list') return { data: [{ id: 'ver_1', metadata: { created_on: '2026-09-18T12:00:00Z' } }] };
      if (command === 'versions.view') return { data: { id: 'ver_1', number: 37, metadata: { created_on: '2026-09-18T12:00:00Z', source: 'wrangler' }, resources: { bindings: liveBindings } } };
      throw new Error(`unexpected:${command}`);
    },
    fetchImpl: async () => ({ ok: true, status: 200, async json() { return { ok: true, app: 'agentsam-sdk' }; } }),
  });
  assert.equal(result.connected, true);
  assert.equal(result.bindings.match, true);
  assert.equal(result.version.number, 37);
  assert.equal(result.health.ok, true);
  assert.equal(calls.find((row) => row.command === 'versions.view').input.version_id, 'ver_1');
});

test('unified status is ready only when account, model, terminal, deployment and health are real', async () => {
  const local = {
    root, project: 'agentsam-sdk', configured: true, git: { branch: 'main', revision: 'abc123', dirty: false },
    pty: { online: false, url: 'http://127.0.0.1:3099/health' }, api: { online: false }, db: { ready: true, tables: [] },
  };
  const status = await collectRuntimeStatus({
    cwd: root,
    collectLocal: async () => local,
    collectIdentity: async () => ({ authenticated: true, active_auth: { kind: 'browser_oauth' }, identity: { account_id: 'acct_1' }, api_key: {} }),
    collectModels: async () => ({ providers: [{ id: 'openai', configured: true }], providerModels: { openai: [{ provider_model_id: 'gpt-test' }] }, local: { online: false, models: [] } }),
    collectTerminal: async () => ({ connected: true, instances: [{ id: 'inst_1' }], connections: [{ id: 'conn_1', active: true, default: true, health: 'online' }], error: null }),
    collectCloudflare: async () => ({ configured: true, connected: true, worker_name: 'agentsam-sdk', bindings: { match: true, live: [] }, health: { ok: true, status: 200 } }),
  });
  assert.equal(status.ready, true);
  assert.equal(status.local_ready, true);
  assert.equal(status.state_storage.actor_runtime, 'none');
  assert.deepEqual(status.checks, { account: true, models: true, terminal: true, cloudflare: true });
  assert.equal(status.model_summary.verified_provider_models, 1);
});

test('fresh local project can start before SQLite has been initialized', async () => {
  const status = await collectRuntimeStatus({
    cwd: root,
    collectLocal: async () => ({ root, project: 'agentsam-sdk', configured: false, git: null, pty: { online: false }, api: {}, db: { exists: false, ready: false } }),
    collectIdentity: async () => ({ authenticated: false, active_auth: {}, api_key: {} }),
    collectModels: async () => ({ providers: [], providerModels: {}, local: { online: false, models: [] } }),
    collectCloudflare: async () => ({ configured: false, bindings: { live: [] } }),
  });
  assert.equal(status.local_ready, true);
  assert.equal(status.state_storage.migrated, false);
  assert.equal(status.state_storage.runtime, 'sqlite');
});

test('unified status consumes the CLI-authorized terminal inventory returned by IAM context', async () => {
  let legacyTerminalCalls = 0;
  const status = await collectRuntimeStatus({
    cwd: root,
    collectLocal: async () => ({ root, project: 'agentsam-sdk', configured: true, git: null, pty: { online: false }, api: {}, db: {} }),
    collectIdentity: async () => ({
      authenticated: true,
      active_auth: { kind: 'browser_oauth' },
      api_key: {},
      terminal: {
        available: true,
        instances: [{ id: 'inst_1', kind: 'local_device' }],
        connections: [{ id: 'conn_1', instance_id: 'inst_1', is_active: true, is_default: true, health_status: 'online' }],
      },
    }),
    collectModels: async () => ({ providers: [], providerModels: { openai: [{ provider_model_id: 'gpt-test' }] }, local: { online: false, models: [] } }),
    collectTerminal: async () => { legacyTerminalCalls += 1; return { connected: false, instances: [], connections: [] }; },
    collectCloudflare: async () => ({ configured: false }),
  });
  assert.equal(legacyTerminalCalls, 0);
  assert.equal(status.terminal.active_connection_count, 1);
  assert.equal(status.checks.terminal, true);
});

test('status command supports machine-readable injected runtime status', async () => {
  const expected = { schema_version: 'agentsam-runtime-status-v1', ready: true };
  let output = '';
  const result = await runStatus(['--json'], { collectRuntime: async () => expected, write(value) { output += value; } });
  assert.equal(result, expected);
  const parsed = JSON.parse(output);
  assert.equal(parsed.schema_version, expected.schema_version);
  assert.equal(parsed.ready, expected.ready);
  assert.ok(parsed.next?.actions?.length > 0);
  assert.ok(parsed.next?.headline);
});

test('renderRuntimeStatus detail:full explicitly displays DB and other resource bindings', () => {
  const status = {
    local: { project: 'agentsam-sdk', root: '/path/to/project' },
    ready: true,
    local_ready: true,
    checks: { account: true, models: true, terminal: true, cloudflare: true },
    cloudflare: {
      configured: true,
      worker_name: 'agentsam-sdk',
      version: { number: 43 },
      bindings: {
        match: true,
        live: [
          { name: 'DB', type: 'd1', database_name: 'inneranimalmedia-business' },
          { name: 'WEBSITE_ASSETS', type: 'r2_bucket', bucket_name: 'agentsam-os-blueprint-content' },
          { name: 'AGENTSAM_WAI', type: 'ai' },
          { name: 'IAM_CLIENT_ID', type: 'plain_text' },
          { name: 'OPENAI_API_KEY', type: 'secret_text' },
        ],
        declared: [
          { name: 'DB', type: 'd1', database_name: 'inneranimalmedia-business' },
          { name: 'WEBSITE_ASSETS', type: 'r2_bucket', bucket_name: 'agentsam-os-blueprint-content' },
          { name: 'AGENTSAM_WAI', type: 'ai' },
        ],
        resources: [
          { name: 'DB', type: 'd1', database_name: 'inneranimalmedia-business' },
          { name: 'WEBSITE_ASSETS', type: 'r2_bucket', bucket_name: 'agentsam-os-blueprint-content' },
          { name: 'AGENTSAM_WAI', type: 'ai' },
        ],
        runtime_variables: [{ name: 'IAM_CLIENT_ID', type: 'plain_text' }],
        runtime_secrets: [{ name: 'OPENAI_API_KEY', type: 'secret_text' }],
        missing: [],
      },
      health: { ok: true, status: 200 },
    },
  };

  const stripAnsi = (text) => String(text || '').replace(/\x1B\[[0-9;]*[a-zA-Z]/g, '');
  const rendered = stripAnsi(renderRuntimeStatus(status, { detail: 'full' }));
  assert.match(rendered, /bindings\s+.*5 live/);
  assert.match(rendered, /• DB · d1 \(inneranimalmedia-business\)/);
  assert.match(rendered, /• WEBSITE_ASSETS · r2 \(agentsam-os-blueprint-content\)/);
  assert.match(rendered, /• AGENTSAM_WAI · ai/);
  assert.match(rendered, /1 vars · 1 secrets/);
});

test('parseWranglerToml parses worker name, d1 databases, r2, hyperdrive, and vars', () => {
  const sample = `
name = "my-sample-worker"
main = "src/index.js"

[vars]
ENVIRONMENT = "production"
PORT = 8080

[[d1_databases]]
binding = "DB"
database_name = "sample-production-db"
database_id = "d1-uuid-123"

[[r2_buckets]]
binding = "UPLOADS"
bucket_name = "sample-bucket"

[[hyperdrive]]
binding = "HYPERDRIVE"
id = "hd-uuid-456"

[ai]
binding = "AI"
`;

  const parsed = parseWranglerToml(sample);
  assert.equal(parsed.name, 'my-sample-worker');
  assert.equal(parsed.vars.ENVIRONMENT, 'production');
  assert.equal(parsed.vars.PORT, 8080);
  assert.equal(parsed.d1_databases.length, 1);
  assert.equal(parsed.d1_databases[0].binding, 'DB');
  assert.equal(parsed.d1_databases[0].database_name, 'sample-production-db');
  assert.equal(parsed.r2_buckets.length, 1);
  assert.equal(parsed.r2_buckets[0].binding, 'UPLOADS');
  assert.equal(parsed.hyperdrive.length, 1);
  assert.equal(parsed.hyperdrive[0].binding, 'HYPERDRIVE');
  assert.equal(parsed.ai.binding, 'AI');
});

test('resolveProjectD1Database discovers project DB binding from checked-in config', () => {
  const resolved = resolveProjectD1Database(root);
  assert.equal(resolved, 'inneranimalmedia-business');
});


test('init refreshes the canonical system observation even when configuration already exists', async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sam-init-observe-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  fs.writeFileSync(path.join(dir, 'package.json'), '{"name":"fixture"}');
  const calls = [];
  const fixture = { schema_version: 'agentsam-runtime-status-v1', ready: false, local: { root: dir }, cloudflare: { configured: true, bindings: { declared: [{ name: 'DB', type: 'd1' }] } } };
  let output = '';
  const opts = { tty: false, write: value => { output += value; }, collectRuntime: async options => { calls.push(options); return fixture; } };
  const first = await runRepositoryInit(['.', '--cwd', dir, '--yes'], opts);
  const config = fs.readFileSync(path.join(dir, '.agentsam/knowledge.json'), 'utf8');
  assert.equal(first.status, 'initialized');
  assert.deepEqual(first.system, fixture);
  assert.equal(calls[0].offline, true);
  output = '';
  const second = await runRepositoryInit(['.', '--cwd', dir, '--yes'], opts);
  assert.equal(second.status, 'already_initialized');
  assert.equal(calls[1].offline, false);
  assert.equal(calls[1].cwd, fs.realpathSync(dir));
  assert.deepEqual(JSON.parse(output).system, fixture);
  assert.equal(fs.readFileSync(path.join(dir, '.agentsam/knowledge.json'), 'utf8'), config);
  assert.equal(canonicalStatus, collectRuntimeStatus);
});

test('interactive startup presents observed repository status before opening the shell', async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sam-boot-observe-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  fs.writeFileSync(path.join(dir, 'package.json'), '{"name":"fixture"}');
  writeCliPreferences(dir, { trustedDirectory: true });
  const fixture = { ready: false, local: { root: dir }, cloudflare: { configured: true } };
  const calls = [];
  await runInteractive({
    cwd: dir,
    collectRuntime: async ({ cwd }) => { assert.equal(cwd, dir); calls.push('observe'); return fixture; },
    renderBoot: async ({ systemStatus }) => { assert.equal(systemStatus, fixture); calls.push('render'); },
    shell: async (_, { cwd }) => { assert.equal(cwd, dir); calls.push('shell'); },
  });
  assert.deepEqual(calls, ['observe', 'render', 'shell']);
});

test('SAM client exposes the same status collector and does not consider unknown connection health ready', async () => {
  const sam = new AgentSamClient({ os: createSamOS({ core: false }), cwd: root });
  const status = await sam.system.status({
    collectLocal: async (cwd) => ({ root: cwd, db: { exists: false }, pty: { online: false } }),
    collectIdentity: async () => ({ authenticated: true }),
    collectModels: async () => ({ providerModels: { openai: [{}] } }),
    collectCloudflare: async () => ({ configured: false }),
    collectTerminal: async () => ({ connected: true, instances: [], connections: [{ active: true, health: 'unknown' }] }),
  });
  assert.equal(status.terminal.active_connection_count, 1);
  assert.equal(status.terminal.healthy_connection_count, 0);
  assert.equal(status.checks.terminal, false);
  assert.equal(status.ready, false);
});

test('offline status preserves declared Cloudflare bindings without claiming live verification', async () => {
  const status = await collectCloudflareDeploymentStatus({ root, projectConfig: readProjectConfig(root), offline: true });
  assert.equal(status.connected, false);
  assert.equal(status.bindings.match, null);
  assert.equal(status.bindings.live.length, 0);
  assert.ok(status.bindings.declared.some(row => row.name === 'DB'));
});


test('repository init describes independent storage roles without exposing binding values or testing resources by mutation', async () => {
  const { describeRepositoryInitialization, initializationSystemView } = await import('../../src/sam/system-status.js');
  const system = {
    ready: true, state_storage: { path: '.agentsam/data/agentsam.sqlite', migrated: true },
    local: { db: { exists: true } },
    cloudflare: { configured: true, connected: true, bindings: {
      declared: [{ name: 'DB', type: 'd1', database_name: 'fixture' }, { name: 'INDEX', type: 'vectorize' }, { name: 'VAR', type: 'plain_text', value: 'fixture-sensitive-value' }],
      live: [{ name: 'DB', type: 'd1' }, { name: 'ASSETS', type: 'r2_bucket', bucket_name: 'fixture-assets' }, { name: 'VAR', type: 'plain_text', value: 'fixture-sensitive-value' }],
      match: false,
    }},
  };
  const result = await describeRepositoryInitialization({
    root, projectConfig: readProjectConfig(root),
    knowledgeConfig: { storage: { driver: 'postgres', connection_env: 'DATABASE_URL' } },
    system, collectSnapshot: async () => ({
      repository: { branch: 'main' }, tree: { stats: { files: 10 }, paths: ['wrangler.jsonc','native/Cargo.toml'] },
      intelligence: { manifests: [{ path: 'package.json', kind: 'node' }] }, packages: [],
    }),
  });
  assert.equal(result.config.project.path, '.agentsam/config.json');
  assert.ok(result.config.sources.some(row => row.path === 'native/Cargo.toml'));
  assert.equal(result.storage.local_state.driver, 'sqlite');
  assert.equal(result.storage.knowledge.driver, 'postgres');
  assert.equal(result.storage.knowledge.connection_env, 'DATABASE_URL');
  assert.equal(result.storage.resources.find(row => row.name === 'DB').live, true);
  assert.equal(result.storage.resources.find(row => row.name === 'INDEX').live, false);
  assert.equal(result.storage.resources.find(row => row.name === 'ASSETS').declared, false);
  assert.equal(result.storage.resources.find(row => row.name === 'DB').operation_verification, 'not_tested');
  assert.equal(JSON.stringify({ result, system: initializationSystemView(system) }).includes('fixture-sensitive-value'), false);
  const offline = await describeRepositoryInitialization({
    root, projectConfig: readProjectConfig(root), knowledgeConfig: { storage: { driver: 'd1', database: 'fixture' } },
    system: { cloudflare: { connected: false, bindings: { declared: [{ name: 'DB', type: 'd1' }], live: [] } } },
    collectSnapshot: async () => { throw new Error('fixture scan failed'); },
  });
  assert.equal(offline.repository.inspection, 'unavailable');
  assert.equal(offline.storage.knowledge.driver, 'd1');
  assert.equal(offline.storage.resources[0].live, null);
});
