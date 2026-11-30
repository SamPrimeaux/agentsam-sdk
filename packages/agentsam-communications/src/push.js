/**
 * Portable Web Push (RFC 8030 + RFC 8291 aes128gcm + RFC 8292 VAPID) on WebCrypto,
 * so it runs unchanged on Workers, Node 20+, Deno and Bun. Device endpoints are
 * supplied by the host (the protocol keeps them on agentsam_hook, handler_type
 * web_push); delivery receipts ride the existing notification_outbox.
 */

const CHANNEL = 'push';
const enc = new TextEncoder();
const subtle = () => globalThis.crypto.subtle;

export function b64uEncode(bytes) {
  let s = '';
  for (const b of bytes) s += String.fromCharCode(b);
  return btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}
export function b64uDecode(text) {
  const pad = '='.repeat((4 - (text.length % 4)) % 4);
  const bin = atob((text + pad).replace(/-/g, '+').replace(/_/g, '/'));
  return Uint8Array.from(bin, c => c.charCodeAt(0));
}
const concat = (...parts) => {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let at = 0;
  for (const p of parts) { out.set(p, at); at += p.length; }
  return out;
};

/** Create a VAPID key pair. Store `privateJwk` as a secret; `publicKey` is safe to serve. */
export async function generateVapidKeys() {
  const pair = await subtle().generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign', 'verify']);
  const privateJwk = await subtle().exportKey('jwk', pair.privateKey);
  const raw = new Uint8Array(await subtle().exportKey('raw', pair.publicKey));
  return { publicKey: b64uEncode(raw), privateJwk };
}

/** Derive the public application-server key (what browsers pass to subscribe()). */
export function vapidPublicKey(privateJwk) {
  if (!privateJwk?.x || !privateJwk?.y) throw new TypeError('invalid_vapid_key');
  return b64uEncode(concat(Uint8Array.of(4), b64uDecode(privateJwk.x), b64uDecode(privateJwk.y)));
}

async function vapidHeader({ privateJwk, subject, audience, now }) {
  const header = b64uEncode(enc.encode(JSON.stringify({ typ: 'JWT', alg: 'ES256' })));
  const claims = b64uEncode(enc.encode(JSON.stringify({ aud: audience, exp: now + 12 * 3600, sub: subject })));
  const key = await subtle().importKey('jwk', privateJwk, { name: 'ECDSA', namedCurve: 'P-256' }, false, ['sign']);
  const sig = new Uint8Array(await subtle().sign({ name: 'ECDSA', hash: 'SHA-256' }, key, enc.encode(`${header}.${claims}`)));
  return `vapid t=${header}.${claims}.${b64uEncode(sig)}, k=${vapidPublicKey(privateJwk)}`;
}

async function hkdf(salt, ikm, info, length) {
  const key = await subtle().importKey('raw', ikm, 'HKDF', false, ['deriveBits']);
  return new Uint8Array(await subtle().deriveBits({ name: 'HKDF', hash: 'SHA-256', salt, info }, key, length * 8));
}

/** RFC 8291 aes128gcm encryption of one payload for one subscription. */
export async function encryptPayload({ subscription, payload }) {
  const uaPublic = b64uDecode(subscription.keys.p256dh);
  const authSecret = b64uDecode(subscription.keys.auth);
  if (uaPublic.length !== 65 || authSecret.length !== 16) throw new TypeError('invalid_subscription_keys');
  const ephemeral = await subtle().generateKey({ name: 'ECDH', namedCurve: 'P-256' }, true, ['deriveBits']);
  const asPublic = new Uint8Array(await subtle().exportKey('raw', ephemeral.publicKey));
  const uaKey = await subtle().importKey('raw', uaPublic, { name: 'ECDH', namedCurve: 'P-256' }, false, []);
  const shared = new Uint8Array(await subtle().deriveBits({ name: 'ECDH', public: uaKey }, ephemeral.privateKey, 256));
  const prk = await hkdf(authSecret, shared, concat(enc.encode('WebPush: info\0'), uaPublic, asPublic), 32);
  const salt = globalThis.crypto.getRandomValues(new Uint8Array(16));
  const cek = await hkdf(salt, prk, enc.encode('Content-Encoding: aes128gcm\0'), 16);
  const nonce = await hkdf(salt, prk, enc.encode('Content-Encoding: nonce\0'), 12);
  const body = enc.encode(typeof payload === 'string' ? payload : JSON.stringify(payload));
  if (body.length > 3990) throw new RangeError('payload_too_large');
  const aes = await subtle().importKey('raw', cek, 'AES-GCM', false, ['encrypt']);
  const cipher = new Uint8Array(await subtle().encrypt({ name: 'AES-GCM', iv: nonce }, aes, concat(body, Uint8Array.of(2))));
  const header = concat(salt, Uint8Array.of(0, 0, 16, 0), Uint8Array.of(asPublic.length), asPublic);
  return concat(header, cipher);
}

