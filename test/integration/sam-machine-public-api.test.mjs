import test from 'node:test';
import assert from 'node:assert/strict';
import { AgentSamClient, createSamOS } from '../../src/sam/index.js';

function makeClient(extra={}){return new AgentSamClient({os:createSamOS(),cwd:process.cwd(),autoSeed:false,...extra});}

test('systematic autonomous machinery: source status never invents host/permission evidence',async()=>{
  const sam=makeClient();
  assert.equal((await sam.status('repository.inspect')).ready,true);
  const missing=await sam.status('cms.page.publish');
  assert.equal(missing.bound,false);
  assert.equal(missing.ready,false);
  assert.equal(missing.authorized,null);
  assert.equal((await sam.status('artifact.render')).readiness,'available');
  const fabricated=await sam.status('artifact.render',{evidence:[{operation:'artifact.render',ok:true,receipt:{id:'fake',status:'completed'}}]});
  assert.equal(fabricated.verified,false);
  const rendered=await sam.invoke('artifact.render',{title:'Trust boundary',summary:'Local evidence'});
  assert.equal(rendered.ok,true);
  const observed=await sam.status('artifact.render');
  assert.equal(observed.verified,true);
  assert.deepEqual(observed.evidence_refs,[rendered.receipt.id]);
});

test('decide evaluates the actual deterministic SAM kernel without model or permission grants',async()=>{
  const sam=makeClient();
  const result=await sam.decide({state:{facts:{'choose.intent':'inspect'}},questions:{
    intent:{type:'choose',options:['inspect','publish'],evaluator_hint:'deterministic'}
  }});
  assert.equal(result.answers.intent.value,'inspect');
  assert.equal(result.model_used,false);
  assert.ok(result.receipt);
  await assert.rejects(sam.decide({state:{},questions:{guess:{type:'choose',options:['inspect','publish'],evaluator_hint:'deterministic'}}}),/deterministic_unsupported/);
});

test('artifact.render returns usable HTML, Markdown, manifest and receipt; never silently writes files',async()=>{
  const sam=makeClient();
  const a=await sam.invoke('artifact.render',{
    title:'Repository audit',
    summary:'Evidence backed observation',
    findings:[{id:'F-1',title:'Safe data',detail:'Observed outcome',evidenceRefs:['receipt-1']}],
    steps:[{id:'P1',title:'Check integration',acceptance:'Live call with receipt'}],
    evidence:[{ref:'receipt-1',label:'SAM inspect receipt'}],
    sections:[{sku:'IA-SEC-HERO-01',heading:'Case-study hero',description:'Grid and media placement',assetRef:'asset-ref-1'}],
  });
  assert.equal(a.ok,true);
  assert.equal(a.data.verified,false);
  assert.equal(a.data.manifest.verified,false);
  assert.match(a.data.files['report.html'],/<!doctype html>/);
  assert.match(a.data.files['report.md'],/Structured wireframes/);
  assert.equal(a.receipt.status,'completed');
  const invalid=await sam.invoke('artifact.render',{title:'Invalid',findings:[{title:'Unsupported',evidenceRefs:['none']}],evidence:[]});
  assert.equal(invalid.ok,false);
});

test('artifact HTML escapes user-authored strings, no script injection or invented source',async()=>{
  const sam=makeClient();
  const result=await sam.invoke('artifact.render',{title:'<script>alert(1)</script>',summary:'<img src=x onerror=alert(1)>'});
  assert.equal(result.ok,true);
  assert.doesNotMatch(result.data.files['report.html'],/<script>/);
  assert.doesNotMatch(result.data.files['report.html'],/<img src=x/);
  assert.equal(result.data.verified,false);
});

