import {
  insertAgentSamWebhookEvent,
  updateAgentSamWebhookEvent,
} from "../../../ecommerce-cms-agentsam/backend/agentsam/webhook-events.js";

const MAX_WEBHOOK_BODY_BYTES = 25 * 1024 * 1024;
const UNASSIGNED_TENANT_ID = "unassigned";
const DAY_SECONDS = 86400;

const LEDGER_EVENTS = new Set([
  "push", "create", "delete", "repository", "fork", "pull_request",
  "pull_request_review", "pull_request_review_comment", "issues",
  "issue_comment", "check_suite", "check_run", "workflow_run",
  "workflow_job", "release", "deployment", "deployment_status", "member",
]);

function clean(value) {
  return typeof value === "string" ? value.trim() : "";
}
function object(value) {
  return value && typeof value === "object" && !Array.isArray(value) ? value : {};
}
function parseObject(value) {
  try { return object(JSON.parse(String(value || "{}"))); } catch { return {}; }
}
function positiveInteger(value) {
  const parsed = Number(value);
  return Number.isSafeInteger(parsed) && parsed > 0 ? parsed : null;
}
function unixTime(value) {
  if (!value) return null;
  const parsed = Date.parse(String(value));
  return Number.isFinite(parsed) ? Math.floor(parsed / 1000) : null;
}
function normalizeEndpoint(value) {
  try {
    const url = new URL(String(value || ""));
    return `${url.origin}${url.pathname}`.replace(/\/$/, "");
  } catch {
    return "";
  }
}

export async function resolveGitHubWebhookRegistration(DB, { hookId, appId, endpointUrl }) {
  const normalizedHookId = clean(String(hookId ?? ""));
  const normalizedAppId = clean(String(appId ?? ""));
  if (!DB?.prepare || !/^\d+$/.test(normalizedHookId) || !/^\d+$/.test(normalizedAppId)) {
    return { ok: false, code: "github_webhook_registration_identity_invalid" };
  }
  const result = await DB.prepare(`
    SELECT id, account_id, provider_webhook_id, provider_resource_id,
           endpoint_url, events_json, status, metadata_json
      FROM agentsam_webhooks
     WHERE provider = 'github'
       AND provider_webhook_id = ?
       AND provider_resource_id = ?
     LIMIT 3
  `).bind(normalizedHookId, normalizedAppId).all();
  const rows = result?.results || [];
  if (!rows.length) return { ok: false, code: "github_webhook_registration_unmapped" };
  if (rows.length > 1) return { ok: false, code: "github_webhook_registration_ambiguous" };
  const webhook = rows[0];
  if (!clean(webhook.account_id)) return { ok: false, code: "github_webhook_registration_owner_missing" };
  if (normalizeEndpoint(webhook.endpoint_url) !== normalizeEndpoint(endpointUrl)) {
    return { ok: false, code: "github_webhook_endpoint_mismatch" };
  }
  const metadata = parseObject(webhook.metadata_json);
  if (metadata.direction && metadata.direction !== "inbound") {
    return { ok: false, code: "github_webhook_registration_direction_invalid" };
  }
  return { ok: true, webhook };
}

