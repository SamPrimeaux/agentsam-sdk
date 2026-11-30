import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { webcrypto as crypto } from 'node:crypto';
import {
  createNotificationOutboxStore, createPushChannel, sendWebPush, generateVapidKeys, vapidPublicKey,
} from '../src/index.js';
import { b64uDecode, b64uEncode } from '../src/push.js';

const cat = (...p) => { const o = new Uint8Array(p.reduce((n, x) => n + x.length, 0)); let a = 0; for (const x of p) { o.set(x, a); a += x.length; } return o; };

// A browser, played by the test: owns the subscription keys and decrypts per RFC 8291 section 3.4,
// written independently of the sender so a shared mistake cannot hide.
async function makeDevice(endpoint = 'https://push.example.test/send/abc') {
  const pair = await crypto.subtle.generateKey({ name: 'ECDH', namedCurve: 'P-256' }, true, ['deriveBits']);
  const auth = crypto.getRandomValues(new Uint8Array(16));
  const p256dh = new Uint8Array(await crypto.subtle.exportKey('raw', pair.publicKey));
  const subscription = { endpoint, keys: { p256dh: b64uEncode(p256dh), auth: b64uEncode(auth) } };
  async function decrypt(body) {
    const salt = body.slice(0, 16);
    assert.equal(new DataView(body.buffer, body.byteOffset).getUint32(16), 4096);
    const idlen = body[20];
    const asPublic = body.slice(21, 21 + idlen);
    const cipher = body.slice(21 + idlen);
    const asKey = await crypto.subtle.importKey('raw', asPublic, { name: 'ECDH', namedCurve: 'P-256' }, false, []);
    const secret = new Uint8Array(await crypto.subtle.deriveBits({ name: 'ECDH', public: asKey }, pair.privateKey, 256));
    const hk = async (s, ikm, info, n) => new Uint8Array(await crypto.subtle.deriveBits({ name: 'HKDF', hash: 'SHA-256', salt: s, info },
      await crypto.subtle.importKey('raw', ikm, 'HKDF', false, ['deriveBits']), n * 8));
    const te = new TextEncoder();
    const prk = await hk(auth, secret, cat(te.encode('WebPush: info\0'), p256dh, asPublic), 32);
    const cek = await hk(salt, prk, te.encode('Content-Encoding: aes128gcm\0'), 16);
    const nonce = await hk(salt, prk, te.encode('Content-Encoding: nonce\0'), 12);
    const plain = new Uint8Array(await crypto.subtle.decrypt({ name: 'AES-GCM', iv: nonce }, await crypto.subtle.importKey('raw', cek, 'AES-GCM', false, ['decrypt']), cipher));
    assert.equal(plain.at(-1), 2, 'single-record delimiter');
    return new TextDecoder().decode(plain.slice(0, -1));
  }
  return { subscription, decrypt };
}

test('payload is decryptable by the device and the VAPID JWT verifies against the public key', async () => {
  const dev = await makeDevice();
  const keys = await generateVapidKeys();
  let captured;
  const res = await sendWebPush({
    subscription: dev.subscription, payload: { title: 'Deploy', body: 'Approve?' },
    vapid: { privateJwk: keys.privateJwk, subject: 'https://studio.example.test' },
    fetchImpl: async (url, init) => { captured = { url, init }; return new Response(null, { status: 201 }); },
    now: () => 1_700_000_000,
  });
  assert.deepEqual(res, { ok: true, status: 201, gone: false });
  assert.deepEqual(JSON.parse(await dev.decrypt(new Uint8Array(captured.init.body))), { title: 'Deploy', body: 'Approve?' });

  const [, jwt, k] = /^vapid t=([^,]+), k=(.+)$/.exec(captured.init.headers.Authorization);
  assert.equal(k, keys.publicKey);
  assert.equal(vapidPublicKey(keys.privateJwk), keys.publicKey);
  const [h, c, s] = jwt.split('.');
  const claims = JSON.parse(new TextDecoder().decode(b64uDecode(c)));
  assert.deepEqual(claims, { aud: 'https://push.example.test', exp: 1_700_000_000 + 43200, sub: 'https://studio.example.test' });
  const pub = await crypto.subtle.importKey('raw', b64uDecode(k), { name: 'ECDSA', namedCurve: 'P-256' }, false, ['verify']);
  assert.equal(await crypto.subtle.verify({ name: 'ECDSA', hash: 'SHA-256' }, pub, b64uDecode(s), new TextEncoder().encode(`${h}.${c}`)), true);
  assert.equal(captured.init.headers['Content-Encoding'], 'aes128gcm');
});

