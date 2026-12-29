import assert from 'node:assert/strict';
import test from 'node:test';
import { runPlugins, summarizeHostedPluginReadiness } from '../../src/commands/plugins.js';

const ORIGIN = 'https://studio.example.test';
const HOSTED = { plugin_key: 'google-gmail', provider: 'google_gmail', display_name: 'Google Gmail' };
const TOOLS = {
  tools: [
    { name: 'agentsam_gmail_mcp_search_threads', access: 'read', capabilityKey: 'email.read' },
    { name: 'agentsam_gmail_mcp_send_message', access: 'write', capabilityKey: 'email.send' },
    { name: 'gmail_list_inbox', access: 'read', capabilityKey: 'email.read' },
  ],
};

test('Gmail readiness distinguishes connected, needs_scope, reconnect_required and needs_connect', () => {
  const registry = { plugins: [{ plugin_key: 'google-gmail', setup_status: 'connected', health_status: 'healthy' }] };
  const connected = summarizeHostedPluginReadiness(HOSTED, {
    registry, tools: TOOLS,
    connections: [{ accountIdentifier: 'a@example.com', status: 'connected', capabilities: ['mail.read', 'mail.send'], scopes: ['s1'] }],
  });
  assert.equal(connected.status, 'connected');
  assert.equal(connected.next, null);
  assert.deepEqual({ read: connected.tools.read, write: connected.tools.write, provider: connected.tools.provider_managed }, { read: 2, write: 1, provider: 2 });
  assert.match(connected.approvals, /never an approval/);

  const status = (connections) => summarizeHostedPluginReadiness(HOSTED, { registry, connections, tools: null }).status;
  assert.equal(status([{ status: 'needs_scope' }]), 'needs_scope');
  assert.equal(status([{ status: 'reconnect_required' }]), 'reconnect_required');
  assert.equal(status([]), 'needs_connect');
  assert.match(summarizeHostedPluginReadiness(HOSTED, { registry, connections: [] }).next, /agentsam plugins connect google-gmail/);
});

async function capture(run) {
  const writes = [];
  const original = process.stdout.write;
  process.stdout.write = (chunk) => { writes.push(String(chunk)); return true; };
  const previousKey = process.env.AGENTSAM_API_KEY;
  process.env.AGENTSAM_API_KEY = 'aak_' + 'a'.repeat(40);
  try { await run(); } finally {
    process.stdout.write = original;
    if (previousKey === undefined) delete process.env.AGENTSAM_API_KEY; else process.env.AGENTSAM_API_KEY = previousKey;
  }
  return writes.join('');
}

function hostedFetch(calls) {
  return async (url, init = {}) => {
    const { pathname } = new URL(url);
    calls.push({ pathname, authorization: new Headers(init.headers).get('authorization') });
    if (pathname === '/api/connections') return Response.json({ ok: true, plugins: [{ id: 'plg_gmail1', plugin_key: 'google-gmail', setup_status: 'connected', health_status: 'healthy' }] });
    if (pathname === '/api/work/gmail/status') return Response.json({ ok: true, connections: [{ accountIdentifier: 'a@example.com', status: 'connected', capabilities: ['mail.read'], scopes: [] }] });
    if (pathname === '/api/plugins/plg_gmail1/tools') return Response.json({ ok: true, ...TOOLS });
    return Response.json({ ok: false, error: 'not_found' }, { status: 404 });
  };
}

test('agentsam plugins status / plugin inspect read Gmail readiness from the hosted registry routes', async () => {
  const previousFetch = globalThis.fetch;
  try {
    for (const argv of [['status', 'google-gmail'], ['inspect', 'google-gmail']]) {
      const calls = [];
      globalThis.fetch = hostedFetch(calls);
      const out = await capture(() => runPlugins([...argv, '--authority', 'api-key', '--origin', ORIGIN, '--json']));
      const result = JSON.parse(out);
      assert.equal(result.plugin_key, 'google-gmail');
      assert.equal(result.status, 'connected');
      assert.equal(result.tools.provider_managed, 2);
      assert.deepEqual(calls.map((call) => call.pathname).sort(), ['/api/connections', '/api/plugins/plg_gmail1/tools', '/api/work/gmail/status']);
      assert.ok(calls.every((call) => call.authorization === 'Bearer aak_' + 'a'.repeat(40)));
    }
  } finally { globalThis.fetch = previousFetch; }
});

test('agentsam plugins list advertises the hosted Gmail plugin without installing anything locally', async () => {
  // API-key authority falls back to the default hosted origin; stub the
  // network so the list deterministically falls back to local manifests.
  const previousFetch = globalThis.fetch;
  const urls = [];
  globalThis.fetch = async (url) => {
    urls.push(String(url));
    return Response.json({ ok: false, error: 'unauthorized' }, { status: 401 });
  };
  try {
    const out = await capture(() => runPlugins(['list', '--authority', 'api-key', '--json']));
    const rows = JSON.parse(out);
    const gmail = rows.find((row) => row.plugin_key === 'google-gmail');
    assert.ok(gmail && gmail.hosted === true && gmail.installed === false);
    assert.ok(urls.length > 0 && urls.every((url) => url.startsWith('https://agentsam.inneranimalmedia.com/')),
      'API-key list must use the default hosted origin, not host_not_selected');
  } finally { globalThis.fetch = previousFetch; }
});

test('agentsam plugins connect google-gmail starts the existing Gmail OAuth route', async () => {
  const previousFetch = globalThis.fetch;
  const calls = [];
  globalThis.fetch = async (url, init = {}) => {
    const { pathname } = new URL(url);
    calls.push({ pathname, method: init.method || 'GET' });
    if (pathname === '/api/work/gmail/oauth/start') return Response.json({ ok: true, authorize_url: 'https://accounts.google.com/o/oauth2/v2/auth?x=1' });
    return hostedFetch([])(url, init);
  };
  try {
    const out = await capture(() => runPlugins(['connect', 'google-gmail', '--authority', 'api-key', '--origin', ORIGIN, '--no-open', '--timeout', '1000', '--json']));
    assert.match(out, /accounts\.google\.com/);
    assert.deepEqual(calls[0], { pathname: '/api/work/gmail/oauth/start', method: 'POST' });
  } finally { globalThis.fetch = previousFetch; }
});