export async function resolveGitHubPluginInstallation(DB, accountId, clientId, installationAccount = {}, installation = {}) {
  const owner = clean(accountId);
  const oauthClientId = clean(clientId);
  if (!DB?.prepare || !owner || !oauthClientId) return { ok: false, code: "github_plugin_installation_context_invalid" };
  const result = await DB.prepare(`
    SELECT i.id AS plugin_installation_id, i.account_id, i.resource_scope_json,
           i.instance_key, g.provider_account_id, g.metadata_json AS grant_metadata_json
      FROM agentsam_plugin_installations i
      JOIN agentsam_plugins p ON p.id = i.plugin_id
      JOIN agentsam_plugin_oauth_grants g
        ON g.installation_id = i.id AND g.account_id = i.account_id
       AND g.provider_key = 'github' AND g.grant_kind = 'provider'
     WHERE i.account_id = ?
       AND p.plugin_key = 'github' AND p.provider_key = 'github' AND p.plugin_kind = 'oauth'
       AND i.setup_status IN ('connected','disabled')
       AND g.revoked_at IS NULL
       AND COALESCE(g.client_id, json_extract(g.metadata_json,'$.oauth_client_id')) = ?
     ORDER BY CASE WHEN json_valid(i.resource_scope_json) = 1 AND json_extract(i.resource_scope_json, '$.provider') = 'github' THEN 0 ELSE 1 END, i.updated_at DESC
     LIMIT 10
  `).bind(owner, oauthClientId).all();
  const rows = result?.results || [];
  if (!rows.length) return { ok: false, code: "github_plugin_installation_missing" };
  const account = object(installationAccount);
  const accountIdValue = positiveInteger(account.id);
  const accountLogin = clean(account.login).toLowerCase();
  const installId = positiveInteger(installation.id);
  const appId = positiveInteger(installation.app_id);
  // Match the verified installation snapshot first: ordinary GitHub events
  // may omit installation.account, and an organization is not a user login.
  const snapshots = installId && appId ? rows.filter(row => {
    const scope = parseObject(row.resource_scope_json);
    return Array.isArray(scope.github_app_installations) && scope.github_app_installations.some(item =>
      positiveInteger(item.id) === installId && positiveInteger(item.app_id) === appId);
  }) : [];
  if (snapshots.length === 1) return { ok: true, owner: snapshots[0], matchedProviderAccount: true };
  if (snapshots.length > 1) return { ok: false, code: 'github_installation_account_ambiguous' };
  // Bootstrap a personal installation only from a consistent connected user
  // identity. Never use the sender of an unrelated organization event.
  if (clean(account.type).toLowerCase() === "organization") return { ok: false, code: "github_installation_snapshot_missing" };
  const exact = rows.filter(row => {
    const metadata = parseObject(row.grant_metadata_json);
    const login = clean(row.provider_account_id || metadata.provider_account_id || metadata.github_login || row.instance_key).toLowerCase();
    const githubId = positiveInteger(metadata.github_account_id);
    if (accountIdValue && githubId && accountIdValue !== githubId) return false;
    if (accountLogin && login && accountLogin !== login) return false;
    return Boolean((accountIdValue && githubId === accountIdValue) || (accountLogin && login === accountLogin));
  });
  if (exact.length > 1) return { ok: false, code: 'github_installation_account_ambiguous' };
  if (!exact.length) return { ok: false, code: 'github_plugin_installation_account_mismatch' };
  return { ok: true, owner: exact[0], matchedProviderAccount: true };
}

async function updateWebhookRegistrationFromDelivery(DB, webhook, {
  deliveryId, eventType, payload, now,
}) {
  const incomingEvents = Array.isArray(payload?.installation?.events)
    ? [...new Set(payload.installation.events.map(clean).filter(Boolean))].sort()
    : null;
  const metadata = {
    ...parseObject(webhook.metadata_json),
    direction: "inbound",
    source: "github_app_signed_delivery",
    subscription_verification: "signed_delivery_verified",
    installation_mapping: "account_mapped",
    last_verified_delivery_id: deliveryId,
    last_verified_event: eventType,
    last_verified_at_unix: now,
  };
  await DB.prepare(`
    UPDATE agentsam_webhooks
       SET events_json = COALESCE(?, events_json),
           status = 'active',
           last_verified_at_unix = ?,
           last_event_at_unix = ?,
           last_error_code = NULL,
           last_error_message = NULL,
           metadata_json = ?,
           updated_at_unix = ?
     WHERE id = ? AND account_id = ?
  `).bind(
    incomingEvents ? JSON.stringify(incomingEvents) : null,
    now, now, JSON.stringify(metadata), now, webhook.id, webhook.account_id,
  ).run();
}

function installationStatus(current, action, incoming) {
  if (action === "deleted") return "deleted";
  if (action === "suspend") return "suspended";
  if (action === "unsuspend") return "active";
  if (incoming?.suspended_at) return "suspended";
  if (action === "created") return "active";
  return current?.status === "not_visible" ? "active" : current?.status || "active";
}

