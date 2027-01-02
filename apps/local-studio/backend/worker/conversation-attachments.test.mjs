import assert from 'node:assert/strict';
import test from 'node:test';
import { createHash } from 'node:crypto';
import { createSqliteD1 } from './work-sqlite-d1.js';
import { handleProjectContextRequest, isProjectContextRequest } from './work-project-context.js';
import { runChatMachineTool } from './chat-machine-tools.js';

const account = 'acct_owner';
const original = Uint8Array.from([71, 73, 70, 56, 57, 97, 0, 255, 12, 128, 0, 1]);
const hash = createHash('sha256').update(original).digest('hex');
function harness() {
  const DB = createSqliteD1();
  const objects = new Map();
  const ARTIFACTS = {
    async put(key, bytes, options) { objects.set(key, { bytes: new Uint8Array(bytes), options }); return { etag: 'test' }; },
    async head(key) {
      const item = objects.get(key);
      return item ? { size: item.bytes.length, etag: item.etag || 'test', httpEtag: '"' + (item.etag || 'test') + '"', httpMetadata: item.options.httpMetadata } : null;
    },
    async get(key, options = {}) {
      const item = objects.get(key);
      if (!item) return null;
      const metadata = await this.head(key);
      if (options.onlyIf?.etagMatches && options.onlyIf.etagMatches !== metadata.etag) return metadata;
      const range = options.range;
      const bytes = range ? item.bytes.subarray(range.offset, range.offset + range.length) : item.bytes;
      return { ...metadata, ...(range ? { range } : {}), body: new Blob([bytes]).stream() };
    },
    async delete(key) { objects.delete(key); },
  };
  return { env: { DB, ARTIFACTS }, objects };
}
async function upload(env, accountId = account) {
  const form = new FormData();
  form.append('files', new File([original], 'geaux.gif', { type: 'image/gif' }));
  const response = await handleProjectContextRequest(new Request('https://studio.test/api/work/attachments', { method: 'POST', body: form }), env, 'actor', accountId);
  assert.equal(response.status, 201);
  return (await response.json()).files[0];
}
test('conversation originals survive device changes and are isolated by account', async () => {
  const { env, objects } = harness();
  try {
    assert.ok(isProjectContextRequest('/api/work/attachments'));
    const ref = await upload(env);
    assert.equal(ref.accountId, account);
    assert.equal(ref.lifetime, 'conversation');
    assert.equal(ref.sha256, hash);
    assert.equal(ref.mimeType, 'image/gif');
    const record = await env.DB.prepare('SELECT * FROM agentsam_attachments WHERE id=?').bind(ref.id).first();
    assert.equal(record.project_id, null);
    assert.equal(record.account_id, account);
    assert.equal(JSON.parse(record.metadata_json).asset.hashes.sha256, hash);
    assert.ok(objects.has(record.r2_key));
    const read = () => new Request('https://studio.test/api/work/attachments/' + ref.id + '/file');
    const response = await handleProjectContextRequest(read(), env, 'actor', account);
    assert.equal(response.headers.get('x-agentsam-attachment-sha256'), hash);
    assert.deepEqual(new Uint8Array(await response.arrayBuffer()), original);
    assert.equal((await handleProjectContextRequest(read(), env, 'another', 'acct_other')).status, 404);
    objects.delete(record.r2_key);
    assert.equal((await handleProjectContextRequest(read(), env, 'actor', account)).status, 404);
  } finally { env.DB.close(); }
});

test('failed D1 registration cleans private uploaded object', async () => {
  const { env, objects } = harness();
  try {
    env.DB.batch = async () => { throw new Error('DB unavailable'); };
    const form = new FormData();
    form.append('files', new File([original], 'file.gif', { type: 'image/gif' }));
    const response = await handleProjectContextRequest(new Request('https://studio.test/api/work/attachments', { method: 'POST', body: form }), env, 'actor', account);
    assert.equal(response.status, 500);
    assert.equal(objects.size, 0);
  } finally { env.DB.close(); }
});

