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
    async get(key) {
      const item = objects.get(key);
      return item ? { body: new Blob([item.bytes]).stream(), size: item.bytes.length, httpMetadata: item.options.httpMetadata } : null;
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
          assert.equal(input.args.encoding, 'base64');
          assert.deepEqual(new Uint8Array(Buffer.from(input.args.content, 'base64')), original);
          if (!authorized) return { ok: false, error: 'approval_required', approval_id: 'appr_1' };
          assert.equal(input.approvalId, 'appr_1');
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
