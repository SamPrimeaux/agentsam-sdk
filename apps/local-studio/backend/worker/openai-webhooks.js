import {
  insertAgentSamWebhookEvent,
  updateAgentSamWebhookEvent,
} from "@inneranimalmedia/agentsam-cms/webhook-events";
import { consumeProviderWebhookEvent } from "./provider-webhook-consumers.js";

const MAX_BODY_BYTES = 1024 * 1024;
const TOLERANCE_SECONDS = 300;
const clean = value => (value == null ? "" : String(value).trim());

function reply(body, status = 200) {
  return new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
}

function base64Bytes(value) {
  const binary = atob(value);
  const out = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) out[i] = binary.charCodeAt(i);
  return out;
}

/**
 * Standard Webhooks verification (the scheme OpenAI signs with): HMAC-SHA256 over
 * `${webhook-id}.${webhook-timestamp}.${rawBody}`, key = base64 payload of a
 * `whsec_` secret, header = space-separated `v1,<base64 signature>` entries.
 */
export async function verifyStandardWebhookSignature({ secret, id, timestamp, signatureHeader, rawBody, now = Math.floor(Date.now() / 1000) }) {
  const key = clean(secret);
  const ts = Number(timestamp);
  if (!key || !clean(id) || clean(id).length > 128 || !/^\d{1,12}$/.test(clean(timestamp)) || !Number.isSafeInteger(ts) || Math.abs(now - ts) > TOLERANCE_SECONDS || clean(signatureHeader).length > 4096) return false;
  let keyBytes;
  try { keyBytes = key.startsWith("whsec_") ? base64Bytes(key.slice(6)) : new TextEncoder().encode(key); }
  catch { return false; }
  if (!keyBytes.length) return false;
  let cryptoKey;
  try { cryptoKey = await crypto.subtle.importKey("raw", keyBytes, { name: "HMAC", hash: "SHA-256" }, false, ["verify"]); } catch { return false; }
  const prefix = new TextEncoder().encode(clean(id) + "." + clean(timestamp) + ".");
  const signed = new Uint8Array(prefix.length + rawBody.length);
  signed.set(prefix); signed.set(rawBody, prefix.length);
  for (const entry of clean(signatureHeader).split(" ")) {
    const [version, encoded] = entry.split(",");
    if (version !== "v1" || !encoded) continue;
    try {
      if (await crypto.subtle.verify("HMAC", cryptoKey, base64Bytes(encoded), signed)) return true;
    } catch { /* malformed entry: try the next */ }
  }
  return false;
}

async function resolveOpenAIRegistration(DB, requestUrl) {
  const url = new URL(requestUrl);
  const { results } = await DB.prepare(
    "SELECT id, account_id, endpoint_url, events_json FROM agentsam_webhooks WHERE provider='openai' AND direction='inbound' AND status='active'",
  ).all();
  const rows = (results || []).filter(row => {
    try { return new URL(row.endpoint_url).pathname === url.pathname; } catch { return false; }
  });
  if (!rows.length) return { ok: false, code: "openai_webhook_registration_unmapped" };
  if (rows.length > 1) return { ok: false, code: "openai_webhook_registration_ambiguous" };
  if (!clean(rows[0].account_id)) return { ok: false, code: "openai_webhook_registration_owner_missing" };
  return { ok: true, webhook: rows[0] };
}