test('ACP run facade stores only declared work; no made-up completed jobs or deliverables',async()=>{
  const calls=[];
  const control={
    async start(input){calls.push(input);return {run_id:'run_actual',status:'queued'};},
    async getRun(){return {id:'run_actual',status:'completed'};},
    async events(){return [{seq:1,eventType:'real.worker.completed'}];},
    async cancel(){return {ok:true};},
    async receipt(){return {id:'actual-receipt',status:'completed'};},
  };
  const sam=makeClient({controlPlane:control});
  const run=await sam.run({goal:'Audit CMS readiness',operations:['plan.list'],deliverables:{formats:['html','md']},
    runtimeRequirements:{runtime_id:'runtime_explicit',provider:'custom',capabilities:['exec']}});
  assert.equal(run.id,'run_actual');
  const done=await run.wait({maxAttempts:1});
  assert.equal(done.status,'completed');
  assert.deepEqual(done.deliverables,[]);
  assert.equal((await sam.events(run.id))[0].eventType,'real.worker.completed');
  assert.deepEqual(calls[0].metadata.requested_operations,['plan.list']);
  assert.deepEqual(calls[0].runtime_requirements,{runtime_id:'runtime_explicit',provider:'custom',capabilities:['exec']});
  await assert.rejects(sam.run({goal:'Invalid placement',runtimeRequirements:[]}),/sam_runtime_requirements_invalid/);
  assert.equal(calls.length,1);
  await assert.rejects(makeClient().run({goal:'fake run'}),/sam_acp_host_not_configured/);
});

test('real Local ACP starts a durable queue record with the canonical run_id shape',async t=>{
  const {mkdtempSync,rmSync}=await import('node:fs');
  const {tmpdir}=await import('node:os');
  const {join}=await import('node:path');
  const {createAgentControlClient}=await import('../../src/acp/client.js');
  const cwd=mkdtempSync(join(tmpdir(),'sam-real-acp-'));
  t.after(()=>rmSync(cwd,{recursive:true,force:true}));
  const control=createAgentControlClient({cwd,local:true});
  const sam=makeClient({cwd,controlPlane:control});
  const handle=await sam.run({goal:'Inspect repository',operations:['repository.inspect']});
  assert.match(handle.id,/^arun_/);
  const state=await handle.get();
  assert.equal(state.status,'queued');
  const events=await handle.events();
  assert.ok(events.some(x=>x.eventType==='run.created'));
  await assert.rejects(handle.wait({maxAttempts:1}),/sam_run_wait_timeout/);
  const receipt=await control.receipt(handle.id);
  assert.equal(receipt.status,'queued');
  assert.equal(receipt.terminal,false);
});

test('isolated OS safely retains real direct operation execution',async()=>{
  const sam=makeClient();
  const found=await sam.discover({query:'artifact'});
  assert.equal(found.operations.some(x=>x.id==='artifact.render'),true);
  const desc=await sam.describe('artifact.render');
  assert.equal(desc.execution.sideEffects,'none');
  const r=await sam.invoke('artifact.render',{title:'Evidence pack',summary:'Verified'});
  assert.equal(r.ok,true);
});

test('AgentSamClient delegates discovered host capabilities through one doorway and denies unauthorised writes',async()=>{
  const calls=[];
  const rows=[
    {id:'external.read',domain:'database',description:'Read only',side_effects:'network-read',version:1},
    {id:'external.write',domain:'database',description:'Mutation',side_effects:'external-write',version:1},
  ];
  const host={
    list:()=>rows,
    canInvoke:id=>rows.some(x=>x.id===id),
    describe:id=>rows.find(x=>x.id===id),
    async invoke(id,input){calls.push({id,input});return {result:{ok:true,rows:[{id:1}]}};},
  };
  const sam=makeClient({capabilityAdapter:host});
  const discover=await sam.discover({query:'external'});
  assert.ok(discover.operations.some(x=>x.id==='external.read'));
  assert.equal((await sam.describe('external.read')).id,'external.read');
  const read=await sam.invoke('external.read',{filter:'my scope'});
  assert.equal(read.ok,true);
  assert.deepEqual(read.data.rows,[{id:1}]);
  const denied=await sam.invoke('external.write',{id:1});
  assert.equal(denied.ok,false);
  assert.equal(denied.error.code,'sam_host_approval_required');
  assert.deepEqual(calls.map(x=>x.id),['external.read']);
  assert.equal((await sam.status('external.read')).verified,true);
  assert.equal((await sam.status('external.read')).ready,true);
  assert.equal((await sam.status('external.write')).verified,false);
});