/**
 * Deliver one push. `gone` is true when the push service says the device is
 * permanently unsubscribed (404/410) so the host can delete it.
 */
export async function sendWebPush({ subscription, payload, vapid, ttl = 86400, urgency = 'normal',
  fetchImpl = fetch, now = () => Math.floor(Date.now() / 1000) }) {
  if (!subscription?.endpoint || !/^https:\/\//.test(subscription.endpoint)) throw new TypeError('invalid_subscription');
  const audience = new URL(subscription.endpoint).origin;
  const body = await encryptPayload({ subscription, payload });
  let res;
  try {
    res = await fetchImpl(subscription.endpoint, {
      method: 'POST',
      headers: {
        Authorization: await vapidHeader({ privateJwk: vapid.privateJwk, subject: vapid.subject, audience, now: now() }),
        'Content-Encoding': 'aes128gcm', 'Content-Type': 'application/octet-stream',
        TTL: String(ttl), Urgency: urgency,
      },
      body,
    });
  } catch { return { ok: false, status: 0, gone: false }; }
  return { ok: res.status === 201 || res.status === 200 || res.status === 202, status: res.status, gone: res.status === 404 || res.status === 410 };
}

/**
 * @param {{
 *   outbox: ReturnType<import('./outbox.js').createNotificationOutboxStore>,
 *   subscriptions: { list(a:{accountId:string}): Promise<object[]>, remove(a:{accountId:string, endpoint:string}): Promise<void> },
 *   getVapid: () => ({privateJwk:object, subject:string}) | Promise<{privateJwk:object, subject:string}>,
 *   authorize: (a:{context:object, action:string}) => boolean|Promise<boolean>,
 *   fetchImpl?: typeof fetch,
 * }} deps
 */
export function createPushChannel({ outbox, subscriptions, getVapid, authorize, fetchImpl = fetch } = {}) {
  if (!outbox?.enqueueChannel || !subscriptions?.list || !subscriptions?.remove) throw new TypeError('push_dependencies_required');
  if (typeof getVapid !== 'function' || typeof authorize !== 'function') throw new TypeError('push_dependencies_required');
  return Object.freeze({
    async send({ context, title, body, url = '/', urgency = 'normal', purpose = 'push.send', sourceId = null }) {
      const accountId = context?.accountId;
      if (!accountId) throw new TypeError('account_required');
      if ((await authorize({ context, action: 'push.send' })) !== true) throw new Error('push_not_authorized');
      const text = String(body || '').trim();
      if (!text) throw new TypeError('text_required');
      const message = { title: String(title || '').slice(0, 120) || 'Notification', body: text.slice(0, 1000), url };
      const outboxId = await outbox.enqueueChannel({
        channel: CHANNEL, accountId, to: 'devices', subject: message.title, body: message.body,
        payload: { kind: 'push', url }, sourceId, eventType: purpose, createdBy: context.actorId || 'system',
      });
      await outbox.start({ id: outboxId, accountId, channel: CHANNEL });
      const devices = await subscriptions.list({ accountId });
      if (!devices.length) {
        await outbox.complete({ id: outboxId, accountId, ok: false, errorCode: 'no_devices', channel: CHANNEL });
        return { ok: false, error: 'no_devices', outboxId, delivered: 0 };
      }
      let vapid;
      try { vapid = await getVapid(); } catch {
        await outbox.complete({ id: outboxId, accountId, ok: false, errorCode: 'vapid_not_configured', channel: CHANNEL });
        return { ok: false, error: 'vapid_not_configured', outboxId, delivered: 0 };
      }
      let delivered = 0, failed = 0;
      for (const device of devices) {
        const r = await sendWebPush({ subscription: device, payload: message, vapid, urgency, fetchImpl });
        if (r.ok) delivered++; else failed++;
        if (r.gone) await subscriptions.remove({ accountId, endpoint: device.endpoint });
      }
      await outbox.complete({ id: outboxId, accountId, ok: delivered > 0, errorCode: delivered ? null : 'delivery_failed', channel: CHANNEL });
      return { ok: delivered > 0, outboxId, delivered, failed };
    },
  });
}
