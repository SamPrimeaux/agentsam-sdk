import {
  clientIp,
  insertAgentSamWebhookEvent,
  pickWebhookHeaders,
} from "../agentsam/webhook-events.js";
import { resolveAccountCredential } from "@inneranimalmedia/agentsam-vault";

const STALE_WINDOW_SECONDS = 5 * 60;

async function hmacHex(secret, message) {
  const key = await crypto.subtle.importKey(
    "raw",
    new TextEncoder().encode(secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
  const sigBuf = await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(message));
  return [...new Uint8Array(sigBuf)].map((byte) => byte.toString(16).padStart(2, "0")).join("");
}

function timingSafeEqualHex(a, b) {
  if (typeof a !== "string" || typeof b !== "string" || a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

function toUnix(value) {
  if (value == null || value === "") return null;
  if (Number.isFinite(Number(value))) {
    const n = Number(value);
    return n > 1e12 ? Math.floor(n / 1000) : Math.floor(n);
  }
  const ms = Date.parse(String(value));
  return Number.isFinite(ms) ? Math.floor(ms / 1000) : null;
}

function providerObjectId(event) {
  const data = event?.data || {};
  return data.order_id || data.product_id || data.shop_id || data.id || event?.resource_id || null;
}

async function lookupWebhook(env, topic, event, request) {
  const resourceId = event?.data?.shop_id || event?.shop_id || event?.data?.shop?.id || event?.resource_id || null;
  const providerWebhookId = event?.webhook_id || event?.webhook?.id || request.headers.get("x-capp-webhook-id") || null;
  const clauses = [
    "provider = 'completeful'",
    "status = 'active'",
    "EXISTS (SELECT 1 FROM json_each(agentsam_webhooks.events_json) AS registered_event WHERE registered_event.value = ?)",
  ];
  const params = [topic];
  if (providerWebhookId) {
    clauses.push("provider_webhook_id = ?");
    params.push(String(providerWebhookId));
  }
  if (resourceId) {
    clauses.push("provider_resource_id = ?");
    params.push(String(resourceId));
  }

  const result = await env.DB.prepare(
    `SELECT id, account_id, provider, provider_webhook_id,
            provider_resource_id, secret_ref
       FROM agentsam_webhooks
      WHERE ${clauses.join(" AND ")}
      ORDER BY updated_at_unix DESC LIMIT 3`,
  ).bind(...params).all();
  const rows = result?.results || [];
  if (rows.length > 1) {
    return { ambiguous: true, provider_resource_id: resourceId, provider_webhook_id: providerWebhookId };
  }
  return rows[0] || {};
}

async function resolveWebhookSecret(env, registry) {
  if (!registry?.id || !registry.account_id || !registry.secret_ref) return null;
  const credential = await resolveAccountCredential({
    env,
    accountId: registry.account_id,
    provider: registry.provider || "completeful",
    kind: "app_secret",
    credentialId: registry.secret_ref,
    purpose: "webhook_signing",
    actor: "webhook:completeful",
  });
  return credential?.value || null;
}

async function recordWebhookFailure(env, details) {
  if (!details.accountId) return null;
  return insertAgentSamWebhookEvent(env, {
    webhookId: details.webhookId || null,
    accountId: details.accountId,
    provider: "completeful",
    eventType: details.topic,
    providerEventId: details.providerEventId,
    providerObjectId: details.objectId,
    payload: details.event,
    headers: details.headers,
    metadata: { phase: "verify", ip_address: details.ipAddress },
    status: "failed",
    signatureValid: false,
    errorCode: details.errorCode,
    errorMessage: details.errorMessage,
    providerCreatedAtUnix: details.providerCreatedAtUnix,
    retryFailed: false,
  });
}

export async function handleCompletefulWebhook(request, env) {
  if (request.method !== "POST") {
    return Response.json({ error: "Method not allowed" }, { status: 405 });
  }

  const rawBody = await request.text();
  const headers = pickWebhookHeaders(request);
  const ipAddress = clientIp(request);
  const sigHeader = request.headers.get("x-capp-signature") || "";
  const [tPart, sigPart] = sigHeader.split(",");
  const timestamp = (tPart || "").replace("t=", "").trim();
  const signature = (sigPart || "").replace("v1=", "").trim();

  let event;
  try {
    event = JSON.parse(rawBody);
  } catch {
    // An invalid body cannot be associated with a provider/account safely.
    return Response.json({ error: "invalid json" }, { status: 400 });
  }

  const topic = String(event?.type || "unknown");
  const registry = await lookupWebhook(env, topic, event, request).catch(() => ({}));
  if (registry.ambiguous) {
    return Response.json({ error: "webhook registration is ambiguous" }, { status: 401 });
  }
  if (!registry.id || !registry.account_id) {
    return Response.json({ error: "unknown webhook registration" }, { status: 401 });
  }

  const accountId = registry.account_id;
  const providerEventId = event?.id || null;
  const providerCreatedAtUnix = toUnix(event?.created || event?.created_at);
  const objectId = providerObjectId(event);
  const failure = (errorCode, errorMessage) => recordWebhookFailure(env, {
    webhookId: registry.id,
    accountId,
    topic,
    providerEventId,
    providerCreatedAtUnix,
    objectId,
    event,
    headers,
    ipAddress,
    errorCode,
    errorMessage,
  });

  if (!timestamp || !signature) {
    await failure("missing_signature", "missing signature");
    return Response.json({ error: "missing signature" }, { status: 400 });
  }

  const secret = await resolveWebhookSecret(env, registry).catch(() => null);
  if (!secret) {
    await failure("vault_webhook_secret_missing", "account Vault webhook signing secret is missing");
    return Response.json({ error: "webhook secret unavailable" }, { status: 401 });
  }

  const nowSeconds = Math.floor(Date.now() / 1000);
  if (Math.abs(nowSeconds - Number(timestamp)) > STALE_WINDOW_SECONDS) {
    await failure("stale_signature", "stale signature timestamp");
    return Response.json({ error: "stale" }, { status: 401 });
  }

  const expected = await hmacHex(secret, `${timestamp}.${rawBody}`);
  if (!timingSafeEqualHex(signature.toLowerCase(), expected.toLowerCase())) {
    await failure("signature_mismatch", "signature mismatch");
    return Response.json({ error: "bad signature" }, { status: 401 });
  }

  const claim = await insertAgentSamWebhookEvent(env, {
    webhookId: registry.id,
    accountId,
    provider: "completeful",
    eventType: topic,
    providerEventId,
    providerObjectId: objectId,
    payload: event,
    headers,
    metadata: {
      completeful_shop_id: registry.provider_resource_id || event?.data?.shop_id || null,
      completeful_webhook_id: registry.provider_webhook_id || null,
      ip_address: ipAddress,
    },
    status: "received",
    signatureValid: true,
    providerCreatedAtUnix,
  });

  if (claim.error) {
    return Response.json({ error: "webhook event could not be recorded" }, { status: 503 });
  }
  return Response.json({
    ok: true,
    received: true,
    duplicate: claim.duplicate,
    agentsam_event_id: claim.id,
  }, { status: 200 });
}