test('Host approval callback does not replace downstream authority',async()=>{
  let invoked=false;
  const host={
    list:()=>[{id:'test.write',domain:'workspace',side_effects:'filesystem-write'}],
    canInvoke:id=>id==='test.write',
    describe:()=>({id:'test.write',domain:'workspace',side_effects:'filesystem-write'}),
    async invoke(){invoked=true;return {result:{ok:false,error:'tenant_scope_denied'}};},
  };
  const sam=makeClient({capabilityAdapter:host,authorizeCapability:async()=>true});
  const result=await sam.invoke('test.write',{});
  assert.equal(invoked,true);
  assert.equal(result.ok,false);
  assert.equal(result.receipt.status,'failed');
  assert.equal((await sam.status('test.write')).verified,false);
});

function hostFixture(sideEffects = 'network-read', extra = {}) {
  const spec = { id: 'fixture.host', domain: 'test', side_effects: sideEffects, ...extra };
  let calls = 0;
  return {
    adapter: {
      list: () => [spec],
      canInvoke: id => id === spec.id,
      describe: () => spec,
      async invoke() {
        calls += 1;
        return { result: { ok: true, fixture: true } };
      },
    },
    calls: () => calls,
  };
}

test('host-bound operations obey kernel authority and request restrictions', async () => {
  const fixture = hostFixture();
  const os = createSamOS({ authorize: async () => ({
    allow: false, code: 'fixture_kernel_denied', message: 'Kernel restriction',
  }) });
  const sam = makeClient({ os, capabilityAdapter: fixture.adapter, authorizeCapability: async () => true });
  const denied = await sam.invoke('fixture.host', {}, { authorizeCapability: async () => true });
  assert.equal(denied.error.code, 'fixture_kernel_denied');
  assert.equal(fixture.calls(), 0);
  const read = makeClient({ capabilityAdapter: fixture.adapter });
  const requestDenied = await read.invoke('fixture.host', {}, {
    authorizeCapability: async () => ({ allow: false, code: 'fixture_request_denied' }),
  });
  assert.equal(requestDenied.error.code, 'fixture_request_denied');
  assert.equal(fixture.calls(), 0);
});

test('host mutation requires trusted authorization; request approval cannot replace it', async () => {
  const fixture = hostFixture('filesystem-write');
  const sam = makeClient({ capabilityAdapter: fixture.adapter });
  const denied = await sam.invoke('fixture.host', {}, { authorizeCapability: async () => true });
  assert.equal(denied.error.code, 'sam_host_approval_required');
  assert.equal(fixture.calls(), 0);
  const trusted = makeClient({
    capabilityAdapter: fixture.adapter, authorizeCapability: async () => ({ allow: true }),
  });
  const restricted = await trusted.invoke('fixture.host', {}, {
    authorizeCapability: async () => ({ allow: false, code: 'fixture_request_denied' }),
  });
  assert.equal(restricted.error.code, 'fixture_request_denied');
  assert.equal(fixture.calls(), 0);
  assert.equal((await trusted.invoke('fixture.host')).ok, true);
  assert.equal(fixture.calls(), 1);
});

test('host authorization exceptions and missing descriptions return structured failures', async () => {
  const fixture = hostFixture('external-write');
  const sam = makeClient({
    capabilityAdapter: fixture.adapter,
    authorizeCapability: async () => { throw Object.assign(new Error('Policy unavailable'), { code: 'fixture_policy_unavailable' }); },
  });
  const failed = await sam.invoke('fixture.host');
  assert.equal(failed.ok, false);
  assert.equal(failed.error.code, 'fixture_policy_unavailable');
  assert.equal(failed.receipt.status, 'failed');
  assert.equal(fixture.calls(), 0);
  const missing = makeClient({ capabilityAdapter: { ...fixture.adapter, describe: () => undefined } });
  assert.equal((await missing.invoke('fixture.host')).error.code, 'sam_host_contract_missing');
  assert.equal(fixture.calls(), 0);
});

