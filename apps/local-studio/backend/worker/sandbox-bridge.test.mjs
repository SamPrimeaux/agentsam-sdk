import test from 'node:test';
import assert from 'node:assert/strict';
import {
  connectSandboxTerminal,
  handleSandboxTerminalUpgrade,
  mintSandboxTerminalTicket,
  probeSandboxWorker,
  sandboxIdForAccount,
  verifySandboxTerminalTicket,
} from './sandbox-bridge.js';

// Existing deployment vault root; terminal tickets derive a purpose key
// from it. No sandbox bridge secret exists anymore.
const VAULT_MASTER_KEY = `v1.${Buffer.alloc(32, 7).toString('base64')}`;

function fakeDb() {
  const instances = [];
  const connections = [];
  const db = {
    instances, connections,
    prepare(sql) {
      let params = [];
      const statement = {
        bind(...values) { params = values; return statement; },
        async first() {
          if (sql.includes('FROM terminal_instances')) {
            const [accountId, provider, resourceId] = params;
            return instances.find((row) => row.account_id === accountId && row.provider === provider
              && row.provider_resource_id === resourceId) || null;
          }
          if (sql.includes('FROM terminal_connections')) {
            const [id, accountId] = params;
            return connections.find((row) => row.id === id && row.account_id === accountId) || null;
          }
          return null;
        },
        async run() {
          if (sql.startsWith('INSERT INTO terminal_instances')) {
            const [id, account_id, name, provider, substrate, provider_product, lifecycle,
              provider_resource_id, provider_location, hostname, platform, arch,
              capabilities_json, status, metadata_json] = params;
            instances.push({
              id, account_id, name, provider, substrate, provider_product, lifecycle,
              provider_resource_id, provider_location, hostname, platform, arch,
              capabilities_json, status, metadata_json,
            });
          } else if (sql.startsWith('UPDATE terminal_instances')) {
            const row = instances.find((entry) => entry.id === params.at(-2));
            if (row) { row.status = params[7]; row.metadata_json = params[8]; }
          } else if (sql.startsWith('INSERT INTO terminal_connections')) {
            connections.push({ id: params[0], account_id: params[1], instance_id: params[2] });
          }
          return { meta: { changes: 1 } };
        },
      };
      return statement;
    },
  };
  return db;
}

function sandboxEnv(db, health = { ok: true, exec: true, pty: true, container_running: false }) {
  const calls = [];
  return {
    calls,
    env: {
      DB: db,
      VAULT_MASTER_KEY,
      SANDBOX: {
        fetch: async (url, init) => {
          calls.push({ url, headers: init.headers });
          if (String(url).includes('/health')) {
            return Response.json({ ...health, sandbox_id: await sandboxIdForAccount('au_one') });
          }
          return { status: 101 };
        },
      },
    },
  };
}

test('probe is truthful: no binding means no exec claim, binding alone suffices', async () => {
  assert.equal((await probeSandboxWorker({}, 'au_one')).state, 'not_bound');
  const { env, calls } = sandboxEnv(fakeDb());
  const probe = await probeSandboxWorker(env, 'au_one');
  assert.equal(probe.state, 'healthy');
  assert.equal(probe.exec, true);
  assert.ok(calls[0].headers['x-agentsam-account-assertion'].startsWith('v1.'));
  const unhealthy = sandboxEnv(fakeDb(), { ok: false, error: 'boom' });
  // ok:false payload with HTTP 200 still reads unhealthy, never exec.
  const bad = await probeSandboxWorker(unhealthy.env, 'au_one');
  assert.equal(bad.exec, false);
});

test('terminal connect registers the sandbox and mints an account-bound ticket', async () => {
  const db = fakeDb();
  const { env } = sandboxEnv(db);
  const payload = await connectSandboxTerminal(
    env, 'au_one', { session_id: 'main', cols: 100, rows: 30 },
    'https://studio.example/api/agent/terminal/connect',
  );
  assert.equal(payload.provider, 'cloudflare_sandbox');
  assert.match(payload.ws_url, /^wss:\/\/studio\.example\/api\/agent\/terminal\/sandbox\/ws\?ticket=v1\./);
  assert.equal(db.instances.length, 1);
  assert.equal(db.instances[0].provider_product, 'cloudflare_sandbox');
  assert.equal(JSON.parse(db.instances[0].metadata_json).attachable, true);
  assert.equal(db.connections.length, 1);

  const ticket = new URL(payload.ws_url.replace(/^wss:/, 'https:')).searchParams.get('ticket');
  const verified = await verifySandboxTerminalTicket(env, ticket, 'au_one');
  assert.equal(verified.session_id, 'main');
  await assert.rejects(verifySandboxTerminalTicket(env, ticket, 'au_two'),
    (error) => error.code === 'sandbox_ticket_account_mismatch');
});

test('terminal upgrade checks session account and ticket session', async () => {
  const db = fakeDb();
  const { env, calls } = sandboxEnv(db);
  const ticket = await mintSandboxTerminalTicket(env, 'au_one', 'main');
  const request = (account, session = 'main') => handleSandboxTerminalUpgrade(
    new Request(`https://studio.example/api/agent/terminal/sandbox/ws?ticket=${ticket}&session_id=${session}`, {
      headers: { upgrade: 'websocket' },
    }),
    env,
    { sessionAccount: async () => account },
  );
  assert.equal((await request(null)).status, 401);
  assert.equal((await request('au_two')).status, 403);
  assert.equal((await request('au_one', 'other')).status, 403);
  const upgraded = await request('au_one');
  assert.equal(upgraded.status, 101);
  assert.match(calls.at(-1).url, /\/terminal\?session=main/);
  assert.ok(calls.at(-1).headers['x-agentsam-account-assertion']);
});

test('no SANDBOX service binding is declared (no new sandbox Worker)', async () => {
  const { readFile } = await import('node:fs/promises');
  for (const path of ['../cloudflare.config.ts', '../wrangler.jsonc', '../wrangler.preview.jsonc']) {
    const text = await readFile(new URL(path, import.meta.url), 'utf8');
    assert.doesNotMatch(text, /agentsam-sandbox-worker/);
    assert.doesNotMatch(text, /"binding":\s*"SANDBOX"|SANDBOX:\s*bindings\.worker/);
  }
  const probe = await probeSandboxWorker({}, 'au_one');
  assert.equal(probe.reason, 'sandbox_worker_not_authorized');
});
