import {
  insertAgentSamWebhookEvent,
  updateAgentSamWebhookEvent,
} from "../../../ecommerce-cms-agentsam/backend/agentsam/webhook-events.js";

const GITHUB_API = "https://api.github.com";
const GITHUB_API_VERSION = "2022-11-28";
const MAX_WEBHOOK_BODY_BYTES = 25 * 1024 * 1024;
const MAX_INSTALLATIONS = 30;
const MAX_REPOSITORY_PAGES = 1;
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
function githubHeaders(accessToken) {
  return {
    authorization: "Bearer " + accessToken,
    accept: "application/vnd.github+json",
    "x-github-api-version": GITHUB_API_VERSION,
    "user-agent": "AgentSam",
  };
}
async function requestGitHubJson(fetchImpl, url, accessToken) {
  let response;
  try {
    response = await fetchImpl(url, {
      method: "GET",
      headers: githubHeaders(accessToken),
      redirect: "error",
    });
  } catch {
    return { ok: false, code: "github_api_unreachable", status: 503 };
  }
  const data = await response.json().catch(() => null);
  if (!response.ok) {
    return {
      ok: false,
      code: response.status === 401
        ? "github_oauth_reconnect_required"
        : response.status === 403
          ? "github_api_forbidden"
          : "github_api_request_failed",
      status: response.status,
    };
  }
  return { ok: true, data };
}

async function listInstallationRepositories(fetchImpl, accessToken, installationId) {
  const repositories = [];
  let totalCount = null;
  let complete = true;
  for (let page = 1; page <= MAX_REPOSITORY_PAGES; page += 1) {
    const result = await requestGitHubJson(
      fetchImpl,
      GITHUB_API + "/user/installations/" + installationId + "/repositories?per_page=100&page=" + page,
      accessToken,
    );
    if (!result.ok) {
      return {
        repositories, repository_count: totalCount, repositories_complete: false,
        repositories_sync_status: "error", repositories_error_code: result.code,
      };
    }
    const rows = result.data?.repositories;
    if (!Array.isArray(rows)) {
      return {
        repositories, repository_count: totalCount, repositories_complete: false,
        repositories_sync_status: "error", repositories_error_code: "github_repository_list_invalid",
      };
    }
    if (Number.isFinite(Number(result.data?.total_count))) totalCount = Number(result.data.total_count);
    for (const repository of rows) {
      const id = positiveInteger(repository?.id);
      const fullName = clean(repository?.full_name);
      if (!id || !fullName || !/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(fullName)) continue;
      repositories.push({
        id, full_name: fullName, private: repository.private === true,
        default_branch: clean(repository.default_branch) || null,
      });
    }
    if (rows.length < 100) break;
    if (page === MAX_REPOSITORY_PAGES && (totalCount == null || totalCount > repositories.length)) complete = false;
  }
  if (totalCount != null && totalCount > MAX_REPOSITORY_PAGES * 100) complete = false;
  return {
    repositories,
    repository_count: totalCount ?? repositories.length,
    repositories_complete: complete,
    repositories_sync_status: complete ? "synced" : "truncated",
    repositories_error_code: null,
  };
}

export async function fetchGitHubAppInstallationSnapshots({
  accessToken, appId, fetchImpl = fetch,
}) {
  const token = clean(accessToken);
  const expectedAppId = clean(String(appId ?? ""));
  if (!token || !/^\d+$/.test(expectedAppId)) {
    return { ok: false, code: "github_app_installation_sync_configuration_missing" };
  }
  const result = await requestGitHubJson(
    fetchImpl, GITHUB_API + "/user/installations?per_page=100&page=1", token,
  );
  if (!result.ok) return result;
  const installations = result.data?.installations;
  if (!Array.isArray(installations)) {
    return { ok: false, code: "github_installation_list_invalid", status: 502 };
  }
  const totalCount = Number(result.data?.total_count ?? installations.length);
  if (installations.length > MAX_INSTALLATIONS || totalCount > MAX_INSTALLATIONS) {
    return { ok: false, code: "github_installation_listing_too_large", status: 409 };
  }

  const snapshots = [];
  for (const installation of installations) {
    const id = positiveInteger(installation?.id);
    if (!id || String(installation?.app_id ?? "") !== expectedAppId) continue;
    const account = object(installation.account);
    const repositorySnapshot = await listInstallationRepositories(fetchImpl, token, id);
    snapshots.push({
      id,
      app_id: Number(expectedAppId),
      account_id: positiveInteger(account.id) || positiveInteger(installation.target_id),
      account_login: clean(account.login) || null,
      account_type: clean(account.type) || clean(installation.target_type) || null,
      repository_selection: installation.repository_selection === "all" ? "all" : "selected",
      permissions: object(installation.permissions),
      permissions_status: "observed",
      suspended_at: installation.suspended_at || null,
      status: installation.suspended_at ? "suspended" : "active",
      created_at: installation.created_at || null,
      updated_at: installation.updated_at || null,
      last_synced_at: Math.floor(Date.now() / 1000),
      ...repositorySnapshot,
    });
  }
  return { ok: true, installations: snapshots };
}

