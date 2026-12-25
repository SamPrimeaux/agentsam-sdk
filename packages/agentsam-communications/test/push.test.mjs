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

const vapidFor = async () => ({ privateJwk: (await generateVapidKeys()).privateJwk, subject: 'https://x.test' });

test('Topic, Urgency and TTL reach the push service; a tag becomes a stable 32-char topic', async () => {
  const { pushTopic } = await import('../src/push.js');
  const dev = await makeDevice();
  const seen = [];
  const send = (extra) => sendWebPush({ subscription: dev.subscription, payload: 'x', vapid: undefined, ...extra });
  const vapid = await vapidFor();
  const fetchImpl = async (_url, init) => { seen.push(init.headers); return new Response(null, { status: 201 }); };
  await send({ vapid, fetchImpl, urgency: 'high', ttl: 600, topic: await pushTopic('acct:approval_needed:r1') });
  assert.equal(seen[0].Urgency, 'high');
  assert.equal(seen[0].TTL, '600');
  assert.match(seen[0].Topic, /^[A-Za-z0-9_-]{32}$/);
  assert.equal(seen[0].Topic, await pushTopic('acct:approval_needed:r1'), 'deterministic');
  assert.notEqual(seen[0].Topic, await pushTopic('acct:approval_needed:r2'));
  await send({ vapid, fetchImpl });
  assert.equal(seen[1].Topic, undefined, 'no tag, no topic');
  await send({ vapid, fetchImpl, ttl: 99_999_999 });
  assert.equal(seen[2].TTL, '2419200', 'TTL is capped at the 28-day RFC 8030 ceiling');
  await assert.rejects(send({ vapid, fetchImpl, urgency: 'urgent' }), /invalid_urgency/);
  await assert.rejects(send({ vapid, fetchImpl, topic: 'has spaces!' }), /invalid_topic/);
});

test('one retry on a transient failure, none on a permanent one, and Retry-After is reported', async () => {
  const dev = await makeDevice();
  const vapid = await vapidFor();
  const run = async (statuses, headers = {}) => {
    let calls = 0;
    const out = await sendWebPush({
      subscription: dev.subscription, payload: 'x', vapid, sleep: async () => {},
      fetchImpl: async () => new Response(null, { status: statuses[Math.min(calls++, statuses.length - 1)], headers }),
    });
    return { out, calls };
  };
  assert.deepEqual(await run([503, 201]), { out: { ok: true, status: 201, gone: false }, calls: 2 });
  assert.equal((await run([503, 503])).calls, 2, 'retries once, not forever');
  assert.deepEqual(await run([410]), { out: { ok: false, status: 410, gone: true }, calls: 1 });
  assert.equal((await run([400])).calls, 1, 'a bad request is not retried');
  assert.equal((await run([429, 429], { 'retry-after': '30' })).out.retryAfter, 30);
});

test('a hung push service times out instead of stalling delivery', async () => {
  const dev = await makeDevice();
  const out = await sendWebPush({
    subscription: dev.subscription, payload: 'x', vapid: await vapidFor(), timeoutMs: 20, sleep: async () => {},
    fetchImpl: (_url, { signal }) => new Promise((_, reject) => signal.addEventListener('abort', () => reject(new Error('aborted')))),
  });
  assert.deepEqual(out, { ok: false, status: 0, gone: false });
});

test('fan-out is parallel: a slow device does not delay the others, and receipts are per device', async () => {
  const { outbox } = harness();
  const [fast1, slow, fast2] = [await makeDevice('https://push.example.test/f1'), await makeDevice('https://push.example.test/slow'), await makeDevice('https://push.example.test/f2')];
  const vapid = await vapidFor();
  const order = [];
  const channel = createPushChannel({
    outbox,
    subscriptions: { list: async () => [fast1.subscription, slow.subscription, fast2.subscription], remove: async () => {} },
    getVapid: () => vapid, authorize: () => true,
    fetchImpl: async (url, init) => {
      if (url.endsWith('/slow')) await new Promise((r) => setTimeout(r, 120));
      order.push(url.split('/').pop());
      assert.equal(init.headers.Urgency, 'high');
      assert.equal(init.headers.TTL, '3600');
      return new Response(null, { status: url.endsWith('/f2') ? 500 : 201 });
    },
  });
  const started = Date.now();
  const out = await channel.send({ context: { accountId: 'a' }, title: 'T', body: 'B', urgency: 'high', ttl: 3600, tag: 'approval_needed:r1', sticky: true });
  assert.equal(order[0] !== 'slow', true, 'fast devices finish before the slow one');
  assert.equal(out.delivered, 2);
  assert.equal(out.failed, 1);
  assert.deepEqual(out.receipts.map((r) => r.status), [201, 201, 500]);
  assert.ok(Date.now() - started < 1500);
});

test('the pushed message carries tag/sticky/resolved and rejects a bad urgency before anything is queued', async () => {
  const { sqlite, outbox } = harness();
  const dev = await makeDevice();
  const vapid = await vapidFor();
  let body;
  const channel = createPushChannel({
    outbox, subscriptions: { list: async () => [dev.subscription], remove: async () => {} },
    getVapid: () => vapid, authorize: () => true,
    fetchImpl: async (_u, init) => { body = new Uint8Array(init.body); return new Response(null, { status: 201 }); },
  });
  await channel.send({ context: { accountId: 'a' }, title: 'Approved', body: 'Deploy approved', tag: 'approval_needed:r1', resolved: true });
  assert.deepEqual(JSON.parse(await dev.decrypt(body)), { title: 'Approved', body: 'Deploy approved', url: '/', tag: 'approval_needed:r1', resolved: true });
  await assert.rejects(channel.send({ context: { accountId: 'a' }, body: 'x', urgency: 'nope' }), /invalid_urgency/);
  assert.equal(sqlite.prepare('SELECT COUNT(*) n FROM notification_outbox').get().n, 1, 'nothing queued for the rejected call');
});
