import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildCloudflareBrowserOAuthStartUrl,
  runCloudflareBrowserOAuthLogin,
} from '../../src/commands/cloudflare-login.js';

const catalog = {
  ok: true,
  provider: 'cloudflare',
  default_packs: [],
  default_capabilities: [],
  full_catalog_opt_in: false,
  aliases: {},
  registered_packs: [
    {
      pack_id: 'cloudflare-developer-platform',
      plugin_key: 'cloudflare-developer-platform',
      plugin_id: 'plg_cloudflare_dev',
      label: 'Cloudflare Developer Platform',
      description: 'Workers, Pages, D1, R2 and developer tooling.',
      requested_scopes: ['d1.read', 'd1.write'],
      capabilities: ['cloudflare.d1'],
    },
    {
      pack_id: 'cloudflare-ai-services',
      plugin_key: 'cloudflare-ai-services',
      plugin_id: 'plg_cloudflare_ai',
      label: 'Cloudflare AI Services',
      description: 'Workers AI, AI Gateway and AI Search.',
      requested_scopes: ['workers-ai.read'],
      capabilities: ['cloudflare.ai'],
    },
  ],
  available_capabilities: [
    {
      id: 'cloudflare.d1',
      label: 'D1',
      scopes: ['d1.read', 'd1.write'],
      pluginKeys: ['cloudflare-developer-platform'],
    },
    {
      id: 'cloudflare.ai',
      label: 'AI',
      scopes: ['workers-ai.read'],
      pluginKeys: ['cloudflare-ai-services'],
    },
  ],
};

function loginOptions(requests = []) {
  return {
    hostOrigin: 'https://agentsam.example',
    authorityLoader: async () => ({ value: 'aak_test' }),
    fetchImpl: async (url, init) => {
      requests.push({ url: String(url), init });
      return { ok: true, status: 200, json: async () => catalog };
    },
    write: () => {},
  };
}

async function assertAgentSamError(promise, reason, legacyCode) {
  await assert.rejects(promise, (error) => {
    assert.equal(error.name, 'AgentSamError');
    assert.equal(error.reason, reason);
    assert.ok(error.envelope);
    if (legacyCode) assert.equal(error.envelope.details.legacy_code, legacyCode);
    return true;
  });
}

test('browser OAuth URL forwards plugin identities without expanding scopes in the CLI', () => {
  const plan = buildCloudflareBrowserOAuthStartUrl({
    hostOrigin: 'https://agentsam.example',
    packs: ['cloudflare-developer-platform'],
    packCatalog: catalog.registered_packs,
  });
  const url = new URL(plan.authorize_url);
  assert.equal(url.searchParams.get('packs'), 'cloudflare-developer-platform');
  assert.deepEqual(plan.plugin_keys, ['cloudflare-developer-platform']);
  assert.deepEqual(plan.requested_plugin_keys, ['cloudflare-developer-platform']);
  assert.equal(plan.plugins[0].plugin_key, 'cloudflare-developer-platform');
  assert.equal(plan.plugins[0].plugin_id, 'plg_cloudflare_dev');
  assert.equal(plan.scope_count, null);
  assert.deepEqual(plan.scopes, []);
  assert.equal(plan.platform_issuer, undefined);
});

test('no broad plugin or capability selection is enabled by default', () => {
  const plan = buildCloudflareBrowserOAuthStartUrl({
    hostOrigin: 'https://agentsam.example',
    defaultPacks: catalog.default_packs,
    defaultCapabilities: catalog.default_capabilities,
    packCatalog: catalog.registered_packs,
  });
  const url = new URL(plan.authorize_url);
  assert.equal(url.searchParams.has('packs'), false);
  assert.equal(url.searchParams.has('capabilities'), false);
  assert.deepEqual(plan.plugin_keys, []);
  assert.deepEqual(plan.capabilities, []);
});

test('plugin listing is fetched from the authenticated Local Studio registry', async () => {
  const requests = [];
  const result = await runCloudflareBrowserOAuthLogin(['--list-plugins', '--json'], loginOptions(requests));
  assert.equal(requests.length, 1);
  assert.match(requests[0].url, /api\/connections\/cloudflare\/permissions$/);
  assert.equal(requests[0].init.headers.authorization, 'Bearer aak_test');
  assert.equal(result.schema, 'agentsam.cloudflare.permission_plugins.v2');
  assert.deepEqual(result.plugin_keys, ['cloudflare-developer-platform', 'cloudflare-ai-services']);
  assert.deepEqual(result.plugins.map((plugin) => plugin.plugin_id), ['plg_cloudflare_dev', 'plg_cloudflare_ai']);
});

test('explicit all-catalog selection is rejected when the host disables it', async () => {
  await assertAgentSamError(
    runCloudflareBrowserOAuthLogin(['--plugin', 'all', '--no-open', '--json'], loginOptions()),
    'input_invalid',
    'cloudflare_plugin_unavailable',
  );
});

