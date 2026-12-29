import test from 'node:test';
import assert from 'node:assert/strict';
import {
  DEFAULT_HOSTED_ORIGIN, resolveHostedOrigin, accountContext,
} from '../../src/remote-control/hosted-account.js';
import { renderCatalog, groupCatalogRows } from '../../src/commands/plugins-catalog.js';
import { describeAuthShadow, renderWhoami } from '../../src/commands/whoami.js';
import {
  projectPermissionPacks, CLOUDFLARE_EXECUTION_CAPABILITIES,
} from '../../src/providers/account-provider-evidence.js';

test('API-key authority falls back to the default hosted origin instead of host_not_selected', async () => {
  assert.equal(DEFAULT_HOSTED_ORIGIN, 'https://agentsam.inneranimalmedia.com');
  assert.deepEqual(
    resolveHostedOrigin({}, { kind: 'agentsam_api_key' }),
    { origin: DEFAULT_HOSTED_ORIGIN, origin_source: 'default_api_key' },
  );
  // Explicit origin and a session's recorded host always win over the default.
  assert.equal(resolveHostedOrigin({ origin: 'https://studio.example/' }, { kind: 'agentsam_api_key' }).origin, 'https://studio.example');
  assert.equal(
    resolveHostedOrigin({}, { kind: 'agentsam_local_studio_session', session: { host_origin: 'https://host.example' } }).origin,
    'https://host.example',
  );
  // A session lane with no recorded host still reports no host; no silent default.
  assert.equal(resolveHostedOrigin({}, { kind: 'agentsam_browser_oauth' }).origin, '');

  const previous = process.env.AGENTSAM_API_KEY;
  process.env.AGENTSAM_API_KEY = 'aak_test_fixture_key';
  try {
    const ctx = await accountContext({}, 'agentsam plugins');
    assert.equal(ctx.origin, DEFAULT_HOSTED_ORIGIN);
    assert.equal(ctx.origin_source, 'default_api_key');
    assert.equal(ctx.auth_kind, 'agentsam_api_key');
  } finally {
    if (previous === undefined) delete process.env.AGENTSAM_API_KEY;
    else process.env.AGENTSAM_API_KEY = previous;
  }
});

test('plugins render grouped: Cloudflare permission packs first, then categories, Other last', () => {
  const rows = [
    { plugin_key: 'zeta', name: 'Zeta', state: 'available', category: '' },
    { plugin_key: 'cloudflare-zero-trust', name: 'Cloudflare Zero Trust', state: 'connected', category: 'security', scope_count: 74 },
    { plugin_key: 'alpha', name: 'Alpha', state: 'available', category: 'developer_platform' },
    { plugin_key: 'cloudflare-ai-services', name: 'Cloudflare AI Services', state: 'installed', category: 'ai', scope_count: 24 },
    { plugin_key: 'beta', name: 'Beta', state: 'connected', category: 'developer_platform' },
  ];
  assert.deepEqual(groupCatalogRows(rows).map((g) => g.title), [
    'Cloudflare permission packs', 'Developer Platform', 'Other',
  ]);
  const text = renderCatalog(rows);
  assert.match(text, /Cloudflare permission packs \(2 · 2 installed\)/);
  assert.match(text, /@cloudflare-zero-trust\s+Cloudflare Zero Trust\s+connected · 74 scopes/);
  assert.ok(text.indexOf('Cloudflare permission packs') < text.indexOf('Developer Platform'));
  assert.ok(text.indexOf('Developer Platform') < text.indexOf('Other (1)'));
});

const PACK_COUNTS = [
  ['cloudflare-zero-trust', 74], ['cloudflare-zone-management', 67],
  ['cloudflare-developer-platform', 65], ['cloudflare-app-security', 60],
  ['cloudflare-network-observability', 46], ['cloudflare-ai-services', 24],
  ['cloudflare-media-messaging', 23], ['cloudflare-account-resources', 18],
];

test('374 granted Cloudflare scopes project through 8 packs and 3 execution capabilities', () => {
  // Pack memberships overlap (377 memberships, 374 unique granted scopes).
  const registered = PACK_COUNTS.map(([key, count], packIndex) => ({
    pack_id: key,
    plugin_key: key,
    label: key,
    requested_scopes: Array.from({ length: count }, (_, i) => (
      packIndex < 2 && i < 3 ? `shared-${i}` : `${key}-${i}`
    )),
  }));
  const granted = [...new Set(registered.flatMap((pack) => pack.requested_scopes))];
  assert.equal(granted.length, 374);
  const packs = projectPermissionPacks(registered, granted);
  assert.deepEqual(packs.map((p) => [p.plugin_key, p.granted_count, p.scope_count]),
    PACK_COUNTS.map(([key, count]) => [key, count, count]));
  assert.deepEqual(CLOUDFLARE_EXECUTION_CAPABILITIES, [
    'cloudflare.api.docs', 'cloudflare.api.search', 'cloudflare.api.execute',
  ]);
  // Unobserved grant: counts are unknown, never a guessed zero.
  assert.equal(projectPermissionPacks(registered)[0].granted_count, null);

  const text = renderWhoami({
    authenticated: true,
    active_auth: { kind: 'agentsam_api_key', source: 'environment' },
    capabilities: {
      cloudflare: {
        granted_count: 374, offered_count: 374,
        permission_packs: packs, execution_capabilities: CLOUDFLARE_EXECUTION_CAPABILITIES, probes: {},
      },
    },
    provider_credentials: [],
  });
  assert.match(text, /Cloudflare hosted grant: 374 granted scopes/);
  assert.match(text, /executable through cloudflare\.api\.docs, cloudflare\.api\.search, cloudflare\.api\.execute/);
  assert.match(text, /3 capabilities — scopes are permissions, not 374 separate tools/);
  for (const [key, count] of PACK_COUNTS) {
    assert.match(text, new RegExp(`${key}\\s+${count}/${count} scopes`));
  }
});

test('whoami authority copy comes from the actual lane, not a hardcoded browser OAuth sentence', () => {
  const localStudio = describeAuthShadow({
    active_auth: { kind: 'api_key', source: 'environment' },
    api_key: { source: 'environment' },
    browser_session: { configured: true, kind: 'agentsam_local_studio_session', email: 'a@b.c' },
  }).join('\n');
  assert.match(localStudio, /agentsam_local_studio_session/);
  assert.match(localStudio, /interactive Local Studio sign-in session/);
  assert.doesNotMatch(localStudio, /agentsam_browser_oauth|browser session is independent/);

  const browserOauth = describeAuthShadow({
    active_auth: { kind: 'agentsam_api_key', source: 'environment' },
    api_key: { source: 'environment' },
    browser_session: { configured: true, kind: 'agentsam_browser_oauth', email: 'a@b.c' },
  }).join('\n');
  assert.match(browserOauth, /agentsam_browser_oauth/);
  assert.match(browserOauth, /interactive browser sign-in session/);
});


test('hosted plugin calls refuse to send an account session to a different installation', () => {
  const auth = { kind: 'agentsam_local_studio_session', session: { host_origin: 'https://host.example' } };
  assert.throws(() => resolveHostedOrigin({ origin: 'https://other.example' }, auth),
    error => error.code === 'account_session_host_mismatch');
  assert.equal(resolveHostedOrigin({ origin: 'https://host.example/' }, auth).origin, 'https://host.example');
});
