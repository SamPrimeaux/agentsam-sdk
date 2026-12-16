import { AGENT_WEBHOOK_EVENT_CATALOG } from "@inneranimalmedia/agentsam-contracts/events";
import { QueueControl, SqliteQueueAdapter, buildQueueTopology, computeRetryDelayMs, resolvePhysicalQueue } from "../../../../packages/agentsam-queue-control/src/index.js";
import { resolveAccountProviderCredential, storeAccountProviderSecret } from "./provider-credential-runtime.js";
import { assertMutationGuards } from "./studio-notification-settings.js";

const PREFIX = "/api/operations/webhooks";
const SECRET_PROVIDER = "agentsam-webhooks";
const SECRET_PURPOSE = "webhook_delivery_auth";
const MAX_PAYLOAD_BYTES = 512 * 1024;
const MAX_RESPONSE_PREVIEW = 2048;
const DEFAULT_EVENTS = AGENT_WEBHOOK_EVENT_CATALOG.filter(event => event.default).map(event => event.value);
export const AGENTSAM_WEBHOOK_EVENTS = AGENT_WEBHOOK_EVENT_CATALOG;

const clean = value => value == null ? "" : String(value).trim();
const json = (value, fallback) => {
  if (value == null || value === "") return fallback;
  try { return JSON.parse(value); } catch { return fallback; }
};
const reply = (body, status = 200) => Response.json(body, {
  status,
  headers: { "cache-control": "no-store" },
});
const uuid = prefix => prefix + crypto.randomUUID().replace(/-/g, "");

function createWebhookQueueControl(db,{environment="production",leaseOwner="agentsam-webhook"}={}) {
  const adapter=new SqliteQueueAdapter({database:db,leaseOwner,provider:"cloudflare-d1"});
  const topology=buildQueueTopology({namespace:"agentsam",environment,mode:"compact"});
  return new QueueControl({adapter,topology});
}

function parseWebhook(row) {
  const metadata = json(row.metadata_json, {}) || {};
  const events = json(row.events_json, []);
  const headerNames = Array.isArray(metadata.header_names) ? metadata.header_names : [];
  return {
    id: row.id,
    name: clean(metadata.name) || "AgentSam webhook",
    url: row.endpoint_url,
    auth: clean(metadata.auth_method) || "none",
    signatureHeader: row.signature_header || "X-AgentSam-Signature",
    headers: headerNames.map(name => ({ name: String(name), value: "", configured: true })),
    events: Array.isArray(events) ? events : [],
    status: row.status,
    secretConfigured: Boolean(row.secret_ref),
    createdAt: Number(row.created_at_unix || 0),
    updatedAt: Number(row.updated_at_unix || 0),
    lastDeliveryStatus: row.last_delivery_status || null,
    lastDeliveryAt: row.last_delivery_at == null ? null : Number(row.last_delivery_at),
  };
}

function normalizeAuth(value) {
  const key = clean(value).toLowerCase().replace(/[^a-z]/g, "");
  if (key.includes("hmac")) return "hmac";
  if (key.includes("basic")) return "basic";
  if (key.includes("bearer")) return "bearer";
  if (key.includes("header") || key.includes("static")) return "headers";
  return "none";
}

function validateDestination(value) {
  let url;
  try { url = new URL(clean(value)); } catch { throw Object.assign(new Error("destination_url_invalid"), { code: "destination_url_invalid" }); }
  const host = url.hostname.toLowerCase();
  if (url.protocol !== "https:" || url.username || url.password) {
    throw Object.assign(new Error("destination_https_required"), { code: "destination_https_required" });
  }
  if ((url.port && url.port !== "443") || !host || host === "localhost"
    || host.endsWith(".localhost") || host.endsWith(".local") || host.endsWith(".internal")
    || host.endsWith(".lan") || host.endsWith(".test") || host.endsWith(".invalid")
    || host.endsWith(".example") || host.endsWith(".onion") || host.includes(":")
    || /^\d{1,3}(?:\.\d{1,3}){3}$/.test(host)) {
    throw Object.assign(new Error("destination_host_not_allowed"), { code: "destination_host_not_allowed" });
  }
  return url.toString();
}

function normalizeEvents(value, fallback = DEFAULT_EVENTS) {
  const input = Array.isArray(value) ? value : fallback;
  const allowed = new Set(AGENTSAM_WEBHOOK_EVENTS.map(event => event.value));
  const events = [...new Set(input.map(item => clean(item)).filter(Boolean))];
  const unsupported = events.filter(event => !allowed.has(event));
  if (unsupported.length) {
    throw Object.assign(new Error("webhook_event_not_supported"), { code: "webhook_event_not_supported" });
  }
  if (!events.length) throw Object.assign(new Error("webhook_event_required"), { code: "webhook_event_required" });
  return events;
}