function mergeRepositories(current, action, added, removed) {
  const existing = Array.isArray(current?.repositories) ? current.repositories : [];
  const byId = new Map(existing.map(row => [String(row.id), row]));
  if (action === "added") {
    for (const row of added) {
      const id = positiveInteger(row?.id);
      const fullName = clean(row?.full_name);
      if (!id || !fullName) continue;
      byId.set(String(id), {
        id,
        full_name: fullName,
        private: row.private === true,
        default_branch: clean(row.default_branch) || null,
      });
    }
  } else if (action === "removed") {
    for (const row of removed) {
      const id = positiveInteger(row?.id);
      if (id) byId.delete(String(id));
    }
  }
  return [...byId.values()].sort((a, b) => a.full_name.localeCompare(b.full_name));
}

export async function applyGitHubInstallationWebhook({
  DB, accountId, pluginInstallationId, eventType, action, payload,
  now = Math.floor(Date.now() / 1000),
}) {
  const installationId = positiveInteger(payload?.installation?.id);
  if (!DB?.prepare || !clean(accountId) || !clean(pluginInstallationId) || !installationId) {
    return { ok: false, code: "github_installation_event_context_invalid" };
  }
  const row = await DB.prepare(`
    SELECT i.id, i.resource_scope_json, i.enabled
      FROM agentsam_plugin_installations i
      JOIN agentsam_plugins p ON p.id = i.plugin_id
     WHERE i.id = ? AND i.account_id = ?
       AND p.plugin_key = 'github' AND p.provider_key = 'github' AND p.plugin_kind = 'oauth'
     LIMIT 1
  `).bind(pluginInstallationId, accountId).first();
  if (!row) return { ok: false, code: "github_plugin_installation_not_owned" };

  const scope = parseObject(row.resource_scope_json);
  const installations = Array.isArray(scope.github_app_installations)
    ? scope.github_app_installations.map(item => object(item))
    : [];
  const index = installations.findIndex(item => String(item.id) === String(installationId));
  const current = index >= 0 ? installations[index] : {};
  const incoming = object(payload.installation);
  const next = {
    ...current,
    id: installationId,
    app_id: positiveInteger(incoming.app_id) || current.app_id || null,
    account_id: positiveInteger(incoming.account?.id) || current.account_id || null,
    account_login: clean(incoming.account?.login) || current.account_login || null,
    account_type: clean(incoming.account?.type) || current.account_type || null,
    repository_selection: incoming.repository_selection === "all"
      ? "all"
      : incoming.repository_selection === "selected"
        ? "selected"
        : current.repository_selection || "selected",
    permissions: Object.keys(object(incoming.permissions)).length
      ? object(incoming.permissions)
      : current.permissions || {},
    suspended_at: Object.prototype.hasOwnProperty.call(incoming, "suspended_at")
      ? incoming.suspended_at
      : current.suspended_at ?? null,
    status: installationStatus(current, action, incoming),
    repositories: Array.isArray(current.repositories) ? current.repositories : [],
    repository_count: current.repository_count ?? null,
    repositories_complete: current.repositories_complete === true,
    repositories_sync_status: current.repositories_sync_status || "pending",
    created_at: clean(incoming.created_at) || current.created_at || null,
    updated_at: clean(incoming.updated_at) || current.updated_at || null,
    last_event_at: now,
    last_event_type: eventType,
    last_event_action: action || null,
    last_synced_at: now,
  };
  if (eventType === "installation" && (action === "created" || action === "new_permissions_accepted")) {
    next.permissions_status = "accepted";
    next.permissions_updated_at = now;
  } else {
    next.permissions_status = current.permissions_status || "observed";
  }
  if (eventType === "installation" && action === "deleted") {
    next.repositories = [];
    next.repository_count = 0;
    next.repositories_complete = true;
    next.repositories_sync_status = "synced";
  }
  if (eventType === "installation_repositories") {
    const added = Array.isArray(payload.repositories_added) ? payload.repositories_added : [];
    const removed = Array.isArray(payload.repositories_removed) ? payload.repositories_removed : [];
    next.repositories = mergeRepositories(current, action, added, removed);
    if (current.repositories_complete === true) {
      next.repositories_complete = true;
      next.repository_count = next.repositories.length;
      next.repositories_sync_status = "synced";
    } else {
      const delta = action === "added" ? added.length : action === "removed" ? -removed.length : 0;
      const count = Number(current.repository_count);
      next.repository_count = Number.isFinite(count) ? Math.max(0, count + delta) : null;
      next.repositories_complete = false;
      next.repositories_sync_status = current.repositories_sync_status || "partial";
    }
  }
  if (index >= 0) installations[index] = next;
  else installations.push(next);
  scope.github_app_installations = installations.sort((a, b) => Number(a.id) - Number(b.id));
  scope.github_app_installations_synced_at = now;

  const activeCount = installations.filter(item => item.status === "active").length;
  const providerEnabled = Number(row.enabled) === 1;
  const healthStatus = !providerEnabled ? "disabled" : activeCount > 0 ? "healthy" : "degraded";
  const errorCode = !providerEnabled || activeCount > 0 ? null : "github_app_installation_unavailable";
  const errorMessage = !providerEnabled || activeCount > 0
    ? null
    : "No active GitHub App installation is currently associated with this connection.";
  await DB.prepare(`
    UPDATE agentsam_plugin_installations
       SET resource_scope_json = ?, health_status = ?, last_health_at = ?,
           last_healthy_at = CASE WHEN ? = 'healthy' THEN ? ELSE last_healthy_at END,
           consecutive_failures = CASE WHEN ? IN ('healthy','disabled') THEN 0 ELSE COALESCE(consecutive_failures,0)+1 END,
           last_error_code = ?, last_error_message = ?, updated_at = ?
     WHERE id = ? AND account_id = ?
  `).bind(
    JSON.stringify(scope), healthStatus, now, healthStatus, now, healthStatus,
    errorCode, errorMessage, now, pluginInstallationId, accountId,
  ).run();
  return {
    ok: true,
    healthStatus,
    status: next.status,
    accountLogin: next.account_login || null,
    permissionsStatus: next.permissions_status || "observed",
    repositorySelection: next.repository_selection || null,
    repositoryCount: next.repository_count ?? null,
    repositoriesComplete: next.repositories_complete === true,
  };
}

