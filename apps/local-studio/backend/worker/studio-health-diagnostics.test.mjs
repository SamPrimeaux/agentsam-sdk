import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { handleHealthDiagnostics } from './studio-health-diagnostics.js';

const json = (body, status = 200) => new Response(JSON.stringify(body), {
  status,
  headers: { 'content-type': 'application/json' },
});

const deps = (overrides = {}) => ({
  requireStudioBridgeKey: async () => ({ ok: true, accountId: 'au_1' }),
  sessionUser: async () => null,
  appId: 'local-studio',
  importVaultMasterKey: async () => ({}),
  resolveCloudflareOAuthClient: () => ({ productionReady: true }),
  json,
  ...overrides,
});

const env = {
  DB: { prepare: () => ({ first: async () => ({ ok: 1 }) }) },
  VAULT_MASTER_KEY: 'test',
  AGENTSAM_BRIDGE_KEY: 'present',
};
const request = () => new Request('https://agentsam.test/api/health/diagnostics', {
  headers: { 'x-bridge-key': 'brk_test' },
});

test('diagnostics handler returns JSON diagnostics for a valid bridge key', async () => {
  let requiredScope = null;
  const res = await handleHealthDiagnostics(request(), env, deps({
    requireStudioBridgeKey: async (_req, _env, opts) => {
      requiredScope = opts.requiredScope;
      return { ok: true, accountId: 'au_1' };
    },
  }));
  assert.equal(requiredScope, 'health.diagnostics.read');
  assert.equal(res.status, 200);
  assert.match(res.headers.get('content-type'), /application\/json/);
  const body = await res.json();
  assert.equal(body.ok, true);
  assert.equal(body.d1, true);
  assert.equal(body.vault_key, true);
  assert.equal(body.database, 'inneranimalmedia-business');
});

test('diagnostics handler rejects without bridge key or session', async () => {
  const res = await handleHealthDiagnostics(request(), env, deps({
    requireStudioBridgeKey: async () => ({ ok: false, error: 'unauthorized', status: 401 }),
  }));
  assert.equal(res.status, 401);
  const body = await res.json();
  assert.deepEqual(body, { ok: false, error: 'unauthorized' });
});

test('diagnostics handler allows session fallback when bridge gate fails', async () => {
  const res = await handleHealthDiagnostics(request(), env, deps({
    requireStudioBridgeKey: async () => ({ ok: false, error: 'unauthorized', status: 401 }),
    sessionUser: async () => 'user_1',
  }));
  assert.equal(res.status, 200);
  assert.equal((await res.json()).ok, true);
});

// Regression: the diagnostics route sat below the Nitro delegation in
// index.js, so live requests returned Nitro's HTML 404 and never reached
// the handler. The route must stay above that delegation, like readiness.
test('diagnostics route is registered above the Nitro delegation', () => {
  const source = readFileSync(new URL('./index.js', import.meta.url), 'utf8');
  const routeAt = source.indexOf('url.pathname === "/api/health/diagnostics"');
  const delegationAt = source.indexOf('nitroWorker.fetch(request, env, context)');
  assert.ok(routeAt > -1, 'diagnostics route exists');
  assert.ok(delegationAt > -1, 'nitro delegation exists');
  assert.ok(routeAt < delegationAt, 'diagnostics route precedes nitro delegation');
  assert.equal(source.split('url.pathname === "/api/health/diagnostics"').length - 1, 1,
    'exactly one diagnostics route registration');
});

import {STUDIO_RESOURCE_BINDINGS,probeStudioBindings} from './studio-binding-diagnostics.js';

test('probe catalog covers every declared resource binding (not secrets)',()=>{
  const config=JSON.parse(readFileSync(new URL('../wrangler.jsonc',import.meta.url),'utf8').replace(/^\s*\/\/.*$/gm,''));
  const names=[
    ...['d1_databases','hyperdrive','r2_buckets','pipelines','workflows','vectorize','services','vpc_services','worker_loaders'].flatMap(k=>config[k].map(b=>b.binding)),
    ...config.send_email.map(b=>b.name),config.ai.binding,config.assets.binding,config.version_metadata.binding,
  ];
  assert.deepEqual([...STUDIO_RESOURCE_BINDINGS].sort(),names.sort());
});
test('binding checks distinguish operation proof, missing, failure and unprobed without exposing data',async()=>{
  const result=await probeStudioBindings({
    DB:{},ARTIFACTS:{list:async()=>({objects:[{key:'private'}]})},CMS_CONTENT:{list:async()=>{throw Error('private token');}},
    EMAIL:{send(){throw Error('never send');}},CF_VERSION_METADATA:{id:'private-version'},
    HYPERDRIVE:{connectionString:'private-string'},
  },{d1:true,probeHyperdrive:async()=>({rows:[{ok:1}]})});
  const states=Object.fromEntries(result.bindings.map(row=>[row.name,row.status]));
  assert.equal(result.count,19);
  assert.equal(states.ARTIFACTS,'verified');
  assert.equal(states.CMS_CONTENT,'failed');
  assert.equal(states.COMMUNICATIONS,'unavailable');
  assert.equal(states.EMAIL,'unverified');
  assert.equal(states.HYPERDRIVE,'verified');
  assert.doesNotMatch(JSON.stringify(result),/private/);
});
test('deep probes require deployment operator or scoped bridge',async()=>{
  const res=await handleHealthDiagnostics(new Request('https://agentsam.test/api/health/diagnostics?bindings=1'),env,deps({
    requireStudioBridgeKey:async()=>({ok:false,status:401}),sessionUser:async()=>'user',allowBindingProbes:async()=>false,
  }));
  assert.equal(res.status,403);
});