async function updateInstallationHealth(DB, accountId, installationId, {
  healthStatus = "degraded", errorCode = null, errorMessage = null,
  now = Math.floor(Date.now() / 1000),
}) {
  await DB.prepare(
    `UPDATE agentsam_plugin_installations
     SET health_status=?,last_health_at=?,
         consecutive_failures=COALESCE(consecutive_failures,0)+1,
         last_error_code=?,last_error_message=?,updated_at=?
     WHERE id=? AND account_id=?`,
  ).bind(
    healthStatus, now, errorCode,
    errorMessage ? String(errorMessage).slice(0, 240) : null,
    now, installationId, accountId,
  ).run();
}

export async function syncGitHubAppInstallations({
  DB, accountId, pluginInstallationId, accessToken, appId,
  fetchImpl = fetch, now = Math.floor(Date.now() / 1000),
}) {
  const owner = clean(accountId);
  const installationId = clean(pluginInstallationId);
  if (!DB?.prepare || !owner || !installationId) {
    return { ok: false, code: "github_plugin_installation_required" };
  }
  const current = await DB.prepare(
    `SELECT i.id,i.account_id,i.resource_scope_json
     FROM agentsam_plugin_installations i
     JOIN agentsam_plugins p ON p.id=i.plugin_id
     WHERE i.id=? AND i.account_id=?
       AND p.plugin_key='github' AND p.provider_key='github'
       AND p.plugin_kind='oauth'
     LIMIT 1`,
  ).bind(installationId, owner).first();
  if (!current) return { ok: false, code: "github_plugin_installation_not_owned" };

  const fetched = await fetchGitHubAppInstallationSnapshots({ accessToken, appId, fetchImpl });
  if (!fetched.ok) {
    await updateInstallationHealth(DB, owner, installationId, {
      healthStatus: fetched.code === "github_oauth_reconnect_required" ? "auth_error" : "degraded",
      errorCode: fetched.code,
      errorMessage: "GitHub App installation synchronization could not be completed.",
      now,
    });
    return fetched;
  }

  for (const snapshot of fetched.installations) {
    const conflict = await DB.prepare(
      `SELECT i.id,i.account_id
       FROM agentsam_plugin_installations i
       JOIN agentsam_plugins p ON p.id=i.plugin_id
       WHERE i.id<>? AND p.plugin_key='github' AND p.provider_key='github'
         AND json_valid(i.resource_scope_json)
         AND EXISTS (
           SELECT 1 FROM json_each(i.resource_scope_json,'$.github_app_installations') AS linked
           WHERE CAST(json_extract(linked.value,'$.id') AS TEXT)=?
         )
       LIMIT 1`,
    ).bind(installationId, String(snapshot.id)).first();
    if (conflict) {
      await updateInstallationHealth(DB, owner, installationId, {
        errorCode: "github_app_installation_already_linked",
        errorMessage: "This GitHub App installation is already associated with another AgentSam connection.",
        now,
      });
      return { ok: false, code: "github_app_installation_already_linked" };
    }
  }

  const scope = parseObject(current.resource_scope_json);
  const previouslyKnown = Array.isArray(scope.github_app_installations)
    ? scope.github_app_installations.map(row => object(row))
    : [];
  const fetchedIds = new Set(fetched.installations.map(row => String(row.id)));
  const retainedNotVisible = previouslyKnown
    .filter(row => !fetchedIds.has(String(row.id)))
    .map(row => ({
      ...row,
      status: row.status === "deleted" ? "deleted" : "not_visible",
      sync_status: row.status === "deleted" ? "deleted" : "not_returned_by_current_github_user",
      last_synced_at: now,
    }));
  const snapshots = [
    ...fetched.installations.map(row => ({ ...row, last_synced_at: now })),
    ...retainedNotVisible,
  ];
  const activeCount = snapshots.filter(row => row.status === "active").length;
  const repositorySyncFailed = fetched.installations.some(row => row.repositories_sync_status === "error");
  const repositorySyncComplete = fetched.installations.every(row => row.repositories_complete === true);
  const healthStatus = activeCount > 0 && !repositorySyncFailed ? "healthy" : "degraded";
  const errorCode = snapshots.length === 0
    ? "github_app_installation_missing"
    : activeCount === 0 && retainedNotVisible.some(row => row.status === "not_visible")
      ? "github_app_installation_not_visible"
      : activeCount === 0
        ? "github_app_installation_unavailable"
        : repositorySyncFailed
          ? "github_repository_scope_sync_failed"
          : null;
  const errorMessage = errorCode === "github_app_installation_missing"
    ? "GitHub OAuth is connected, but this account has no installation of the AgentSam GitHub App."
    : errorCode === "github_app_installation_not_visible"
      ? "A previously linked GitHub App installation is no longer visible to this GitHub user. Its ownership is retained until GitHub confirms deletion or the connection is explicitly changed."
      : errorCode === "github_app_installation_unavailable"
        ? "No active AgentSam GitHub App installation was returned by GitHub."
        : errorCode === "github_repository_scope_sync_failed"
          ? "The GitHub App installation was found, but its repository selection could not be synchronized."
          : null;

  scope.github_app_installations = snapshots;
  scope.github_app_installations_synced_at = now;
  await DB.prepare(
    `UPDATE agentsam_plugin_installations
     SET resource_scope_json=?,health_status=?,last_health_at=?,
         last_healthy_at=CASE WHEN ?='healthy' THEN ? ELSE last_healthy_at END,
         consecutive_failures=CASE WHEN ?='healthy' THEN 0 ELSE COALESCE(consecutive_failures,0)+1 END,
         last_error_code=?,last_error_message=?,updated_at=?
     WHERE id=? AND account_id=?`,
  ).bind(
    JSON.stringify(scope), healthStatus, now, healthStatus, now, healthStatus,
    errorCode, errorMessage, now, installationId, owner,
  ).run();

  return {
    ok: true,
    healthStatus,
    installationCount: fetched.installations.length,
    activeInstallationCount: activeCount,
    repositorySyncComplete,
    installations: fetched.installations.map(row => ({
      id: row.id,
      accountLogin: row.account_login,
      accountType: row.account_type,
      status: row.status,
      repositorySelection: row.repository_selection,
      repositoryCount: row.repository_count,
      repositoriesComplete: row.repositories_complete,
      permissions: row.permissions,
      permissionsStatus: row.permissions_status,
    })),
  };
}