test('rejects non-https endpoints, bad keys and oversized payloads', async () => {
  const dev = await makeDevice();
  const keys = await generateVapidKeys();
  const vapid = { privateJwk: keys.privateJwk, subject: 'https://x.test' };
  await assert.rejects(sendWebPush({ subscription: { ...dev.subscription, endpoint: 'http://insecure.test/x' }, payload: 'x', vapid }), /invalid_subscription/);
  await assert.rejects(sendWebPush({ subscription: { ...dev.subscription, keys: { p256dh: 'AAAA', auth: 'AAAA' } }, payload: 'x', vapid, fetchImpl: async () => new Response() }), /invalid_subscription_keys/);
  await assert.rejects(sendWebPush({ subscription: dev.subscription, payload: 'x'.repeat(4000), vapid, fetchImpl: async () => new Response() }), /payload_too_large/);
  assert.equal((await sendWebPush({ subscription: dev.subscription, payload: 'x', vapid, fetchImpl: async () => { throw new Error('net'); } })).status, 0);
});

function harness() {
  const sqlite = new DatabaseSync(':memory:');
  sqlite.exec(readFileSync(new URL('../../../migrations/runtime/0010_agentsam_notifications.sql', import.meta.url), 'utf8'));
  const db = { prepare: sql => ({ bind: (...a) => { const st = sqlite.prepare(sql); return { run: () => ({ meta: { changes: st.run(...a).changes } }), first: () => st.get(...a) || null, all: () => ({ results: st.all(...a) }) }; } }) };
  return { sqlite, outbox: createNotificationOutboxStore(db) };
}

test('channel delivers to every device, drops dead ones, and records the outcome in the outbox', async () => {
  const { sqlite, outbox } = harness();
  const [a, b, dead] = [await makeDevice('https://push.example.test/a'), await makeDevice('https://push.example.test/b'), await makeDevice('https://push.example.test/dead')];
  let devices = [a.subscription, b.subscription, dead.subscription];
  const removed = [];
  const keys = await generateVapidKeys();
  const channel = createPushChannel({
    outbox,
    subscriptions: { list: async () => devices, remove: async ({ endpoint }) => { removed.push(endpoint); devices = devices.filter(d => d.endpoint !== endpoint); } },
    getVapid: () => ({ privateJwk: keys.privateJwk, subject: 'https://x.test' }),
    authorize: ({ context }) => context.accountId === 'acct-1',
    fetchImpl: async url => new Response(null, { status: url.endsWith('/dead') ? 410 : 201 }),
  });
  const out = await channel.send({ context: { accountId: 'acct-1' }, title: 'Hi', body: 'Hello' });
  assert.deepEqual({ ok: out.ok, delivered: out.delivered, failed: out.failed }, { ok: true, delivered: 2, failed: 1 });
  assert.deepEqual(removed, ['https://push.example.test/dead']);
  const row = sqlite.prepare('SELECT channel, status, attempts, to_address FROM notification_outbox WHERE id=?').get(out.outboxId);
  assert.deepEqual({ ...row }, { channel: 'push', status: 'sent', attempts: 1, to_address: 'devices' });
  await assert.rejects(channel.send({ context: { accountId: 'other' }, body: 'x' }), /push_not_authorized/);
});

test('no devices and missing VAPID are recorded as failures, not thrown', async () => {
  const { sqlite, outbox } = harness();
  const mk = (list, getVapid) => createPushChannel({ outbox, subscriptions: { list: async () => list, remove: async () => {} }, getVapid, authorize: () => true, fetchImpl: async () => new Response(null, { status: 201 }) });
  const none = await mk([], () => ({})).send({ context: { accountId: 'a' }, body: 'x' });
  assert.equal(none.error, 'no_devices');
  const dev = await makeDevice();
  const noKey = await mk([dev.subscription], () => { throw new Error('missing'); }).send({ context: { accountId: 'a' }, body: 'x' });
  assert.equal(noKey.error, 'vapid_not_configured');
  const rows = sqlite.prepare("SELECT status, last_error FROM notification_outbox ORDER BY created_at, rowid").all().map(r => ({ ...r }));
  assert.deepEqual(rows, [{ status: 'failed', last_error: 'no_devices' }, { status: 'failed', last_error: 'vapid_not_configured' }]);
});