test('login validates a selected AgentSam plugin and leaves scope expansion to the host', async () => {
  const result = await runCloudflareBrowserOAuthLogin(
    ['--plugin', 'cloudflare-developer-platform', '--no-open', '--json'],
    loginOptions(),
  );
  const url = new URL(result.authorize_url);
  assert.equal(url.searchParams.get('packs'), 'cloudflare-developer-platform');
  assert.deepEqual(result.plugin_keys, ['cloudflare-developer-platform']);
  assert.deepEqual(result.scopes, []);
  assert.equal(result.scope_count, null);
});

test('--pack remains a compatibility alias for the canonical --plugin flag', async () => {
  const result = await runCloudflareBrowserOAuthLogin(
    ['--pack', 'cloudflare-ai-services', '--no-open', '--json'],
    loginOptions(),
  );
  assert.deepEqual(result.plugin_keys, ['cloudflare-ai-services']);
});

test('the AgentSam account key is sent only to the Local Studio permission endpoint', async () => {
  const requests = [];
  const result = await runCloudflareBrowserOAuthLogin(
    ['--plugin', 'cloudflare-developer-platform', '--no-open', '--json'],
    loginOptions(requests),
  );
  assert.equal(requests[0].init.headers.authorization, 'Bearer aak_test');
  assert.equal(new URL(result.authorize_url).searchParams.has('api_key'), false);
  assert.equal(JSON.stringify(result).includes('aak_test'), false);
});

test('no selection is rejected instead of silently requesting a broad default', async () => {
  await assertAgentSamError(
    runCloudflareBrowserOAuthLogin(['--no-open', '--json'], loginOptions()),
    'input_invalid',
    'cloudflare_plugin_selection_required',
  );
});

test('invalid CLI options return canonical structured input errors', async () => {
  await assertAgentSamError(
    runCloudflareBrowserOAuthLogin(['--not-a-real-option'], {}),
    'input_invalid',
  );
});

test('missing permission-catalog fetch implementation returns a structured transport error', async () => {
  await assertAgentSamError(
    runCloudflareBrowserOAuthLogin(['--list-plugins'], {
      hostOrigin: 'https://agentsam.example',
      authorityLoader: async () => ({ value: 'aak_test' }),
      fetchImpl: {},
      write: () => {},
    }),
    'transport_not_configured',
  );
});

test('permission-catalog HTTP failures return structured provider errors', async () => {
  await assertAgentSamError(
    runCloudflareBrowserOAuthLogin(['--list-plugins'], {
      hostOrigin: 'https://agentsam.example',
      authorityLoader: async () => ({ value: 'aak_test' }),
      fetchImpl: async () => ({
        ok: false,
        status: 503,
        json: async () => ({ ok: false, error: 'service unavailable' }),
      }),
      write: () => {},
    }),
    'provider_unavailable',
  );
});

test('missing AgentSam account authority returns a structured authentication error', async () => {
  await assertAgentSamError(
    runCloudflareBrowserOAuthLogin(['--list-plugins'], {
      hostOrigin: 'https://agentsam.example',
      authorityLoader: async () => ({ value: null, error: 'Sign in first' }),
      fetchImpl: async () => ({ ok: true, status: 200, json: async () => catalog }),
      write: () => {},
    }),
    'auth_missing',
  );
});

test('unknown plugin and capability identifiers return structured input errors', async () => {
  await assertAgentSamError(
    runCloudflareBrowserOAuthLogin(['--plugin', 'cloudflare-missing', '--no-open', '--json'], loginOptions()),
    'input_invalid',
    'cloudflare_plugin_unavailable',
  );
  await assertAgentSamError(
    runCloudflareBrowserOAuthLogin(['--capability', 'cloudflare.missing', '--no-open', '--json'], loginOptions()),
    'input_invalid',
    'cloudflare_capability_unavailable',
  );
});

test('permission catalog does not send session credentials to a different installation', async () => {
  const requests = [];
  await assertAgentSamError(runCloudflareBrowserOAuthLogin(['--list-plugins'], {
    ...loginOptions(requests),
    authorityLoader:async()=>({value:'fixture',session:{host_origin:'https://different.example.test'}}),
  }), 'auth_missing', 'account_session_host_mismatch');
  assert.equal(requests.length,0);
});

test('permission catalog and consent URL both use the signed-in installation', async () => {
  const requests = [];
  const plan = await runCloudflareBrowserOAuthLogin(['--plugin','cloudflare-developer-platform','--no-open','--json'], {
    ...loginOptions(requests), hostOrigin:undefined,env:{},
    authorityLoader:async()=>({value:'fixture',session:{host_origin:'https://self-host.example.test'}}),
  });
  assert.equal(new URL(requests[0].url).origin,'https://self-host.example.test');
  assert.equal(requests[0].init.redirect,'error');
  assert.equal(new URL(plan.authorize_url).origin,'https://self-host.example.test');
});
