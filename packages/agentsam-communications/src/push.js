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

const URGENCIES = new Set(['very-low', 'low', 'normal', 'high']);
const MAX_TTL = 2419200; // 28 days, the longest RFC 8030 push services honor
const RETRYABLE = new Set([0, 429, 500, 502, 503, 504]);
const defaultSleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * RFC 8030 section 5.4 Topic: a push service keeps only the newest undelivered
 * message per topic, so an "approved" update replaces a still-queued
 * "approval needed" instead of both arriving later. Topics are at most 32
 * URL-safe base64 characters, so derive one from any tag.
 */
export async function pushTopic(tag) {
  const digest = new Uint8Array(await subtle().digest('SHA-256', enc.encode(String(tag))));
  return b64uEncode(digest).slice(0, 32);
}

/**
 * Deliver one push. `gone` is true when the push service says the device is
 * permanently unsubscribed (404/410) so the host can delete it. Transient
 * failures (network error, timeout, 429, 5xx) get one retry. `topic` collapses
 * undelivered messages; `ttl` is how long the push service may hold it.
 */
export async function sendWebPush({ subscription, payload, vapid, ttl = 86400, urgency = 'normal', topic = null,
  timeoutMs = 8000, sleep = defaultSleep, fetchImpl = fetch, now = () => Math.floor(Date.now() / 1000) }) {
  if (!subscription?.endpoint || !/^https:\/\//.test(subscription.endpoint)) throw new TypeError('invalid_subscription');
  if (!URGENCIES.has(urgency)) throw new TypeError('invalid_urgency');
  if (topic !== null && !/^[A-Za-z0-9_-]{1,32}$/.test(topic)) throw new TypeError('invalid_topic');
  const lifetime = Math.max(0, Math.min(MAX_TTL, Math.trunc(Number(ttl))));
  if (!Number.isFinite(lifetime)) throw new TypeError('invalid_ttl');
  const audience = new URL(subscription.endpoint).origin;
  const body = await encryptPayload({ subscription, payload });
  const attempt = async () => {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      const headers = {
        Authorization: await vapidHeader({ privateJwk: vapid.privateJwk, subject: vapid.subject, audience, now: now() }),
        'Content-Encoding': 'aes128gcm', 'Content-Type': 'application/octet-stream',
        TTL: String(lifetime), Urgency: urgency,
      };
      if (topic) headers.Topic = topic;
      return await fetchImpl(subscription.endpoint, { method: 'POST', headers, body, signal: controller.signal });
    } catch { return null; } finally { clearTimeout(timer); }
  };
  let res = await attempt();
  if (RETRYABLE.has(res ? res.status : 0)) {
    const hinted = Number(res?.headers?.get?.('retry-after'));
    await sleep(Number.isFinite(hinted) && hinted > 0 ? Math.min(hinted, 2) * 1000 : 300);
    res = (await attempt()) || res;
  }
  if (!res) return { ok: false, status: 0, gone: false };
  const out = { ok: res.status === 201 || res.status === 200 || res.status === 202, status: res.status, gone: res.status === 404 || res.status === 410 };
  const retryAfter = Number(res.headers?.get?.('retry-after'));
  if (!out.ok && Number.isFinite(retryAfter) && retryAfter > 0) out.retryAfter = retryAfter;
  return out;
}

/**
 * Per-event delivery profile. Approvals and failures are time-critical and go
 * out at high urgency (wakes a sleeping phone); they expire with the decision
 * they ask for. Completions are normal; chatter is low and may be dropped by
 * the OS to save battery.
 */
export const PUSH_PROFILES = Object.freeze({
  approval: Object.freeze({ urgency: 'high', ttl: 3600, sticky: true }),
  alert: Object.freeze({ urgency: 'high', ttl: 3600, sticky: false }),
  normal: Object.freeze({ urgency: 'normal', ttl: 14400, sticky: false }),
  low: Object.freeze({ urgency: 'low', ttl: 3600, sticky: false }),
});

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
    async send({ context, title, body, url = '/', urgency = 'normal', ttl, tag = null, sticky = false, resolved = false,
      purpose = 'push.send', sourceId = null }) {
      const accountId = context?.accountId;
      if (!accountId) throw new TypeError('account_required');
      if ((await authorize({ context, action: 'push.send' })) !== true) throw new Error('push_not_authorized');
      const text = String(body || '').trim();
      if (!text) throw new TypeError('text_required');
      if (!URGENCIES.has(urgency)) throw new TypeError('invalid_urgency');
      const cleanTag = tag ? String(tag).slice(0, 100) : null;
      const message = { title: String(title || '').slice(0, 120) || 'Notification', body: text.slice(0, 1000), url };
      if (cleanTag) message.tag = cleanTag;
      if (sticky === true) message.sticky = true;
      if (resolved === true) message.resolved = true;
      const topic = cleanTag ? await pushTopic(`${accountId}:${cleanTag}`) : null;
      const outboxId = await outbox.enqueueChannel({
        channel: CHANNEL, accountId, to: 'devices', subject: message.title, body: message.body,
        payload: { kind: 'push', url, tag: cleanTag, urgency }, sourceId, eventType: purpose, createdBy: context.actorId || 'system',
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
      // Every device in parallel: one slow push service must not delay the rest.
      const receipts = await Promise.all(devices.map(async (device) => {
        let r;
        try { r = await sendWebPush({ subscription: device, payload: message, vapid, urgency, ttl, topic, fetchImpl }); }
        catch { r = { ok: false, status: 0, gone: false }; }
        if (r.gone) await subscriptions.remove({ accountId, endpoint: device.endpoint }).catch(() => {});
        return r;
      }));
      const delivered = receipts.filter((r) => r.ok).length;
      const failed = receipts.length - delivered;
      await outbox.complete({ id: outboxId, accountId, ok: delivered > 0, errorCode: delivered ? null : 'delivery_failed', channel: CHANNEL });
      return { ok: delivered > 0, outboxId, delivered, failed, receipts: receipts.map(({ ok, status, gone }) => ({ ok, status, gone })) };
    },
  });
}