export async function handleOpenAIWebhook(request, env) {
  if (request.method !== "POST") return reply({ ok: false, error: "method_not_allowed" }, 405);
  if (!env?.DB?.prepare) return reply({ ok: false, error: "database_unavailable" }, 503);
  const secret = clean(env.OPENAI_WEBHOOK_SECRET);
  if (!secret) return reply({ ok: false, error: "openai_webhook_secret_unavailable" }, 503);

  const deliveryId = clean(request.headers.get("webhook-id"));
  const timestamp = clean(request.headers.get("webhook-timestamp"));
  if (!deliveryId || deliveryId.length > 128 || !timestamp) return reply({ ok: false, error: "openai_webhook_headers_invalid" }, 400);
  if (Number(request.headers.get("content-length") || 0) > MAX_BODY_BYTES) return reply({ ok: false, error: "openai_webhook_payload_too_large" }, 413);

  let rawBody;
  try { rawBody = new Uint8Array(await request.arrayBuffer()); } catch { return reply({ ok: false, error: "openai_webhook_body_unavailable" }, 400); }
  if (rawBody.byteLength > MAX_BODY_BYTES) return reply({ ok: false, error: "openai_webhook_payload_too_large" }, 413);

  const valid = await verifyStandardWebhookSignature({
    secret, id: deliveryId, timestamp, signatureHeader: request.headers.get("webhook-signature"), rawBody,
  });
  if (!valid) {
    console.warn("openai_webhook_signature_invalid", { deliveryId });
    return reply({ ok: false, error: "openai_webhook_signature_invalid" }, 401);
  }

  let payload;
  try { payload = JSON.parse(new TextDecoder().decode(rawBody)); } catch { return reply({ ok: false, error: "openai_webhook_json_invalid" }, 400); }
  const eventType = clean(payload?.type);
  if (!payload || typeof payload !== "object" || Array.isArray(payload) || !eventType || eventType.length > 100) {
    return reply({ ok: false, error: "openai_webhook_payload_invalid" }, 400);
  }

  const registration = await resolveOpenAIRegistration(env.DB, request.url);
  if (!registration.ok) {
    console.warn("openai_webhook_unmapped", { deliveryId, code: registration.code });
    return reply({ ok: true, received: true, processed: false, ignored: true, reason: registration.code }, 202);
  }
  const webhook = registration.webhook;
  const accountId = webhook.account_id;
  let registered = [];
  try { registered = JSON.parse(webhook.events_json || "[]"); } catch { registered = []; }

  const createdAt = Number(payload.created_at);
  const claim = await insertAgentSamWebhookEvent(env, {
    accountId,
    webhookId: webhook.id,
    provider: "openai",
    eventType,
    providerEventId: deliveryId,
    providerObjectId: clean(payload.data?.id) || clean(payload.id) || null,
    dedupeKey: "delivery:" + deliveryId,
    payload,
    headers: { "webhook-id": deliveryId, "webhook-timestamp": timestamp },
    metadata: { receiver: "openai", openai_event_id: clean(payload.id) || null, account_resolution: "webhook_registration" },
    status: "received",
    signatureValid: true,
    providerCreatedAtUnix: Number.isFinite(createdAt) ? createdAt : null,
  });
  if (claim.error) return reply({ ok: false, error: "openai_webhook_event_ledger_unavailable" }, 503);
  if (claim.duplicate && !claim.retry) {
    return reply({ ok: true, received: true, duplicate: true, status: claim.status, eventId: claim.id }, claim.status === "received" ? 202 : 200);
  }

  try {
    let outcome;
    if (registered.length && !registered.includes(eventType)) {
      outcome = {
        status: "ignored", errorCode: "openai_event_not_registered",
        errorMessage: "The delivery was authenticated, but this event type is not in the endpoint's registered event list.",
        metadata: { consumer: "provider-webhook-analytics", reason: "event_not_registered" },
      };
    } else {
      outcome = await consumeProviderWebhookEvent(env, {
        accountId, webhookId: webhook.id, provider: "openai", eventType, deliveryId, ledgerId: claim.id, payload,
        occurredAtUnix: Number.isFinite(createdAt) ? createdAt : null,
      });
    }
    const updated = await updateAgentSamWebhookEvent(env, claim.id, {
      accountId, status: outcome.status, errorCode: outcome.errorCode, errorMessage: outcome.errorMessage,
      metadata: { receiver: "openai", account_resolution: "webhook_registration", ...outcome.metadata },
    });
    if (!updated?.ok) throw new Error("openai_webhook_ledger_update_failed");
    await env.DB.prepare(
      "UPDATE agentsam_webhooks SET last_verified_at_unix=unixepoch(), last_event_at_unix=unixepoch(), last_error_code=NULL, last_error_message=NULL, updated_at_unix=unixepoch() WHERE id=? AND account_id=?",
    ).bind(webhook.id, accountId).run().catch(() => null);
    return reply({ ok: true, received: true, processed: outcome.status === "processed", status: outcome.status, eventId: claim.id }, 200);
  } catch (error) {
    const message = String(error?.message || error).slice(0, 240);
    await updateAgentSamWebhookEvent(env, claim.id, {
      accountId, status: "failed",
      errorCode: message.startsWith("openai_") ? message : "openai_webhook_processing_failed",
      errorMessage: message, processingError: message,
    }).catch(() => null);
    console.error("openai_webhook_processing_failed", { deliveryId, eventType, eventId: claim.id });
    return reply({ ok: false, error: "openai_webhook_processing_failed", eventId: claim.id }, 500);
  }
}