export async function verifyGitHubWebhookSignature(rawBody, signatureHeader, secret) {
  const match = /^sha256=([a-f0-9]{64})$/i.exec(clean(signatureHeader));
  const signingSecret = clean(secret);
  if (!match || !signingSecret || !globalThis.crypto?.subtle) return false;
  try {
    const key = await crypto.subtle.importKey(
      "raw", new TextEncoder().encode(signingSecret),
      { name: "HMAC", hash: "SHA-256" }, false, ["verify"],
    );
    const body = rawBody instanceof Uint8Array ? rawBody : new Uint8Array(rawBody);
    const expected = new Uint8Array(match[1].match(/../g).map(value => Number.parseInt(value, 16)));
    return await crypto.subtle.verify("HMAC", key, expected, body);
  } catch {
    return false;
  }
}

function safeWebhookHeaders(request, deliveryId, eventType) {
  return {
    "x-github-delivery": deliveryId,
    "x-github-event": eventType,
    "x-github-hook-id": clean(request.headers.get("x-github-hook-id") || ""),
    "content-type": clean(request.headers.get("content-type") || ""),
    "user-agent": clean(request.headers.get("user-agent") || "").slice(0, 200),
  };
}
function providerObjectId(payload) {
  const values = [
    payload?.installation?.id, payload?.repository?.id, payload?.issue?.id,
    payload?.pull_request?.id, payload?.check_suite?.id, payload?.check_run?.id,
    payload?.workflow_run?.id,
  ];
  for (const value of values) {
    const id = positiveInteger(value);
    if (id) return String(id);
  }
  return null;
}
function jsonResponse(body, status = 200) {
  return Response.json(body, {
    status,
    headers: { "cache-control": "no-store" },
  });
}