test('host cancellation is checked before dispatch, including after asynchronous authorization', async () => {
  const fixture = hostFixture('filesystem-write');
  const controller = new AbortController();
  const sam = makeClient({
    capabilityAdapter: fixture.adapter,
    authorizeCapability: async () => { controller.abort(); return true; },
  });
  const cancelled = await sam.invoke('fixture.host', {}, { signal: controller.signal });
  assert.equal(cancelled.error.code, 'sam_operation_cancelled');
  assert.equal(cancelled.receipt.status, 'cancelled');
  assert.equal(fixture.calls(), 0);
});

test('host dispatch cannot silently satisfy a different requested lane', async () => {
  const fixture = hostFixture();
  const sam = makeClient({ capabilityAdapter: fixture.adapter });
  const failed = await sam.invoke('fixture.host', {}, { lane: 'remote' });
  assert.equal(failed.error.code, 'sam_execution_lane_unavailable');
  const conflict = await sam.invoke('fixture.host', {}, { lane: 'local', execution: { lane: 'remote' } });
  assert.equal(conflict.error.code, 'sam_execution_lane_conflict');
  assert.equal(fixture.calls(), 0);
});

test('host execution receipts pass through the kernel persistence hook', async () => {
  const fixture = hostFixture();
  const receipts = [];
  const os = createSamOS({ persistReceipt: async (result, context) => receipts.push({ result, context }) });
  const sam = makeClient({ os, capabilityAdapter: fixture.adapter });
  const result = await sam.invoke('fixture.host');
  assert.equal(result.ok, true);
  assert.equal(receipts.length, 1);
  assert.equal(receipts[0].result.receipt.id, result.receipt.id);
  assert.equal(receipts[0].context.operation.id, 'fixture.host');
});

test('readiness reports authorization requirements without inventing approval decisions', async () => {
  const sam = makeClient();
  const status = await sam.status('terminal.exec');
  assert.equal(status.authorized, null);
  assert.equal(status.authorization_required, true);
  assert.equal(status.approval_state, 'not_evaluated');
  assert.equal(status.readiness, 'available');
  assert.equal(status.ready, false);
  assert.deepEqual(status.bound_lanes, ['local']);
  const fixture = hostFixture('none', { risk: 'write' });
  const host = makeClient({ capabilityAdapter: fixture.adapter });
  assert.equal((await host.invoke('fixture.host')).error.code, 'sam_host_approval_required');
  assert.equal(fixture.calls(), 0);
});

test('current host readiness cannot be overwritten by historical success', async () => {
  const fixture = hostFixture();
  let readiness = 'available';
  const adapter = {
    ...fixture.adapter,
    canInvoke: id => id === 'capability.status' || fixture.adapter.canInvoke(id),
    async invoke(id, input) {
      if (id === 'capability.status') return { result: {
        id: input.id, readiness,
        ...(readiness === 'available' ? {} : { reason: 'fixture_disconnected', next: 'Reconnect the fixture' }),
      } };
      return fixture.adapter.invoke(id, input);
    },
  };
  const sam = makeClient({ capabilityAdapter: adapter });
  assert.equal((await sam.invoke('fixture.host')).ok, true);
  assert.equal((await sam.status('fixture.host')).ready, true);
  readiness = 'needs_setup';
  const status = await sam.status('fixture.host');
  assert.equal(status.verified, true);
  assert.equal(status.available, false);
  assert.equal(status.ready, false);
  assert.equal(status.readiness, 'needs_setup');
  assert.equal(status.reason, 'fixture_disconnected');
  assert.equal(status.next, 'Reconnect the fixture');
});