test('materialization requests the exact original via the registered filesystem operation and verifies receipt on all three lanes', async () => {
  const { env } = harness();
  try {
    const ref = await upload(env);
    for (const lane of ['local','remote','sandbox']) {
      let authorized = false;
      let calls = 0;
      const deps = {
        makeRuntime: () => ({ async select({ accountId, connectionId, operation }) {
          assert.equal(accountId, account); assert.equal(connectionId, 'conn_'+lane);
          assert.equal(operation, 'filesystem.write'); return { id: connectionId, execution_lane: lane };
        } }),
        makeBinding: () => ({ async execute(input) {
          calls++;
          assert.equal(input.toolKey, 'agentsam.rc.fs.write');
          assert.equal(input.accountId, account);
          assert.equal(input.args.overwrite, false);
          assert.equal(input.args.mode, 0o600);
          assert.equal(input.args.encoding, undefined);
          const descriptor = JSON.parse(input.args.content);
          assert.deepEqual(descriptor, { attachment_id: ref.id, bytes: original.length, sha256: hash, etag: '"test"' });
          assert.equal(input.originalSource.descriptor, input.args.content);
          if (!authorized) return { ok: false, error: 'approval_required', approval_id: 'appr_1' };
          assert.equal(input.approvalId, 'appr_1');
          assert.deepEqual(new Uint8Array(await new Response(await input.originalSource.open()).arrayBuffer()), original);
          return { ok: true, result: { path: '/tmp/geaux.gif', bytes: original.length, sha256: hash } };
        } }),
      };
      const input = { tool: 'machine_attachment_materialize', args: { attachment_id: ref.id, path: '/tmp/geaux.gif', connection_id: 'conn_'+lane } };
      assert.equal((await runChatMachineTool(env, account, input, deps)).approval_id, 'appr_1');
      authorized = true;
      const out = await runChatMachineTool(env, account, { ...input, args: { ...input.args, approval_id: 'appr_1' } }, deps);
      assert.deepEqual(out, { ok: true, connection_id: 'conn_'+lane, path: '/tmp/geaux.gif', sha256: hash, bytes: original.length });
      const denied = await runChatMachineTool(env, account, { ...input, args: { ...input.args, attachment_id: 'ast_missing' } }, deps);
      assert.equal(denied.error, 'attachment_unavailable');
      assert.equal(calls, 2);
      const unverified = await runChatMachineTool(env, account, input, { ...deps, makeBinding: () => ({ execute: async () => ({ok:true,result:{path:'/tmp/geaux.gif',bytes:original.length,sha256:'bad'}}) }) });
      assert.equal(unverified.error, 'attachment_write_integrity_unverified');
    }
  } finally { env.DB.close(); }
});

test('private originals expose metadata and exact resumable ranges without reading whole object', async () => {
  const { env } = harness();
  try {
    const ref = await upload(env);
    const make = (method = 'GET', headers = {}) => new Request('https://studio.test/api/work/attachments/' + ref.id + '/file', { method, headers });
    const handle = (req, owner = account) => handleProjectContextRequest(req, env, 'actor', owner);
    const read = env.ARTIFACTS.get;
    let fullReads = 0;
    env.ARTIFACTS.get = async function(key, opts) { if (!opts?.range) fullReads++; return read.call(this, key, opts); };
    const head = await handle(make('HEAD'));
    assert.equal(head.status, 200);
    assert.equal(head.body, null);
    assert.equal(head.headers.get('content-length'), String(original.length));
    assert.equal(head.headers.get('accept-ranges'), 'bytes');
    assert.equal(head.headers.get('x-agentsam-attachment-sha256'), hash);
    assert.equal(fullReads, 0);
    const first = await handle(make('GET', { range: 'bytes=0-3', 'if-range': head.headers.get('etag') }));
    assert.equal(first.status, 206);
    assert.equal(first.headers.get('content-range'), 'bytes 0-3/12');
    assert.equal(first.headers.get('content-length'), '4');
    const second = await handle(make('GET', { range: 'bytes=4-', 'if-range': head.headers.get('etag') }));
    assert.equal(second.status, 206);
    const restored = Buffer.concat([Buffer.from(await first.arrayBuffer()), Buffer.from(await second.arrayBuffer())]);
    assert.equal(createHash('sha256').update(restored).digest('hex'), hash);
    assert.equal(fullReads, 0);
    const suffix = await handle(make('GET', { range: 'bytes=-2' }));
    assert.deepEqual(new Uint8Array(await suffix.arrayBuffer()), original.slice(-2));
    for (const invalid of ['bytes=12-', 'bytes=5-3', 'bytes=0-1,4-5', 'bytes=-0', 'bytes=9007199254740992-', 'items=0-1']) {
      const result = await handle(make('GET', { range: invalid }));
      assert.equal(result.status, 416, invalid);
      assert.equal(result.headers.get('content-range'), 'bytes */12');
    }
    assert.equal((await handle(make('HEAD'), 'acct_other')).status, 404);
    assert.equal((await handle(make('GET', { range: 'bytes=0-3' }), 'acct_other')).status, 404);
    const stale = await handle(make('GET', { range: 'bytes=4-', 'if-range': '"old-version"' }));
    assert.equal(stale.status, 200);
    assert.deepEqual(new Uint8Array(await stale.arrayBuffer()), original);
    assert.equal(fullReads, 1);
    assert.equal((await handle(make('POST'))).status, 405);
  } finally { env.DB.close(); }
});

test('a storage version change between metadata and range retrieval fails closed', async () => {
  const { env, objects } = harness();
  try {
    const ref = await upload(env);
    const read = env.ARTIFACTS.get;
    env.ARTIFACTS.get = async function(key, opts) {
      objects.get(key).etag = 'changed';
      return read.call(this, key, opts);
    };
    const response = await handleProjectContextRequest(new Request('https://studio.test/api/work/attachments/' + ref.id + '/file', { headers: { range: 'bytes=0-3' } }), env, 'actor', account);
    assert.equal(response.status, 409);
    assert.equal((await response.json()).error, 'attachment_version_or_range_changed');
  } finally { env.DB.close(); }
});