async function recordUnassignedDelivery(env, {
  deliveryId, eventType, payload, headers, appId = null, status = "ignored",
  reasonCode = null, reasonMessage = null, now = Math.floor(Date.now() / 1000),
}) {
  const retention = status === "ignored"
    ? { payloadExpiresAt: now + 3 * DAY_SECONDS, expiresAt: now + 14 * DAY_SECONDS }
    : { payloadExpiresAt: now + 7 * DAY_SECONDS, expiresAt: now + 30 * DAY_SECONDS };
  const metadata = {
    receiver: "github-app",
    account_resolution: reasonCode ? "unassigned" : "not_required",
    reason_code: reasonCode,
    hook_id: clean(headers?.["x-github-hook-id"]) || null,
    app_id: positiveInteger(appId) || positiveInteger(payload?.installation?.app_id),
    installation_id: positiveInteger(payload?.installation?.id),
    action: clean(payload?.action) || null,
  };
  const dedupeKey = "delivery:" + deliveryId;
  const insert = await env.DB.prepare(`
    INSERT INTO agentsam_webhook_events (
       tenant_id, account_id, provider, event_type, event_id, status, signature_valid,
       metadata_json, processing_error, received_at_unix, processed_at_unix,
       provider_event_id, provider_object_id, dedupe_key, attempt_count,
       payload_json, headers_json, error_code, error_message, provider_created_at_unix,
       payload_expires_at_unix, expires_at_unix
     ) VALUES (?, NULL, ?, ?, ?, ?, 1, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT DO NOTHING
  `).bind(
    UNASSIGNED_TENANT_ID, "github", eventType, deliveryId, status,
    JSON.stringify(metadata), reasonMessage, now, now, deliveryId,
    providerObjectId(payload), dedupeKey, JSON.stringify(payload),
    JSON.stringify(headers), reasonCode, reasonMessage, unixTime(payload?.created_at),
    retention.payloadExpiresAt, retention.expiresAt,
  ).run();
  const duplicate = Number(insert?.meta?.changes ?? insert?.changes ?? 0) === 0;
  const existing = await env.DB.prepare(`
    SELECT id, status FROM agentsam_webhook_events
     WHERE account_id IS NULL AND provider = 'github' AND dedupe_key = ? LIMIT 1
  `).bind(dedupeKey).first();
  if (!existing?.id) return { ok: false, code: "github_unassigned_event_write_failed" };
  return { ok: true, id: existing.id, status: existing.status, duplicate };
}

async function promoteUnassignedDelivery(env, {
  deliveryId, accountId, webhookId, eventType, payload, headers, metadata, now,
}) {
  const dedupeKey = "delivery:" + deliveryId;
  const accountExisting = await env.DB.prepare(`
    SELECT id, status FROM agentsam_webhook_events
     WHERE account_id = ? AND provider = 'github' AND dedupe_key = ? LIMIT 1
  `).bind(accountId, dedupeKey).first();
  if (accountExisting?.id) return null;
  const unassigned = await env.DB.prepare(`
    SELECT id, metadata_json FROM agentsam_webhook_events
     WHERE account_id IS NULL AND provider = 'github' AND dedupe_key = ?
       AND signature_valid = 1
     LIMIT 1
  `).bind(dedupeKey).first();
  if (!unassigned?.id) return null;
  const previousMetadata = parseObject(unassigned.metadata_json);
  const nextMetadata = {
    ...previousMetadata,
    ...metadata,
    receiver: "github-app",
    account_resolution: "webhook_registration",
    recovered_from_unassigned: true,
    recovered_from_error_code: previousMetadata.reason_code || null,
    recovery_delivery_id: deliveryId,
  };
  const result = await env.DB.prepare(`
    UPDATE agentsam_webhook_events
       SET tenant_id = ?, account_id = ?, webhook_id = ?, status = 'received',
           attempt_count = COALESCE(attempt_count,1) + 1,
           payload_json = ?, headers_json = ?, metadata_json = ?,
           processing_error = NULL, processed_at_unix = NULL,
           error_code = NULL, error_message = NULL,
           payload_expires_at_unix = ?, expires_at_unix = ?
     WHERE id = ? AND account_id IS NULL AND provider = 'github' AND signature_valid = 1
  `).bind(
    accountId, accountId, webhookId, JSON.stringify(payload), JSON.stringify(headers),
    JSON.stringify(nextMetadata), now + 7 * DAY_SECONDS, now + 30 * DAY_SECONDS,
    unassigned.id,
  ).run();
  const changes = Number(result?.meta?.changes ?? result?.changes ?? 0);
  if (changes !== 1) return null;
  await env.DB.prepare(`
    UPDATE agentsam_webhooks SET last_event_at_unix = ?, updated_at_unix = ?
     WHERE id = ? AND account_id = ?
  `).bind(now, now, webhookId, accountId).run();
  return {
    id: unassigned.id, status: "received", duplicate: false, retry: true,
    recoveredFromUnassigned: true,
    previousReasonCode: previousMetadata.reason_code || null,
  };
}