test('failed current host probe does not reuse success as current readiness', async () => {
  const fixture = hostFixture();
  const adapter = {
    ...fixture.adapter,
    canInvoke: id => id === 'capability.status' || fixture.adapter.canInvoke(id),
    async invoke(id, input) {
      if (id === 'capability.status') throw new Error('fixture unavailable');
      return fixture.adapter.invoke(id, input);
    },
  };
  const sam = makeClient({ capabilityAdapter: adapter });
  assert.equal((await sam.invoke('fixture.host')).ok, true);
  const status = await sam.status('fixture.host');
  assert.equal(status.verified, true);
  assert.equal(status.available, false);
  assert.equal(status.ready, false);
  assert.equal(status.readiness, 'unverified');
  assert.equal(status.reason, 'capability_status_probe_failed');
});

// ---- Canonical filesystem invocation: real temp-dir fixture behind a runtime client ----
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRuntimeClient, createRuntimeFilesystemAdapter, RUNTIME_FILESYSTEM_OPERATIONS } from '../../packages/runtime-protocol/src/index.js';

function fsFixture({ operations = ['list', 'read', 'stat', 'write', 'remove'], accountId = 'acct_fs', connectionId = 'conn_fs' } = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'samos-fs-'));
  const hits = [];
  // In-process daemon double that really touches the temp root and refuses escapes.
  const fetchImpl = async (url, init = {}) => {
    const u = new URL(url);
    const body = init.body ? JSON.parse(init.body) : {};
    const rel = u.searchParams.get('path') ?? body.path ?? '.';
    const abs = path.resolve(root, rel);
    hits.push(`${init.method} ${u.pathname}`);
    const reply = (status, data) => ({ ok: status < 400, status, json: async () => data });
    if (abs !== root && !abs.startsWith(root + path.sep)) {
      return reply(403, { ok: false, error: { code: 'path_outside_scope', message: 'outside confinement' } });
    }
    if (u.pathname === '/v1/fs/write') {
      if (fs.existsSync(abs) && body.overwrite === false) return reply(409, { ok: false, error: { code: 'exists', message: 'exists' } });
      fs.writeFileSync(abs, body.content ?? '');
      return reply(200, { ok: true, path: rel, bytes: Buffer.byteLength(body.content ?? '') });
    }
    if (u.pathname === '/v1/fs/read') return reply(200, { ok: true, path: rel, content: fs.readFileSync(abs, 'utf8') });
    if (u.pathname === '/v1/fs/remove') { fs.rmSync(abs); return reply(200, { ok: true, path: rel }); }
    if (u.pathname === '/v1/fs/stat') return reply(200, { ok: true, path: rel, size: fs.statSync(abs).size });
    if (u.pathname === '/v1/fs/list') return reply(200, { ok: true, entries: fs.readdirSync(abs) });
    return reply(404, { ok: false, error: { code: 'not_found', message: u.pathname } });
  };
  const connection = {
    id: connectionId, account_id: accountId, name: 'fixture', runtime_adapter: 'agentsamd',
    execution_lane: 'local', substrate: 'host', auth_mode: 'none', transport: 'direct_https', status: 'ready', health_status: 'healthy', is_active: 1, endpoint_url: 'http://daemon.fixture',
    filesystem_capabilities: { schema: 'agentsam.machine-fs.v1', operations },
  };
  const runtimeClient = createRuntimeClient({ connectionStore: async () => [connection], fetch: fetchImpl });
  const adapter = createRuntimeFilesystemAdapter({ runtimeClient, accountId, connectionId });
  return { root, hits, adapter, cleanup: () => fs.rmSync(root, { recursive: true, force: true }) };
}