export async function resolveGitHubInstallationOwner(DB, githubInstallationId) {
  const id = positiveInteger(githubInstallationId);
  if (!DB?.prepare || !id) return { ok: false, code: "github_installation_id_invalid" };
  const result = await DB.prepare(
    `SELECT i.id AS plugin_installation_id,i.account_id,i.resource_scope_json
     FROM agentsam_plugin_installations i
     JOIN agentsam_plugins p ON p.id=i.plugin_id
     WHERE p.plugin_key='github' AND p.provider_key='github'
       AND p.plugin_kind='oauth'
       AND i.enabled=1 AND i.setup_status='connected'
       AND json_valid(i.resource_scope_json)
       AND EXISTS (
         SELECT 1 FROM json_each(i.resource_scope_json,'$.github_app_installations') AS linked
         WHERE CAST(json_extract(linked.value,'$.id') AS TEXT)=?
       )
     LIMIT 3`,
  ).bind(String(id)).all();
  const rows = result?.results || [];
  if (rows.length === 0) return { ok: false, code: "github_installation_unmapped" };
  if (rows.length > 1) return { ok: false, code: "github_installation_mapping_ambiguous" };
  return { ok: true, owner: rows[0] };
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
        id, full_name: fullName, private: row.private === true,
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
  const row = await DB.prepare(
    `SELECT i.id,i.resource_scope_json
     FROM agentsam_plugin_installations i
     JOIN agentsam_plugins p ON p.id=i.plugin_id
     WHERE i.id=? AND i.account_id=?
       AND p.plugin_key='github' AND p.provider_key='github'
       AND p.plugin_kind='oauth'
     LIMIT 1`,
  ).bind(pluginInstallationId, accountId).first();
  if (!row) return { ok: false, code: "github_plugin_installation_not_owned" };

  const scope = parseObject(row.resource_scope_json);
  const installations = Array.isArray(scope.github_app_installations)
    ? scope.github_app_installations.map(item => object(item))
    : [];
  const index = installations.findIndex(item => String(item.id) === String(installationId));
  if (index < 0) return { ok: false, code: "github_installation_snapshot_missing" };

  const current = installations[index];
  const incoming = object(payload.installation);
  let next = {
    ...current,
    account_id: positiveInteger(incoming.account?.id) || current.account_id || null,
    account_login: clean(incoming.account?.login) || current.account_login || null,
    account_type: clean(incoming.account?.type) || current.account_type || null,
    repository_selection: incoming.repository_selection === "all"
      ? "all"
      : incoming.repository_selection === "selected"
        ? "selected"
        : current.repository_selection,
    permissions: Object.keys(object(incoming.permissions)).length
      ? object(incoming.permissions)
      : current.permissions || {},
    suspended_at: Object.prototype.hasOwnProperty.call(incoming, "suspended_at")
      ? incoming.suspended_at
      : current.suspended_at ?? null,
    status: installationStatus(current, action, incoming),
    last_event_at: now,
    last_event_type: eventType,
    last_event_action: action || null,
  };
  if (eventType === "installation" && (action === "created" || action === "new_permissions_accepted")) {
    next.permissions_status = "accepted";
    next.permissions_updated_at = now;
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
  next.last_synced_at = now;
  installations[index] = next;
  scope.github_app_installations = installations;
  scope.github_app_installations_synced_at = now;

  const activeCount = installations.filter(item => item.status === "active").length;
  const healthStatus = activeCount > 0 ? "healthy" : "degraded";
  const errorCode = activeCount > 0 ? null : "github_app_installation_unavailable";
  const errorMessage = activeCount > 0
    ? null
    : "No active GitHub App installation is currently associated with this connection.";
  await DB.prepare(
    `UPDATE agentsam_plugin_installations
     SET resource_scope_json=?,health_status=?,last_health_at=?,
         last_healthy_at=CASE WHEN ?='healthy' THEN ? ELSE last_healthy_at END,
         consecutive_failures=CASE WHEN ?='healthy' THEN 0 ELSE COALESCE(consecutive_failures,0)+1 END,
         last_error_code=?,last_error_message=?,updated_at=?
     WHERE id=? AND account_id=?`,
  ).bind(
    JSON.stringify(scope), healthStatus, now, healthStatus, now, healthStatus,
    errorCode, errorMessage, now, pluginInstallationId, accountId,
  ).run();
  return {
    ok: true,
    healthStatus,
    status: next.status,
    permissionsStatus: next.permissions_status || "observed",
    repositorySelection: next.repository_selection || null,
    repositoryCount: next.repository_count ?? null,
    repositoriesComplete: next.repositories_complete === true,
  };
}

function hexToBytes(value) {
  const bytes = new Uint8Array(value.length / 2);
  for (let index = 0; index < bytes.length; index += 1) {
    bytes[index] = Number.parseInt(value.slice(index * 2, index * 2 + 2), 16);
  }
  return bytes;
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
    return await crypto.subtle.verify("HMAC", key, hexToBytes(match[1]), body);
  } catch {
    return false;
  }
}