async function retryRecoveredDelivery(env, {
  deliveryId, accountId, eventType, payload, headers, metadata, now,
}) {
  const existing = await env.DB.prepare(`
    SELECT id, status, error_code, metadata_json
      FROM agentsam_webhook_events
     WHERE account_id = ? AND provider = 'github' AND dedupe_key = ?
     LIMIT 1
  `).bind(accountId, "delivery:" + deliveryId).first();
  if (!existing?.id || !["ignored", "failed"].includes(existing.status)) return null;
  const previousMetadata = parseObject(existing.metadata_json);
  const wasRecovered = previousMetadata.recovered_from_unassigned === true
    || Number(previousMetadata.recovered_from_unassigned) === 1;
  const recoverableCodes = new Set([
    "github_installation_unmapped",
    "github_installation_missing",
    "github_installation_snapshot_missing",
    "github_webhook_registration_unmapped",
  ]);
  if (existing.status !== "failed" && !wasRecovered && !recoverableCodes.has(clean(existing.error_code))) return null;
  const nextMetadata = {
    ...previousMetadata,
    ...metadata,
    receiver: "github-app",
    account_resolution: "webhook_registration",
    recovered_from_unassigned: true,
    previous_reason_code: previousMetadata.reason_code || existing.error_code || null,
    replayed_from_recovery: true,
  };
  const result = await env.DB.prepare(`
    UPDATE agentsam_webhook_events
       SET status = 'received',
           attempt_count = COALESCE(attempt_count,1) + 1,
           signature_valid = 1,
           payload_json = ?, headers_json = ?, metadata_json = ?,
           error_code = NULL, error_message = NULL, processing_error = NULL,
           processed_at_unix = NULL,
           payload_expires_at_unix = ?, expires_at_unix = ?
     WHERE id = ? AND account_id = ? AND status = ?
  `).bind(
    JSON.stringify(payload), JSON.stringify(headers), JSON.stringify(nextMetadata),
    now + 7 * DAY_SECONDS, now + 30 * DAY_SECONDS, existing.id, accountId, existing.status,
  ).run();
  const changes = Number(result?.meta?.changes ?? result?.changes ?? 0);
  if (changes !== 1) return null;
  return {
    id: existing.id, status: "received", duplicate: false, retry: true,
    recoveredFromUnassigned: true,
    previousReasonCode: previousMetadata.reason_code || existing.error_code || null,
  };
}