test('filesystem: all 13 canonical IDs are bound with explicit contracts; projection == sam.invoke', async () => {
  const f = fsFixture();
  try {
    const sam = makeClient({ capabilityAdapter: f.adapter, authorizeCapability: async () => true });
    assert.equal(RUNTIME_FILESYSTEM_OPERATIONS.length, 13);
    for (const id of RUNTIME_FILESYSTEM_OPERATIONS) {
      assert.equal(f.adapter.canInvoke(id), true, id);
      assert.equal(typeof sam.filesystem[id.slice('filesystem.'.length)], 'function', id);
    }
    fs.writeFileSync(path.join(f.root, 'a.txt'), 'hello');
    const direct = await sam.invoke('filesystem.read', { path: 'a.txt' });
    const projected = await sam.filesystem.read({ path: 'a.txt' });
    assert.equal(direct.ok, true);
    assert.equal(projected.ok, true);
    assert.deepEqual(projected.data, direct.data);
    assert.equal(projected.data.content, 'hello');
    assert.equal(projected.operation, direct.operation);
  } finally { f.cleanup(); }
});

test('filesystem: write is denied without trusted host authority and request approval cannot replace it', async () => {
  const f = fsFixture();
  try {
    const sam = makeClient({ capabilityAdapter: f.adapter });
    const denied = await sam.filesystem.write({ path: 'x.txt', content: 'no' }, { authorizeCapability: async () => true });
    assert.equal(denied.ok, false);
    assert.equal(denied.error.code, 'sam_host_approval_required');
    assert.equal(fs.existsSync(path.join(f.root, 'x.txt')), false);
    assert.equal(f.hits.length, 0);
    const trusted = makeClient({ capabilityAdapter: f.adapter, authorizeCapability: async () => true });
    const ok = await trusted.filesystem.write({ path: 'x.txt', content: 'yes' });
    assert.equal(ok.ok, true);
    assert.equal(fs.readFileSync(path.join(f.root, 'x.txt'), 'utf8'), 'yes');
    const removed = await trusted.filesystem.remove({ path: 'x.txt' });
    assert.equal(removed.ok, true);
    assert.equal(fs.existsSync(path.join(f.root, 'x.txt')), false);
  } finally { f.cleanup(); }
});

test('filesystem: requests cannot supply authority; confinement escapes and unsupported ops fail with stable codes', async () => {
  const f = fsFixture({ operations: ['list', 'read'] });
  try {
    const sam = makeClient({ capabilityAdapter: f.adapter, authorizeCapability: async () => true });
    for (const field of ['account_id', 'connection_id', 'runtime_adapter', 'confinement', 'root']) {
      const r = await sam.filesystem.list({ path: '.', [field]: 'other' });
      assert.equal(r.error.code, 'filesystem_input_authority_forbidden', field);
    }
    assert.equal(f.hits.length, 0);
    const escape = await sam.filesystem.read({ path: '../outside.txt' });
    assert.equal(escape.ok, false);
    assert.equal(escape.error.code, 'path_outside_scope');
    const unsupported = await sam.filesystem.write({ path: 'w.txt', content: 'x' });
    assert.equal(unsupported.ok, false);
    assert.equal(unsupported.error.code, 'runtime_operation_unsupported');
    assert.equal(fs.existsSync(path.join(f.root, 'w.txt')), false);
  } finally { f.cleanup(); }
});

test('filesystem: an explicit connection is never silently replaced and cancellation stops dispatch', async () => {
  const f = fsFixture({ connectionId: 'conn_a' });
  try {
    const other = createRuntimeFilesystemAdapter({
      runtimeClient: createRuntimeClient({ connectionStore: async () => [], fetch: async () => { throw new Error('unreachable'); } }),
      accountId: 'acct_fs', connectionId: 'conn_missing',
    });
    const sam = makeClient({ capabilityAdapter: other, authorizeCapability: async () => true });
    const missing = await sam.filesystem.list({ path: '.' });
    assert.equal(missing.ok, false);
    assert.equal(f.hits.length, 0);
    const live = makeClient({ capabilityAdapter: f.adapter, authorizeCapability: async () => true });
    const ac = new AbortController(); ac.abort();
    const cancelled = await live.filesystem.list({ path: '.' }, { signal: ac.signal });
    assert.equal(cancelled.ok, false);
    assert.equal(cancelled.error.code, 'sam_operation_cancelled');
    assert.equal(f.hits.length, 0);
  } finally { f.cleanup(); }
});