function safeWebhookHeaders(request, deliveryId, eventType) {
  return {
    "x-github-delivery": deliveryId,
    "x-github-event": eventType,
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
  deliveryId, eventType, payload, headers, status = "ignored",
  reasonCode = null, reasonMessage = null, now = Math.floor(Date.now() / 1000),
}) {
  const retention = status === "ignored"
    ? { payloadExpiresAt: now + 3 * DAY_SECONDS, expiresAt: now + 14 * DAY_SECONDS }
    : { payloadExpiresAt: now + 7 * DAY_SECONDS, expiresAt: now + 30 * DAY_SECONDS };
  const metadata = {
    receiver: "github-app",
    account_resolution: reasonCode ? "unassigned" : "not_required",
    reason_code: reasonCode,
    installation_id: positiveInteger(payload?.installation?.id),
    action: clean(payload?.action) || null,
  };
  const dedupeKey = "delivery:" + deliveryId;
  const insert = await env.DB.prepare(
    `INSERT INTO agentsam_webhook_events (
       tenant_id,account_id,provider,event_type,event_id,status,signature_valid,
       metadata_json,processing_error,received_at_unix,processed_at_unix,
       provider_event_id,provider_object_id,dedupe_key,attempt_count,
       payload_json,headers_json,error_code,error_message,provider_created_at_unix,
       payload_expires_at_unix,expires_at_unix
     ) VALUES (?,NULL,?,?,?,?,1,?,?,?,?,?,?,?,1,?,?,?,?,?,?,?)
     ON CONFLICT DO NOTHING`,
  ).bind(
    UNASSIGNED_TENANT_ID, "github", eventType, deliveryId, status,
    JSON.stringify(metadata), reasonMessage, now, now, deliveryId,
    providerObjectId(payload), dedupeKey, JSON.stringify(payload),
    JSON.stringify(headers), reasonCode, reasonMessage, unixTime(payload?.created_at),
    retention.payloadExpiresAt, retention.expiresAt,
  ).run();
  const duplicate = Number(insert?.meta?.changes ?? insert?.changes ?? 0) === 0;
  const existing = await env.DB.prepare(
    `SELECT id,status FROM agentsam_webhook_events
     WHERE account_id IS NULL AND provider='github' AND dedupe_key=? LIMIT 1`,
  ).bind(dedupeKey).first();
  if (!existing?.id) return { ok: false, code: "github_unassigned_event_write_failed" };
  return { ok: true, id: existing.id, status: existing.status, duplicate };
}