function normalizeHeaders(value) {
  if (!Array.isArray(value)) return [];
  const blocked = new Set(["host", "content-length", "cookie", "set-cookie", "connection", "transfer-encoding", "content-type"]);
  const output = [];
  const seen = new Set();
  for (const item of value) {
    const name = clean(item?.name);
    const headerValue = clean(item?.value);
    if (!name && !headerValue) continue;
    if (!/^[!#$%&'*+.^_\x60|~0-9A-Za-z-]{1,128}$/.test(name) || blocked.has(name.toLowerCase())) {
      throw Object.assign(new Error("webhook_header_name_invalid"), { code: "webhook_header_name_invalid" });
    }
    if (/[\r\n]/.test(headerValue) || headerValue.length > 4096) {
      throw Object.assign(new Error("webhook_header_value_invalid"), { code: "webhook_header_value_invalid" });
    }
    const key = name.toLowerCase();
    if (seen.has(key)) throw Object.assign(new Error("webhook_header_duplicate"), { code: "webhook_header_duplicate" });
    seen.add(key);
    output.push({ name, value: headerValue });
  }
  return output;
}

function buildAuthBundle(auth, raw, existingAuth, existingSecretRef, existingBundle = null) {
  const sameAuth = auth === existingAuth;
  if (auth === "none") return { bundle: null, headerNames: [], keepExisting: false };
  const rows = raw.headers === undefined ? null : normalizeHeaders(raw.headers);
  const previousHeaders = sameAuth && existingBundle?.headers && typeof existingBundle.headers === "object"
    ? existingBundle.headers : {};
  const mergedHeaders = {};
  const headerNames = [];

  if (auth === "hmac") {
    const suppliedSecret = clean(raw.signingSecret || raw.secret);
    const signingSecret = suppliedSecret || (sameAuth ? clean(existingBundle?.signing_secret) : "");
    if (!signingSecret && sameAuth && existingSecretRef && rows === null) {
      return { bundle: null, headerNames: Object.keys(previousHeaders), keepExisting: true };
    }
    if (signingSecret.length < 16 || signingSecret.length > 4096) {
      throw Object.assign(new Error("webhook_signing_secret_required"), { code: "webhook_signing_secret_required" });
    }
    if (rows === null) {
      Object.assign(mergedHeaders, previousHeaders);
      headerNames.push(...Object.keys(previousHeaders));
    } else {
      for (const row of rows) {
        const value = row.value || previousHeaders[row.name];
        if (!value) throw Object.assign(new Error("webhook_header_value_required"), { code: "webhook_header_value_required" });
        mergedHeaders[row.name] = value;
        headerNames.push(row.name);
      }
    }
    const unchangedHeaders = JSON.stringify(mergedHeaders) === JSON.stringify(previousHeaders);
    if (!suppliedSecret && sameAuth && existingSecretRef && unchangedHeaders) {
      return { bundle: null, headerNames: Object.keys(previousHeaders), keepExisting: true };
    }
    return {
      bundle: { signing_secret: signingSecret, ...(Object.keys(mergedHeaders).length ? { headers: mergedHeaders } : {}) },
      headerNames: [...new Set(headerNames)],
      keepExisting: false,
    };
  }

  if (rows === null && sameAuth && existingSecretRef) {
    return { bundle: null, headerNames: Object.keys(previousHeaders), keepExisting: true };
  }
  for (const row of rows || []) {
    const value = row.value || previousHeaders[row.name];
    if (!value) throw Object.assign(new Error("webhook_header_value_required"), { code: "webhook_header_value_required" });
    mergedHeaders[row.name] = value;
    headerNames.push(row.name);
  }
  if (auth === "basic" || auth === "bearer") {
    if (!Object.keys(mergedHeaders).some(name => name.toLowerCase() === "authorization")) {
      throw Object.assign(new Error("webhook_authorization_header_required"), { code: "webhook_authorization_header_required" });
    }
  } else if (!Object.keys(mergedHeaders).length) {
    throw Object.assign(new Error("webhook_custom_header_required"), { code: "webhook_custom_header_required" });
  }
  if (sameAuth && existingSecretRef && JSON.stringify(mergedHeaders) === JSON.stringify(previousHeaders)) {
    return { bundle: null, headerNames: Object.keys(previousHeaders), keepExisting: true };
  }
  return { bundle: { headers: mergedHeaders }, headerNames, keepExisting: false };
}

async function persistSecret(env, accountId, webhookId, bundle, actor, storeSecret = storeAccountProviderSecret) {
  if (!bundle) return null;
  const stored = await storeSecret(env, accountId, {
    provider: SECRET_PROVIDER,
    secretName: `webhook:${webhookId}:${crypto.randomUUID()}`,
    value: JSON.stringify(bundle),
    kind: "app_secret",
    secretType: "token",
    purpose: SECRET_PURPOSE,
    description: "AgentSam outbound webhook authentication",
    actor: actor || "agentsam:webhook-operations",
  });
  const credentialId = clean(stored?.credentialId || stored?.id);
  if (!credentialId) throw Object.assign(new Error("webhook_secret_store_failed"), { code: "webhook_secret_store_failed" });
  return credentialId;
}

async function deactivateSecret(env, accountId, credentialId) {
  const id = clean(credentialId);
  if (!id) return;
  await env.DB.prepare(
    "UPDATE user_secrets SET is_active=0,updated_at=unixepoch() WHERE id=? AND account_id=? AND is_active=1",
  ).bind(id, accountId).run();
}

async function authorize(db, accountId, actor, write = false) {
  if (!accountId || !actor) return false;
  const member = await db.prepare(
    "SELECT role FROM account_memberships WHERE account_id=? AND user_id=? AND status='active' LIMIT 1",
  ).bind(accountId, actor).first();
  if (!member) return false;
  return !write || ["owner", "admin"].includes(String(member.role || "").toLowerCase());
}

function metadataFor({ name, auth, headerNames, actor, previous = {} }) {
  return {
    ...previous,
    direction: "outbound",
    name,
    auth_method: auth,
    header_names: headerNames,
    updated_by: actor || null,
  };
}

async function getWebhook(db, accountId, id) {
  return db.prepare(
    "SELECT * FROM agentsam_webhooks WHERE id=? AND account_id=? AND direction='outbound' LIMIT 1",
  ).bind(id, accountId).first();
}

async function listWebhooks(db, accountId) {
  const result = await db.prepare(`
    SELECT w.*,
      (SELECT d.status FROM agentsam_webhook_deliveries d
       WHERE d.webhook_id=w.id AND d.account_id=w.account_id
       ORDER BY d.created_at_unix DESC LIMIT 1) AS last_delivery_status,
      (SELECT d.created_at_unix FROM agentsam_webhook_deliveries d
       WHERE d.webhook_id=w.id AND d.account_id=w.account_id
       ORDER BY d.created_at_unix DESC LIMIT 1) AS last_delivery_at
    FROM agentsam_webhooks w
    WHERE w.account_id=? AND w.direction='outbound' AND w.status<>'retired'
    ORDER BY w.updated_at_unix DESC
  `).bind(accountId).all();
  return (result.results || []).map(parseWebhook);
}

async function enqueueDelivery(env, accountId, webhook, {
  eventType,
  eventId = null,
  payload,
  idempotencyKey,
} = {}) {
  const now = Math.floor(Date.now() / 1000);
  const deliveryId = uuid("whd_");
  const serialized = JSON.stringify(payload && typeof payload === "object" ? payload : { data: payload });
  const byteLength = new TextEncoder().encode(serialized).byteLength;
  if (byteLength > MAX_PAYLOAD_BYTES) {
    throw Object.assign(new Error("webhook_payload_too_large"), { code: "webhook_payload_too_large" });
  }
  const payloadJson = serialized;
  const payloadStorageKey = null;
  const key = clean(idempotencyKey) || `event:${eventId || deliveryId}:${webhook.id}`;
  const inserted = await env.DB.prepare(`
    INSERT OR IGNORE INTO agentsam_webhook_deliveries (
      id,account_id,webhook_id,event_id,event_type,idempotency_key,payload_json,
      payload_storage_key,status,attempt_count,max_attempts,next_attempt_at_unix,
      created_at_unix,updated_at_unix,payload_expires_at_unix
    ) VALUES (?,?,?,?,?,?,?,?,'queued',0,5,?,?,?,?)
  `).bind(deliveryId,accountId,webhook.id,eventId,eventType,key,payloadJson,payloadStorageKey,now,now,now+30*86400).run();

  const insertedChanges=Number(inserted?.meta?.changes ?? inserted?.changes ?? 0);
  let delivery = insertedChanges
    ? { id: deliveryId, idempotency_key: key }
    : await env.DB.prepare(
      "SELECT id,idempotency_key FROM agentsam_webhook_deliveries WHERE account_id=? AND idempotency_key=? LIMIT 1",
    ).bind(accountId,key).first();
  if (!delivery?.id) throw Object.assign(new Error("webhook_delivery_persist_failed"), { code: "webhook_delivery_persist_failed" });

  if (insertedChanges) {
    try {
      const queue = createWebhookQueueControl(env.DB, {
        environment: env.AGENTSAM_ENVIRONMENT || "production",
        leaseOwner: "agentsam-webhook-enqueue",
      });
      await queue.enqueue(
        { kind: "webhook.delivery", account_id: accountId, payload: { delivery_id: delivery.id } },
        {
          account_id: accountId,
          id: `job_${delivery.id}`,
          idempotency_key: `webhook-delivery:${delivery.idempotency_key}`,
          payload: { delivery_id: delivery.id },
          retry: { max_attempts: 5, backoff: "exponential", initial_delay_ms: 2000, max_delay_ms: 300000, jitter: true },
          created_at: now,
          available_at: now,
        },
      );
    } catch (error) {
      await env.DB.prepare(
        "UPDATE agentsam_webhook_deliveries SET status='failed',last_error_code='queue_enqueue_failed',last_error_message=?,updated_at_unix=? WHERE id=? AND account_id=?",
      ).bind(String(error?.message || error).slice(0,500),now,delivery.id,accountId).run();
      throw Object.assign(new Error("webhook_queue_enqueue_failed"), { code: "webhook_queue_enqueue_failed" });
    }
  }
  return { id: delivery.id, idempotencyKey: delivery.idempotency_key, status: insertedChanges ? "queued" : "existing" };
}

async function readBodyPreview(response, maxBytes = MAX_RESPONSE_PREVIEW) {
  if (!response.body?.getReader) {
    return (await response.text().catch(() => "")).slice(0,maxBytes);
  }
  const reader = response.body.getReader();
  const chunks = [];
  let size = 0;
  try {
    while (size < maxBytes) {
      const { done, value } = await reader.read();
      if (done) break;
      const part = value.slice(0,maxBytes-size);
      chunks.push(part);
      size += part.byteLength;
      if (part.byteLength < value.byteLength) break;
    }
  } finally {
    try { await reader.cancel(); } catch {}
  }
  const bytes = new Uint8Array(size);
  let offset = 0;
  for (const chunk of chunks) { bytes.set(chunk,offset); offset += chunk.byteLength; }
  return new TextDecoder().decode(bytes);
}

function hex(bytes) {
  return Array.from(new Uint8Array(bytes), byte => byte.toString(16).padStart(2,"0")).join("");
}

async function webhookHeaders(env, accountId, webhook, payload, rawBody, resolveSecret = resolveAccountProviderCredential) {
  const metadata = json(webhook.metadata_json,{}) || {};
  const auth = normalizeAuth(metadata.auth_method);
  const headers = new Headers({
    "content-type": "application/json",
    "user-agent": "AgentSam-Webhooks/1.0",
    "x-agentsam-event": webhook.event_type || "",
    "x-agentsam-delivery": webhook.id,
    "idempotency-key": webhook.idempotency_key,
  });
  if (webhook.secret_ref) {
    const credential = await resolveSecret(env,accountId,{
      provider:SECRET_PROVIDER,kind:"app_secret",purpose:SECRET_PURPOSE,
      credentialId:webhook.secret_ref,actor:"agentsam:webhook-delivery",
    });
    if (!credential?.value) throw Object.assign(new Error("webhook_secret_unavailable"),{code:"webhook_secret_unavailable"});
    const bundle = json(credential.value,null);
    if (!bundle) throw Object.assign(new Error("webhook_secret_invalid"),{code:"webhook_secret_invalid"});
    if (bundle.headers && typeof bundle.headers === "object") {
      for (const [name,value] of Object.entries(bundle.headers)) headers.set(name,String(value));
    }
    if (auth === "hmac") {
      const timestamp = String(Math.floor(Date.now()/1000));
      const key = await crypto.subtle.importKey(
        "raw",new TextEncoder().encode(String(bundle.signing_secret||"")),
        {name:"HMAC",hash:"SHA-256"},false,["sign"],
      );
      const signature = hex(await crypto.subtle.sign("HMAC",key,new TextEncoder().encode(timestamp + "." + rawBody)));
      const signatureHeader = clean(webhook.signature_header) || "X-AgentSam-Signature";
      headers.set(signatureHeader,"t=" + timestamp + ",v1=" + signature);
      headers.set("x-agentsam-timestamp",timestamp);
    }
  }
  headers.set("x-agentsam-event",clean(payload?.type || webhook.event_type));
  headers.set("x-agentsam-delivery",webhook.id);
  return headers;
}

async function dispatchWebhookDelivery(env, job, {
  fetchImpl = fetch,
  resolveSecret = resolveAccountProviderCredential,
  now = () => Math.floor(Date.now()/1000),
} = {}) {
  const accountId = clean(job.account_id);
  const deliveryId = clean(job.payload?.delivery_id);
  const delivery = await env.DB.prepare(
    "SELECT * FROM agentsam_webhook_deliveries WHERE id=? AND account_id=? LIMIT 1",
  ).bind(deliveryId,accountId).first();
  if (!delivery) throw Object.assign(new Error("webhook_delivery_not_found"),{code:"webhook_delivery_not_found"});
  const webhook = await getWebhook(env.DB,accountId,delivery.webhook_id);
  if (!webhook || webhook.status !== "active") {
    await env.DB.prepare(
      "UPDATE agentsam_webhook_deliveries SET status='cancelled',completed_at_unix=?,updated_at_unix=? WHERE id=? AND account_id=?",
    ).bind(now(),now(),deliveryId,accountId).run();
    return { cancelled: true };
  }

  const attemptNumber = Number(delivery.attempt_count||0)+1;
  const startedAt = now();
  await env.DB.prepare(
    "UPDATE agentsam_webhook_deliveries SET status='processing',attempt_count=?,last_attempt_at_unix=?,updated_at_unix=? WHERE id=? AND account_id=?",
  ).bind(attemptNumber,startedAt,startedAt,deliveryId,accountId).run();

  let payloadText = delivery.payload_json || "{}";
  if (delivery.payload_storage_key) {
    const object = await env.COMMUNICATIONS?.get(delivery.payload_storage_key);
    if (!object) throw Object.assign(new Error("webhook_payload_unavailable"),{code:"webhook_payload_unavailable"});
    payloadText = await object.text();
  }
  let payload = json(payloadText,{});
  if (!payload || typeof payload !== "object" || Array.isArray(payload)) payload = { data: payload };
  const endpointUrl = validateDestination(webhook.endpoint_url);
  const deliveryContext = {
    ...webhook,
    id: delivery.id,
    event_type: delivery.event_type,
    idempotency_key: delivery.idempotency_key,
  };
  const headers = await webhookHeaders(env,accountId,deliveryContext,payload,payloadText,resolveSecret);
  let responseStatus = null;
  let responseHeaders = {};
  let responsePreview = "";
  let error = null;
  let outcome = "failed";
  let retryable = false;
  let unknown = false;
  try {
    const response = await fetchImpl(endpointUrl,{
      method:"POST",headers,body:payloadText,redirect:"manual",
      signal:AbortSignal.timeout(10000),
    });
    responseStatus = response.status;
    for (const key of ["content-type","x-request-id","x-correlation-id","retry-after"]) {
      const value = response.headers.get(key);
      if (value) responseHeaders[key] = value;
    }
    responsePreview = await readBodyPreview(response);
    if (response.status >= 200 && response.status < 300) outcome = "succeeded";
    else {
      error = Object.assign(new Error(`webhook_http_${response.status}`),{code:`http_${response.status}`});
      retryable = response.status===408 || response.status===429 || response.status>=500;
    }
  } catch (cause) {
    error = Object.assign(new Error("webhook_delivery_outcome_unknown"),{
      code:"webhook_delivery_outcome_unknown",cause,
    });
    unknown = true;
  }

  const completedAt = now();
  const attemptId = uuid("what_");
  await env.DB.prepare(`
    INSERT INTO agentsam_webhook_delivery_attempts (
      id,account_id,delivery_id,attempt_number,status,response_status,
      response_headers_json,response_preview,error_code,error_message,
      started_at_unix,completed_at_unix
    ) VALUES (?,?,?,?,?,?,?,?,?,?,?,?)
  `).bind(
    attemptId,accountId,deliveryId,attemptNumber,
    outcome==="succeeded"?"succeeded":unknown?"unknown":"failed",
    responseStatus,JSON.stringify(responseHeaders),responsePreview,
    error?.code||null,error?.message?.slice(0,500)||null,startedAt,completedAt,
  ).run();

  const finalStatus = outcome==="succeeded" ? "delivered" : unknown ? "unknown" : retryable ? "queued" : "failed";
  await env.DB.prepare(`
    UPDATE agentsam_webhook_deliveries SET status=?,response_status=?,
      last_error_code=?,last_error_message=?,next_attempt_at_unix=?,
      completed_at_unix=?,updated_at_unix=?
    WHERE id=? AND account_id=?
  `).bind(
    finalStatus,responseStatus,error?.code||null,error?.message?.slice(0,500)||null,
    retryable?completedAt+2:completedAt,
    finalStatus==="delivered"||finalStatus==="failed"||finalStatus==="unknown"?completedAt:null,
    completedAt,deliveryId,accountId,
  ).run();

  if (outcome==="succeeded") return { ok:true,deliveryId,responseStatus,attemptNumber };
  const failure = error || Object.assign(new Error("webhook_delivery_failed"),{code:"webhook_delivery_failed"});
  failure.retryable = retryable;
  failure.unknown = unknown;
  throw failure;
}

export async function drainWebhookDeliveries(env, {
  limit = 20,
  fetchImpl = fetch,
  resolveSecret = resolveAccountProviderCredential,
  now = () => Math.floor(Date.now()/1000),
} = {}) {
  if (!env?.DB?.prepare) return { ok:false,reason:"database_unavailable",claimed:0,completed:0,failed:0,retried:0 };
  const queue = createWebhookQueueControl(env.DB,{
    environment:env.AGENTSAM_ENVIRONMENT||"production",
    leaseOwner:"agentsam-webhook-delivery",
  });
  const physicalQueue = resolvePhysicalQueue(queue.topology,"webhooks");
  const adapter = queue.adapter;
  const jobs = await adapter.pull(physicalQueue,limit,{
    now:now(),logical_queue:"webhooks",owner:"agentsam-webhook-delivery",ttl_seconds:30,
  });
  const summary = { ok:true,claimed:jobs.length,completed:0,failed:0,retried:0 };
  for (const job of jobs) {
    try {
      await dispatchWebhookDelivery(env,job,{fetchImpl,resolveSecret,now});
      await adapter.ack(job,{status:"completed",result:{delivery_id:job.payload?.delivery_id},now:now()});
      summary.completed += 1;
    } catch (error) {
      const deliveryState = await env.DB.prepare(
        "SELECT attempt_count,max_attempts FROM agentsam_webhook_deliveries WHERE id=? AND account_id=? LIMIT 1",
      ).bind(job.payload?.delivery_id,job.account_id).first();
      const attempt = Math.max(Number(deliveryState?.attempt_count)||0,Number(job.attempt||0)+1);
      const maxAttempts = Math.max(1,Number(deliveryState?.max_attempts)||Number(job.retry?.max_attempts)||5);
      if (!error?.retryable) {
        await env.DB.prepare(
          "UPDATE agentsam_webhook_deliveries SET status=CASE WHEN status='processing' THEN 'failed' ELSE status END,last_error_code=COALESCE(last_error_code,?),last_error_message=COALESCE(last_error_message,?),completed_at_unix=COALESCE(completed_at_unix,?),updated_at_unix=? WHERE id=? AND account_id=?",
        ).bind(error?.code||"webhook_delivery_failed",String(error?.message||error).slice(0,500),now(),now(),job.payload?.delivery_id,job.account_id).run();
      }
      if (error?.retryable && attempt < maxAttempts) {
        const delayMs = computeRetryDelayMs(job.retry,attempt);
        const availableAt = now()+Math.ceil(delayMs/1000);
        await adapter.retry(job,{
          attempt,available_at:availableAt,error,now:now(),status:"retry_scheduled",
        });
        await env.DB.prepare(
          "UPDATE agentsam_webhook_deliveries SET status='queued',next_attempt_at_unix=?,updated_at_unix=? WHERE id=? AND account_id=?",
        ).bind(availableAt,now(),job.payload?.delivery_id,job.account_id).run();
        summary.retried += 1;
      } else {
        if (error?.retryable) {
          await env.DB.prepare(
            "UPDATE agentsam_webhook_deliveries SET status='failed',last_error_code=?,last_error_message=?,completed_at_unix=COALESCE(completed_at_unix,?),updated_at_unix=? WHERE id=? AND account_id=?",
          ).bind(error?.code||"webhook_delivery_failed",String(error?.message||error).slice(0,500),now(),now(),job.payload?.delivery_id,job.account_id).run();
        }
        await queue.deadLetter(job,error,{attempt});
        await adapter.ack(job,{status:"failed",error:{code:error?.code||"webhook_delivery_failed",message:String(error?.message||error)},now:now()});
        summary.failed += 1;
      }
    }
  }
  return summary;
}

export async function emitOutboundWebhookEvent(env, {
  accountId,eventType,eventId=null,payload={},
} = {}) {
  const owner = clean(accountId);
  const type = clean(eventType);
  if (!owner || !type) return { queued:0,skipped:true };
  if (!AGENTSAM_WEBHOOK_EVENTS.some(event=>event.value===type)) {
    throw Object.assign(new Error("webhook_event_not_supported"),{code:"webhook_event_not_supported"});
  }
  let result;
  try {
    result = await env.DB.prepare(
      "SELECT * FROM agentsam_webhooks WHERE account_id=? AND direction='outbound' AND status='active'",
    ).bind(owner).all();
  } catch (error) {
    const code=clean(error?.code)||"webhook_event_lookup_failed";
    console.error("webhook_event_lookup_failed",{eventType:type,code});
    return {queued:0,failed:1,deliveries:[]};
  }
  const eventIdentifier = clean(eventId)||uuid("evt_");
  const eventPayload = {
    id:eventIdentifier,type,created_at:new Date().toISOString(),
    account_id:owner,data:payload&&typeof payload==="object"?payload:{value:payload},
  };
  const queued=[];
  const failed=[];
  for (const webhook of result.results||[]) {
    const events=json(webhook.events_json,[]);
    if (!Array.isArray(events)||!events.includes(type)) continue;
    try {
      const delivery=await enqueueDelivery(env,owner,webhook,{
        eventType:type,eventId:eventIdentifier,payload:eventPayload,
        idempotencyKey:`event:${eventIdentifier}:${webhook.id}`,
      });
      queued.push(delivery);
    } catch (error) {
      const code=clean(error?.code)||"webhook_delivery_enqueue_failed";
      failed.push({webhookId:webhook.id,code});
      console.error("webhook_event_enqueue_failed",{webhookId:webhook.id,eventType:type,code});
    }
  }
  return { queued:queued.length,failed:failed.length,deliveries:queued };
}

export async function handleWebhookOperations(request,env,accountId,actor,ctx=null,dependencies={}) {
  const url = new URL(request.url);
  if (!url.pathname.startsWith(PREFIX)) return reply({ok:false,error:"route_not_found"},404);
  if (!env?.DB?.prepare) return reply({ok:false,error:"database_unavailable"},503);
  if (!await authorize(env.DB,accountId,actor,false)) return reply({ok:false,error:"account_membership_required"},403);

  const route = url.pathname.slice(PREFIX.length).replace(/^\/+|\/+$/g,"");
  if (route === "events" && request.method === "GET") return reply({ok:true,events:AGENTSAM_WEBHOOK_EVENTS});
  if (!route && request.method === "GET") return reply({ok:true,webhooks:await listWebhooks(env.DB,accountId)});

  const parts = route.split("/").filter(Boolean);
  const id = decodeURIComponent(parts[0]||"");
  if (!id) {
    if (request.method !== "POST") return reply({ok:false,error:"method_not_allowed"},405);
    if (!await authorize(env.DB,accountId,actor,true)) return reply({ok:false,error:"account_admin_required"},403);
    const blocked=assertMutationGuards(request); if(blocked)return blocked;
    if (!request.headers.get("content-type")?.startsWith("application/json")) return reply({ok:false,error:"json_content_type_required"},415);
    const raw=await request.json().catch(()=>null);
    if (!raw||typeof raw!=="object"||Array.isArray(raw)) return reply({ok:false,error:"invalid_request"},400);
    try {
      const existingCount=await env.DB.prepare(
        "SELECT COUNT(*) AS count FROM agentsam_webhooks WHERE account_id=? AND direction='outbound' AND status<>'retired'",
      ).bind(accountId).first();
      if (Number(existingCount?.count||0)>=10) throw Object.assign(new Error("webhook_limit_reached"),{code:"webhook_limit_reached"});
      const name=clean(raw.name);
      if (!name||name.length>100||/[\r\n]/.test(name)) throw Object.assign(new Error("webhook_name_required"),{code:"webhook_name_required"});
      const endpointUrl=validateDestination(raw.url||raw.endpoint_url);
      const auth=normalizeAuth(raw.auth||raw.authMethod);
      const events=normalizeEvents(raw.events,DEFAULT_EVENTS);
      const id=uuid("awh_out_");
      const authResult=buildAuthBundle(auth,raw,null,null);
      const secretRef=authResult.bundle
        ? await persistSecret(env,accountId,id,authResult.bundle,actor,dependencies.storeSecret)
        : null;
      const metadata=metadataFor({name,auth,headerNames:authResult.headerNames,actor});
      const signatureHeader=clean(raw.signatureHeader)||"X-AgentSam-Signature";
      await env.DB.prepare(`
        INSERT INTO agentsam_webhooks (
          id,account_id,provider,endpoint_url,events_json,secret_ref,status,
          signature_header,signature_algorithm,direction,metadata_json,
          created_at_unix,updated_at_unix
        ) VALUES (?,?,'custom',?,?,?,'active',?,'sha256','outbound',?,unixepoch(),unixepoch())
      `).bind(id,accountId,endpointUrl,JSON.stringify(events),secretRef,signatureHeader,JSON.stringify(metadata)).run();
      const saved=await getWebhook(env.DB,accountId,id);
      return reply({ok:true,webhook:parseWebhook(saved)},201);
    } catch(error) {
      return reply({ok:false,error:error?.code||"webhook_create_failed"},400);
    }
  }

  const webhook=await getWebhook(env.DB,accountId,id);
  if (!webhook) return reply({ok:false,error:"webhook_not_found"},404);

  if (parts[1] === "deliveries" && request.method === "GET") {
    const rows=await env.DB.prepare(`
      SELECT d.id,d.event_type,d.status,d.attempt_count,d.response_status,
        d.last_error_code,d.last_error_message,d.created_at_unix,d.last_attempt_at_unix,
        a.id AS attempt_id,a.attempt_number,a.status AS attempt_status,
        a.response_status AS attempt_response_status,a.response_preview,
        a.error_code,a.error_message,a.started_at_unix,a.completed_at_unix
      FROM agentsam_webhook_deliveries d
      LEFT JOIN agentsam_webhook_delivery_attempts a ON a.delivery_id=d.id AND a.account_id=d.account_id
      WHERE d.account_id=? AND d.webhook_id=?
      ORDER BY d.created_at_unix DESC,a.attempt_number DESC LIMIT 100
    `).bind(accountId,id).all();
    return reply({ok:true,deliveries:rows.results||[]});
  }

  if (request.method === "DELETE") {
    if (!await authorize(env.DB,accountId,actor,true)) return reply({ok:false,error:"account_admin_required"},403);
    const blocked=assertMutationGuards(request); if(blocked)return blocked;
    await env.DB.prepare(
      "UPDATE agentsam_webhooks SET status='retired',updated_at_unix=unixepoch() WHERE id=? AND account_id=? AND direction='outbound'",
    ).bind(id,accountId).run();
    if (webhook.secret_ref) await deactivateSecret(env,accountId,webhook.secret_ref);
    return reply({ok:true,id,status:"retired"});
  }

  if (parts[1] === "test" && request.method === "POST") {
    if (!await authorize(env.DB,accountId,actor,true)) return reply({ok:false,error:"account_admin_required"},403);
    const blocked=assertMutationGuards(request); if(blocked)return blocked;
    if (webhook.status!=="active") return reply({ok:false,error:"webhook_not_active"},409);
    try {
      const delivery=await enqueueDelivery(env,accountId,webhook,{
        eventType:"webhook.test",
        payload:{id:uuid("evt_test_"),type:"webhook.test",created_at:new Date().toISOString(),data:{message:"This is a test delivery from AgentSam."}},
        idempotencyKey:`test:${id}:${crypto.randomUUID()}`,
      });
      if (ctx?.waitUntil) ctx.waitUntil(drainWebhookDeliveries(env));
      return reply({ok:true,delivery});
    } catch(error) {
      return reply({ok:false,error:error?.code||"webhook_test_enqueue_failed"},503);
    }
  }

  if (parts[1] === "rotate-secret" && request.method === "POST") {
    if (!await authorize(env.DB,accountId,actor,true)) return reply({ok:false,error:"account_admin_required"},403);
    const blocked=assertMutationGuards(request); if(blocked)return blocked;
    const metadata=json(webhook.metadata_json,{})||{};
    if (normalizeAuth(metadata.auth_method)!=="hmac") return reply({ok:false,error:"hmac_auth_required"},409);
    if (!webhook.secret_ref) return reply({ok:false,error:"webhook_secret_unavailable"},409);
    try {
      const resolveSecret=dependencies.resolveSecret || resolveAccountProviderCredential;
      const existing=await resolveSecret(env,accountId,{
        provider:SECRET_PROVIDER,kind:"app_secret",purpose:SECRET_PURPOSE,
        credentialId:webhook.secret_ref,actor:actor||"agentsam:webhook-operations",
      });
      const existingBundle=json(existing?.value,null);
      if (!existingBundle || !clean(existingBundle.signing_secret)) {
        return reply({ok:false,error:"webhook_secret_unavailable"},409);
      }
      const bytes=crypto.getRandomValues(new Uint8Array(32));
      const secret=`whsec_${hex(bytes)}`;
      const secretRef=await persistSecret(env,accountId,id,{...existingBundle,signing_secret:secret},actor,dependencies.storeSecret);
      await env.DB.prepare(
        "UPDATE agentsam_webhooks SET secret_ref=?,updated_at_unix=unixepoch() WHERE id=? AND account_id=?",
      ).bind(secretRef,id,accountId).run();
      await deactivateSecret(env,accountId,webhook.secret_ref);
      return reply({ok:true,secret,webhook:parseWebhook(await getWebhook(env.DB,accountId,id))});
    } catch(error) {
      return reply({ok:false,error:error?.code||"webhook_secret_rotation_failed"},503);
    }
  }

  if (request.method === "PATCH") {
    if (!await authorize(env.DB,accountId,actor,true)) return reply({ok:false,error:"account_admin_required"},403);
    const blocked=assertMutationGuards(request); if(blocked)return blocked;
    if (!request.headers.get("content-type")?.startsWith("application/json")) return reply({ok:false,error:"json_content_type_required"},415);
    const raw=await request.json().catch(()=>null);
    if (!raw||typeof raw!=="object"||Array.isArray(raw)) return reply({ok:false,error:"invalid_request"},400);
    try {
      const previous=json(webhook.metadata_json,{})||{};
      const name=raw.name===undefined?clean(previous.name):clean(raw.name);
      if (!name||name.length>100||/[\r\n]/.test(name)) throw Object.assign(new Error("webhook_name_required"),{code:"webhook_name_required"});
      const endpointUrl=raw.url===undefined?webhook.endpoint_url:validateDestination(raw.url);
      const auth=raw.auth===undefined&&raw.authMethod===undefined
        ? normalizeAuth(previous.auth_method) : normalizeAuth(raw.auth||raw.authMethod);
      const events=raw.events===undefined?json(webhook.events_json,DEFAULT_EVENTS):normalizeEvents(raw.events);
      const previousAuth=normalizeAuth(previous.auth_method);
      let existingBundle=null;
      if (webhook.secret_ref && auth===previousAuth && auth!=="none" && raw.headers!==undefined) {
        const resolveSecret=dependencies.resolveSecret || resolveAccountProviderCredential;
        const credential=await resolveSecret(env,accountId,{
          provider:SECRET_PROVIDER,kind:"app_secret",purpose:SECRET_PURPOSE,
          credentialId:webhook.secret_ref,actor:actor||"agentsam:webhook-operations",
        });
        existingBundle=json(credential?.value,{})||{};
      }
      const authResult=buildAuthBundle(auth,raw,previousAuth,webhook.secret_ref,existingBundle);
      let secretRef=webhook.secret_ref;
      if (auth==="none") secretRef=null;
      else if (authResult.bundle) secretRef=await persistSecret(env,accountId,id,authResult.bundle,actor,dependencies.storeSecret);
      else if (!secretRef) throw Object.assign(new Error("webhook_auth_secret_required"),{code:"webhook_auth_secret_required"});
      const headerNames=authResult.keepExisting
        ? (Array.isArray(previous.header_names)?previous.header_names:[])
        : authResult.headerNames;
      const metadata=metadataFor({name,auth,headerNames,actor,previous});
      const status=raw.status===undefined?webhook.status:(["active","disabled"].includes(raw.status)?raw.status:webhook.status);
      await env.DB.prepare(`
        UPDATE agentsam_webhooks SET endpoint_url=?,events_json=?,secret_ref=?,status=?,
          signature_header=?,metadata_json=?,updated_at_unix=unixepoch()
        WHERE id=? AND account_id=? AND direction='outbound'
      `).bind(endpointUrl,JSON.stringify(events),secretRef,status,clean(raw.signatureHeader)||webhook.signature_header||"X-AgentSam-Signature",JSON.stringify(metadata),id,accountId).run();
      if (webhook.secret_ref && webhook.secret_ref !== secretRef) {
        await deactivateSecret(env,accountId,webhook.secret_ref);
      }
      return reply({ok:true,webhook:parseWebhook(await getWebhook(env.DB,accountId,id))});
    } catch(error) {
      return reply({ok:false,error:error?.code||"webhook_update_failed"},400);
    }
  }

  return reply({ok:false,error:"method_not_allowed"},405);
}