export async function handleGitHubAppWebhook(request, env) {
  if (request.method !== "POST") return jsonResponse({ ok: false, error: "method_not_allowed" }, 405);
  if (!env?.DB?.prepare) return jsonResponse({ ok: false, error: "database_unavailable" }, 503);
  const secret = clean(env.GITHUB_WEBHOOK_SECRET);
  if (!secret) return jsonResponse({ ok: false, error: "github_webhook_secret_unavailable" }, 503);
  const expectedAppId = positiveInteger(env.GITHUB_APP_ID);
  if (!expectedAppId) return jsonResponse({ ok: false, error: "github_app_id_unavailable" }, 503);

  const deliveryId = clean(request.headers.get("x-github-delivery") || "");
  const eventType = clean(request.headers.get("x-github-event") || "").toLowerCase();
  const hookId = clean(request.headers.get("x-github-hook-id") || "");
  if (!deliveryId || deliveryId.length > 128 || !eventType || eventType.length > 100) {
    return jsonResponse({ ok: false, error: "github_webhook_headers_invalid" }, 400);
  }
  const contentLength = Number(request.headers.get("content-length") || 0);
  if (Number.isFinite(contentLength) && contentLength > MAX_WEBHOOK_BODY_BYTES) {
    return jsonResponse({ ok: false, error: "github_webhook_payload_too_large" }, 413);
  }

  let rawBody;
  try { rawBody = new Uint8Array(await request.arrayBuffer()); } catch {
    return jsonResponse({ ok: false, error: "github_webhook_body_unavailable" }, 400);
  }
  if (rawBody.byteLength > MAX_WEBHOOK_BODY_BYTES) {
    return jsonResponse({ ok: false, error: "github_webhook_payload_too_large" }, 413);
  }
  const validSignature = await verifyGitHubWebhookSignature(
    rawBody, request.headers.get("x-hub-signature-256"), secret,
  );
  if (!validSignature) {
    console.warn("github_webhook_signature_invalid", { deliveryId, eventType });
    return jsonResponse({ ok: false, error: "github_webhook_signature_invalid" }, 401);
  }

  let payload;
  try { payload = JSON.parse(new TextDecoder().decode(rawBody)); } catch {
    return jsonResponse({ ok: false, error: "github_webhook_json_invalid" }, 400);
  }
  if (!payload || typeof payload !== "object" || Array.isArray(payload)) {
    return jsonResponse({ ok: false, error: "github_webhook_payload_invalid" }, 400);
  }
  const payloadAppId = positiveInteger(payload?.installation?.app_id);
  if (payloadAppId && payloadAppId !== expectedAppId) {
    return jsonResponse({ ok: false, error: "github_webhook_app_id_mismatch" }, 403);
  }

  const headers = safeWebhookHeaders(request, deliveryId, eventType);
  const now = Math.floor(Date.now() / 1000);
  const installationId = positiveInteger(payload?.installation?.id);
  const registration = await resolveGitHubWebhookRegistration(env.DB, {
    hookId,
    appId: expectedAppId,
    endpointUrl: request.url,
  });
  if (!registration.ok) {
    const recorded = await recordUnassignedDelivery(env, {
      deliveryId, eventType, payload, headers, appId: expectedAppId, status: "ignored",
      reasonCode: registration.code,
      reasonMessage: "The signed GitHub delivery could not be matched to an account-owned App webhook registration.",
      now,
    });
    if (!recorded.ok) return jsonResponse({ ok: false, error: recorded.code }, 503);
    return jsonResponse({
      ok: true, received: true, processed: false, ignored: true,
      duplicate: recorded.duplicate, reason: registration.code, eventId: recorded.id,
    }, 202);
  }

  const webhook = registration.webhook;
  const accountId = webhook.account_id;
  await updateWebhookRegistrationFromDelivery(env.DB, webhook, { deliveryId, eventType, payload, now });
  const pluginResolution = installationId
    ? await resolveGitHubPluginInstallation(env.DB, accountId, env.GITHUB_CLIENT_ID, payload.installation?.account, { ...payload.installation, app_id: expectedAppId })
    : { ok: false, code: "github_installation_missing" };
  // A shared App webhook proves the sender, not ownership of every installation.
  if (installationId && !pluginResolution.ok) {
    const recorded = await recordUnassignedDelivery(env, {
      deliveryId, eventType, payload, headers, appId: expectedAppId, status: "ignored",
      reasonCode: pluginResolution.code,
      reasonMessage: "The signed installation could not be matched to the account's connected GitHub identity.", now,
    });
    if (!recorded.ok) return jsonResponse({ ok: false, error: recorded.code }, 503);
    return jsonResponse({ ok: true, received: true, processed: false, ignored: true,
      duplicate: recorded.duplicate, reason: pluginResolution.code, eventId: recorded.id }, 202);
  }
  const metadata = {
    receiver: "github-app",
    hook_id: hookId,
    app_id: expectedAppId,
    installation_id: installationId,
    action: clean(payload.action) || null,
    repository: clean(payload.repository?.full_name) || null,
    processing_mode: "event-ledger",
  };
  const promoted = await promoteUnassignedDelivery(env, {
    deliveryId, accountId, webhookId: webhook.id, eventType, payload, headers, metadata, now,
  });
  let claim = promoted || await insertAgentSamWebhookEvent(env, {
    accountId,
    tenantId: accountId,
    webhookId: webhook.id,
    provider: "github",
    eventType,
    providerEventId: deliveryId,
    providerObjectId: providerObjectId(payload),
    dedupeKey: "delivery:" + deliveryId,
    payload,
    headers,
    metadata,
    status: "received",
    signatureValid: true,
    providerCreatedAtUnix: unixTime(payload.created_at),
  });
  if (claim.error) {
    console.error("github_webhook_event_claim_failed", { deliveryId, code: "event_ledger_write_failed" });
    return jsonResponse({ ok: false, error: "github_webhook_event_ledger_unavailable" }, 503);
  }
  if (claim.duplicate && !claim.retry) {
    const recovered = await retryRecoveredDelivery(env, {
      deliveryId, accountId, eventType, payload, headers, metadata, now,
    });
    if (recovered) claim = recovered;
    else {
      return jsonResponse({
        ok: true, received: true, duplicate: true, status: claim.status, eventId: claim.id,
      }, claim.status === "received" ? 202 : 200);
    }
  }

  try {
    let status = "ignored";
    let errorCode = null;
    let errorMessage = null;
    let processingMetadata = {
      ...metadata,
      account_resolution: "webhook_registration",
      ...(claim.recoveredFromUnassigned ? {
        recovered_from_unassigned: true,
        previous_reason_code: claim.previousReasonCode || null,
      } : {}),
    };

    if (eventType === "ping") {
      status = "processed";
      processingMetadata.consumer = "github-app-webhook-verification";
    } else if (eventType === "installation" || eventType === "installation_repositories") {
      if (!pluginResolution.ok) {
        status = "ignored";
        errorCode = pluginResolution.code;
        errorMessage = "The delivery belongs to this AgentSam GitHub App, but no matching connected GitHub plugin installation is available to store its installation snapshot.";
      } else {
        const applied = await applyGitHubInstallationWebhook({
          DB: env.DB,
          accountId,
          pluginInstallationId: pluginResolution.owner.plugin_installation_id,
          eventType,
          action: clean(payload.action),
          payload,
          now,
        });
        if (!applied.ok) throw new Error(applied.code);
        status = "processed";
        processingMetadata = {
          ...processingMetadata,
          consumer: "plugin-installation-lifecycle",
          plugin_installation_id: pluginResolution.owner.plugin_installation_id,
          installation_status: applied.status,
          installation_account: applied.accountLogin,
          permissions_status: applied.permissionsStatus,
          repository_selection: applied.repositorySelection,
          repository_count: applied.repositoryCount,
        };
      }
    } else if (LEDGER_EVENTS.has(eventType)) {
      status = "ignored";
      errorCode = "github_event_consumer_not_configured";
      errorMessage = "The delivery was authenticated and recorded, but no downstream AgentSam consumer is configured for this event type yet.";
      processingMetadata.consumer = "event-ledger-only";
      processingMetadata.dispatch_status = "not_configured";
    } else {
      status = "ignored";
      errorCode = "github_event_unsupported";
      errorMessage = "The delivery was authenticated and recorded, but this event type has no AgentSam consumer.";
      processingMetadata.reason = "unsupported_event";
    }

    const updated = await updateAgentSamWebhookEvent(env, claim.id, {
      accountId, status, errorCode, errorMessage, metadata: processingMetadata,
    });
    if (!updated.ok || Number(updated.changes || 0) !== 1) {
      throw new Error("github_webhook_event_status_update_failed");
    }
    return jsonResponse({
      ok: true,
      received: true,
      processed: status === "processed",
      ignored: status === "ignored",
      duplicate: false,
      status,
      eventId: claim.id,
    }, status === "ignored" ? 202 : 200);
  } catch (error) {
    const message = String(error?.message || error).slice(0, 240);
    const updated = await updateAgentSamWebhookEvent(env, claim.id, {
      accountId,
      status: "failed",
      errorCode: message.startsWith("github_") ? message : "github_webhook_processing_failed",
      errorMessage: message,
      processingError: message,
    }).catch(() => ({ ok: false }));
    console.error("github_webhook_processing_failed", {
      deliveryId, eventType, eventId: claim.id, statusUpdated: updated.ok === true,
    });
    return jsonResponse({ ok: false, error: "github_webhook_processing_failed", eventId: claim.id }, 500);
  }
}