export async function handleGitHubAppWebhook(request, env) {
  if (request.method !== "POST") return jsonResponse({ ok: false, error: "method_not_allowed" }, 405);
  if (!env?.DB?.prepare) return jsonResponse({ ok: false, error: "database_unavailable" }, 503);
  const secret = clean(env.GITHUB_WEBHOOK_SECRET);
  if (!secret) return jsonResponse({ ok: false, error: "github_webhook_secret_unavailable" }, 503);

  const deliveryId = clean(request.headers.get("x-github-delivery") || "");
  const eventType = clean(request.headers.get("x-github-event") || "").toLowerCase();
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

  const headers = safeWebhookHeaders(request, deliveryId, eventType);
  const now = Math.floor(Date.now() / 1000);
  const installationId = positiveInteger(payload?.installation?.id);

  if (eventType === "ping") {
    const recorded = await recordUnassignedDelivery(env, {
      deliveryId, eventType, payload, headers, status: "processed", now,
    });
    if (!recorded.ok) return jsonResponse({ ok: false, error: recorded.code }, 503);
    return jsonResponse({
      ok: true, received: true, processed: true,
      duplicate: recorded.duplicate, eventId: recorded.id,
    });
  }

  if (!installationId) {
    const recorded = await recordUnassignedDelivery(env, {
      deliveryId, eventType, payload, headers, status: "ignored",
      reasonCode: "github_installation_missing",
      reasonMessage: "This GitHub App event did not include an installation identity.",
      now,
    });
    if (!recorded.ok) return jsonResponse({ ok: false, error: recorded.code }, 503);
    return jsonResponse({
      ok: true, received: true, processed: false, ignored: true,
      duplicate: recorded.duplicate, reason: "github_installation_missing", eventId: recorded.id,
    }, 202);
  }

  const resolution = await resolveGitHubInstallationOwner(env.DB, installationId);
  if (!resolution.ok) {
    const recorded = await recordUnassignedDelivery(env, {
      deliveryId, eventType, payload, headers, status: "ignored",
      reasonCode: resolution.code,
      reasonMessage: resolution.code === "github_installation_mapping_ambiguous"
        ? "More than one AgentSam account claims this GitHub App installation."
        : "The GitHub App installation has not been synchronized to an AgentSam account.",
      now,
    });
    if (!recorded.ok) return jsonResponse({ ok: false, error: recorded.code }, 503);
    return jsonResponse({
      ok: true, received: true, processed: false, ignored: true,
      duplicate: recorded.duplicate, reason: resolution.code, eventId: recorded.id,
    }, 202);
  }

  const accountId = resolution.owner.account_id;
  const claim = await insertAgentSamWebhookEvent(env, {
    accountId, tenantId: accountId, provider: "github", eventType,
    providerEventId: deliveryId,
    providerObjectId: providerObjectId(payload),
    dedupeKey: "delivery:" + deliveryId,
    payload, headers,
    metadata: {
      receiver: "github-app",
      installation_id: installationId,
      action: clean(payload.action) || null,
      repository: clean(payload.repository?.full_name) || null,
      processing_mode: "event-ledger",
    },
    status: "received", signatureValid: true,
    providerCreatedAtUnix: unixTime(payload.created_at),
  });
  if (claim.error) {
    console.error("github_webhook_event_claim_failed", { deliveryId, code: "event_ledger_write_failed" });
    return jsonResponse({ ok: false, error: "github_webhook_event_ledger_unavailable" }, 503);
  }
  if (claim.duplicate && !claim.retry) {
    return jsonResponse({
      ok: true, received: true, duplicate: true, status: claim.status, eventId: claim.id,
    }, claim.status === "received" ? 202 : 200);
  }

  try {
    let status = "ignored";
    let errorCode = null;
    let errorMessage = null;
    let processingMetadata = {
      receiver: "github-app",
      installation_id: installationId,
      action: clean(payload.action) || null,
      repository: clean(payload.repository?.full_name) || null,
    };

    if (eventType === "installation" || eventType === "installation_repositories") {
      const applied = await applyGitHubInstallationWebhook({
        DB: env.DB, accountId,
        pluginInstallationId: resolution.owner.plugin_installation_id,
        eventType, action: clean(payload.action), payload, now,
      });
      if (!applied.ok) throw new Error(applied.code);
      status = "processed";
      processingMetadata = {
        ...processingMetadata,
        consumer: "plugin-installation-lifecycle",
        installation_status: applied.status,
        permissions_status: applied.permissionsStatus,
        repository_selection: applied.repositorySelection,
        repository_count: applied.repositoryCount,
      };
    } else if (LEDGER_EVENTS.has(eventType)) {
      // Recording a delivery is not the same as executing its downstream
      // domain action. Keep the ledger row, but do not claim a push, PR, or CI
      // event was processed until its consumer is actually wired.
      status = "ignored";
      errorCode = "github_event_consumer_not_configured";
      errorMessage = "The delivery was authenticated and recorded, but no downstream consumer is configured for this event type.";
      processingMetadata.consumer = "event-ledger-only";
      processingMetadata.dispatch_status = "not_configured";
    } else {
      status = "ignored";
      errorCode = "github_event_unsupported";
      errorMessage = "The delivery was authenticated and recorded, but this event type is not supported by AgentSam.";
      processingMetadata.reason = "unsupported_event";
    }

    const updated = await updateAgentSamWebhookEvent(env, claim.id, {
      accountId, status, errorCode, errorMessage, metadata: processingMetadata,
    });
    if (!updated.ok || Number(updated.changes || 0) !== 1) {
      throw new Error("github_webhook_event_status_update_failed");
    }
    return jsonResponse({
      ok: true, received: true, processed: status === "processed",
      ignored: status === "ignored", duplicate: false, status, eventId: claim.id,
    });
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
