import {
  getGitHubAppInfo,
  redeliverGitHubAppWebhookDelivery,
  syncGitHubAppInstallations,
} from './github-app-service.js';
import { resolveGithubConnectorAccess } from './connector-oauth.js';

function clean(value) { return String(value ?? '').trim(); }
function object(value) { return value && typeof value === 'object' && !Array.isArray(value) ? value : {}; }
function parseObject(value) {
  if (value && typeof value === 'object' && !Array.isArray(value)) return value;
  try { return object(JSON.parse(String(value || '{}'))); } catch { return {}; }
}
function parseArray(value) {
  try { const parsed = JSON.parse(String(value || '[]')); return Array.isArray(parsed) ? parsed : []; }
  catch { return []; }
}
function number(value) { const parsed = Number(value); return Number.isFinite(parsed) ? parsed : 0; }
function json(body, status = 200) {
  return Response.json(body, { status, headers: { 'cache-control': 'no-store' } });
}
function safeInstallation(item) {
  const row = object(item);
  return {
    id: number(row.id),
    appId: number(row.app_id),
    accountId: number(row.account_id),
    accountLogin: clean(row.account_login),
    accountType: clean(row.account_type),
    repositorySelection: clean(row.repository_selection) || 'unknown',
    status: clean(row.status) || 'unknown',
    suspendedAt: row.suspended_at || null,
    permissions: object(row.permissions),
    permissionsStatus: clean(row.permissions_status) || 'observed',
    repositoryCount: row.repository_count == null ? null : number(row.repository_count),
    repositoriesComplete: row.repositories_complete === true,
    repositoriesSyncStatus: clean(row.repositories_sync_status) || 'pending',
    repositoriesErrorCode: clean(row.repositories_error_code) || null,
    lastSyncedAt: number(row.last_synced_at) || null,
    lastEventAt: number(row.last_event_at) || null,
  };
}
function safeApp(appInfo) {
  if (!appInfo) return null;
  const webhook = object(appInfo.webhook);
  return {
    id: number(appInfo.id),
    name: clean(appInfo.name),
    slug: clean(appInfo.slug),
    htmlUrl: clean(appInfo.html_url),
    owner: clean(appInfo.owner?.login),
    permissions: object(appInfo.permissions),
    events: Array.isArray(appInfo.events) ? appInfo.events.map(clean).filter(Boolean).sort() : [],
    webhook: {
      active: typeof webhook.active === 'boolean' ? webhook.active : null,
      url: clean(webhook.url) || null,
      events: Array.isArray(webhook.events) ? webhook.events.map(clean).filter(Boolean).sort() : [],
    },
  };
}
function safeDelivery(row) {
  const metadata = parseObject(row.metadata_json);
  return {
    id: clean(row.id),
    deliveryId: clean(row.provider_event_id),
    eventType: clean(row.event_type),
    action: row.account_id ? clean(metadata.action) || null : null,
    repository: row.account_id ? clean(metadata.repository) || null : null,
    installationId: row.account_id ? number(metadata.installation_id) || null : null,
    status: clean(row.status),
    accountMapped: Boolean(row.account_id),
    signatureValid: Number(row.signature_valid) === 1,
    attemptCount: number(row.attempt_count),
    errorCode: clean(row.error_code) || null,
    errorMessage: clean(row.error_message) || null,
    recoveredFromUnassigned: metadata.recovered_from_unassigned === true || Number(metadata.recovered_from_unassigned) === 1,
    receivedAt: number(row.received_at_unix) || null,
    processedAt: number(row.processed_at_unix) || null,
    redeliverable: Boolean(row.account_id)
      && Number(row.signature_valid) === 1
      && Boolean(clean(row.provider_event_id))
      && (row.status === 'failed'
        || metadata.recovered_from_unassigned === true
        || Number(metadata.recovered_from_unassigned) === 1
        || ['github_installation_unmapped', 'github_installation_missing', 'github_installation_snapshot_missing'].includes(clean(row.error_code))),
  };
}

export async function loadPluginInstallation(DB, accountId, clientId) {
  const owner = clean(accountId);
  const oauthClientId = clean(clientId);
  if (!DB?.prepare || !owner || !oauthClientId) return null;
  return DB.prepare(`
    SELECT i.id, i.account_id, i.resource_scope_json, i.enabled, i.setup_status, i.health_status,
           i.last_health_at, i.last_healthy_at, i.last_error_code, i.last_error_message,
           g.provider_account_id
      FROM agentsam_plugin_installations i
      JOIN agentsam_plugins p ON p.id = i.plugin_id
      JOIN agentsam_plugin_oauth_grants g
        ON g.installation_id = i.id AND g.account_id = i.account_id
     WHERE i.account_id = ? AND p.plugin_key = 'github' AND p.provider_key = 'github'
       AND p.plugin_kind = 'oauth' AND i.setup_status IN ('connected','disabled')
       AND g.provider_key = 'github' AND g.grant_kind = 'provider' AND g.revoked_at IS NULL
       AND COALESCE(g.client_id, json_extract(g.metadata_json, '$.oauth_client_id')) = ?
     ORDER BY CASE WHEN json_valid(i.resource_scope_json) = 1 AND json_extract(i.resource_scope_json, '$.provider') = 'github' THEN 0 ELSE 1 END,
              CASE WHEN i.setup_status = 'connected' THEN 0 ELSE 1 END,
              i.updated_at DESC, g.updated_at DESC
     LIMIT 1
  `).bind(owner, oauthClientId).first();
}

async function loadSettings(env, accountId, fetchImpl = fetch) {
  if (!env?.DB?.prepare || !clean(accountId)) {
    throw Object.assign(new Error('github_app_settings_context_invalid'), { code: 'github_app_settings_context_invalid', status: 400 });
  }
  const appId = clean(env.GITHUB_APP_ID);
  // Each independently owned evidence source can fail without hiding the other
  // successfully retrieved data. Use stable section-level errors; never leak D1
  // exception text or convert unavailable evidence into a successful empty scan.
  const [connectionResult, webhookResult] = await Promise.allSettled([
    Promise.resolve().then(() => loadPluginInstallation(env.DB, accountId, env.GITHUB_CLIENT_ID)),
    Promise.resolve().then(() => env.DB.prepare(`
      SELECT id, provider_webhook_id, provider_resource_id, endpoint_url, events_json, status,
             last_verified_at_unix, last_event_at_unix, last_error_code, last_error_message, metadata_json
        FROM agentsam_webhooks
       WHERE account_id = ? AND provider = 'github' AND provider_resource_id = ?
       ORDER BY updated_at_unix DESC LIMIT 2
    `).bind(accountId, appId).all()),
  ]);
  const plugin = connectionResult.status === 'fulfilled' ? connectionResult.value : null;
  const connectionError = connectionResult.status === 'rejected'
    ? 'github_plugin_connection_snapshot_unavailable' : null;
  const webhookRows = webhookResult.status === 'fulfilled' ? webhookResult.value : null;
  const webhookList = webhookRows?.results || [];
  const webhookRow = webhookList.length === 1 ? webhookList[0] : null;
  const webhookRegistrationError = webhookResult.status === 'rejected'
    ? 'github_webhook_registration_unavailable'
    : webhookList.length > 1 ? 'github_webhook_registration_ambiguous' : null;
  const scope = parseObject(plugin?.resource_scope_json);
  const installations = Array.isArray(scope.github_app_installations)
    ? scope.github_app_installations.map(safeInstallation).sort((a, b) => a.accountLogin.localeCompare(b.accountLogin))
    : [];

  let appInfo = null;
  let appError = null;
  try { appInfo = await getGitHubAppInfo(env, fetchImpl); }
  catch (error) { appError = clean(error?.code) || 'github_app_unavailable'; }

  const since = Math.floor(Date.now() / 1000) - 30 * 86400;
  const hookId = clean(webhookRow?.provider_webhook_id);
  const registeredAppId = clean(webhookRow?.provider_resource_id);
  const eventWhere = `provider = 'github' AND received_at_unix >= ? AND (
    (account_id = ? AND signature_valid = 1 AND json_valid(metadata_json) = 1
      AND CAST(json_extract(metadata_json, '$.app_id') AS TEXT) = ?
      AND CAST(json_extract(metadata_json, '$.hook_id') AS TEXT) = ?)
    OR (
      account_id IS NULL
      AND signature_valid = 1
      AND ? != ''
      AND json_valid(metadata_json) = 1
      AND json_extract(metadata_json, '$.receiver') = 'github-app'
      AND CAST(json_extract(metadata_json, '$.app_id') AS TEXT) = ?
      AND CAST(json_extract(metadata_json, '$.hook_id') AS TEXT) = ?
    )
  )`;
  let groups = null;
  let recentRows = null;
  let deliveriesError = null;
  if (!hookId || !registeredAppId) {
    deliveriesError = webhookRegistrationError || 'github_webhook_registration_missing';
  } else {
    try {
      [groups, recentRows] = await Promise.all([
    env.DB.prepare(`
      SELECT CASE WHEN account_id = ? THEN 'account_mapped' ELSE 'unassigned' END AS ownership,
             status, COUNT(*) AS total
        FROM agentsam_webhook_events
       WHERE ${eventWhere}
       GROUP BY ownership, status
    `).bind(accountId, since, accountId, registeredAppId, hookId, hookId, registeredAppId, hookId).all(),
    env.DB.prepare(`
      SELECT id, account_id, event_type, provider_event_id, status, signature_valid,
             attempt_count, error_code, error_message, received_at_unix, processed_at_unix, metadata_json
        FROM agentsam_webhook_events
       WHERE ${eventWhere}
       ORDER BY received_at_unix DESC LIMIT 25
    `).bind(since, accountId, registeredAppId, hookId, hookId, registeredAppId, hookId).all(),
      ]);
    } catch {
      deliveriesError = 'github_webhook_deliveries_unavailable';
    }
  }
  const totals = {
    accountMapped: { total: 0, received: 0, processed: 0, failed: 0, ignored: 0, no_consumer: 0 },
    unassigned: { total: 0, received: 0, processed: 0, failed: 0, ignored: 0, no_consumer: 0 },
  };
  for (const row of groups?.results || []) {
    const bucket = row.ownership === 'account_mapped' ? totals.accountMapped : totals.unassigned;
    const count = number(row.total);
    bucket.total += count;
    if (Object.prototype.hasOwnProperty.call(bucket, row.status)) bucket[row.status] += count;
  }
  const webhookMetadata = parseObject(webhookRow?.metadata_json);
  const webhook = webhookRow ? {
    id: clean(webhookRow.id),
    hookId: clean(webhookRow.provider_webhook_id),
    appId: clean(webhookRow.provider_resource_id),
    endpointUrl: clean(webhookRow.endpoint_url),
    status: clean(webhookRow.status),
    events: parseArray(webhookRow.events_json),
    lastVerifiedAt: number(webhookRow.last_verified_at_unix) || null,
    lastEventAt: number(webhookRow.last_event_at_unix) || null,
    lastErrorCode: clean(webhookRow.last_error_code) || null,
    lastErrorMessage: clean(webhookRow.last_error_message) || null,
    verification: clean(webhookMetadata.subscription_verification) || null,
    secretConfigured: Boolean(clean(env.GITHUB_WEBHOOK_SECRET)),
  } : null;
  return {
    ok: true,
    app: safeApp(appInfo),
    appError,
    connection: plugin ? {
      pluginInstallationId: clean(plugin.id),
      setupStatus: clean(plugin.setup_status),
      healthStatus: clean(plugin.health_status),
      lastHealthAt: number(plugin.last_health_at) || null,
      lastHealthyAt: number(plugin.last_healthy_at) || null,
      lastErrorCode: clean(plugin.last_error_code) || null,
      lastErrorMessage: clean(plugin.last_error_message) || null,
    } : null,
    connectionError,
    installations,
    webhook,
    webhookRegistrationError,
    deliveriesError,
    deliveries: deliveriesError ? null : {
      windowDays: 30,
      accountMapped: totals.accountMapped,
      unassigned: totals.unassigned,
      recent: (recentRows?.results || []).map(safeDelivery),
    },
  };
}

export async function handleGitHubAppSettingsRequest(request, env, accountId, options = {}) {
  const url = new URL(request.url);
  const fetchImpl = options.fetchImpl || fetch;
  if (request.method === 'GET' && url.pathname === '/api/settings/github-app') {
    try { return json(await loadSettings(env, accountId, fetchImpl)); }
    catch (error) {
      const code = clean(error?.code) || 'github_app_settings_unavailable';
      return json({ ok: false, error: code }, Number(error?.status) || 503);
    }
  }
  if (request.method === 'POST' && url.pathname === '/api/settings/github-app/sync') {
    try {
      const plugin = await loadPluginInstallation(env.DB, accountId, env.GITHUB_CLIENT_ID);
      if (!plugin || !['connected','disabled'].includes(plugin.setup_status)) {
        return json({ ok: false, error: 'github_plugin_connection_required' }, 409);
      }
      const connectorUserId = accountId;
      const access = await (options.resolveAccess || resolveGithubConnectorAccess)(
        env, connectorUserId, clean(plugin.provider_account_id), { fetchImpl, allowDisabled: true },
      );
      if (!access?.ok || !clean(access.accessToken)) {
        const code = clean(access?.code) || 'github_oauth_credential_unavailable';
        throw Object.assign(new Error(code), { code, status: code.includes('unavailable') ? 503 : 409 });
      }
      const sync = await syncGitHubAppInstallations({
        env, accountId, pluginInstallationId: plugin.id,
        userAccessToken: access.accessToken, fetchImpl,
      });
      const settings = await loadSettings(env, accountId, fetchImpl);
      return json({ ...settings, sync });
    } catch (error) {
      const code = clean(error?.code) || 'github_app_sync_failed';
      return json({ ok: false, error: code }, Number(error?.status) || 502);
    }
  }
  const redeliver = /^\/api\/settings\/github-app\/deliveries\/([A-Za-z0-9-]{1,128})\/redeliver$/.exec(url.pathname);
  if (request.method === 'POST' && redeliver) {
    try {
      const webhook = await env.DB.prepare(`
        SELECT id, provider_webhook_id, provider_resource_id
          FROM agentsam_webhooks
         WHERE account_id = ? AND provider = 'github' AND provider_resource_id = ?
         ORDER BY updated_at_unix DESC LIMIT 2
      `).bind(accountId, clean(env.GITHUB_APP_ID)).all();
      const webhookRows = webhook?.results || [];
      if (webhookRows.length !== 1) return json({ ok: false, error: webhookRows.length ? 'github_webhook_registration_ambiguous' : 'github_webhook_registration_missing' }, 404);
      const registration = webhookRows[0];
      const ownedDelivery = await env.DB.prepare(`
        SELECT e.id
          FROM agentsam_webhook_events e
         WHERE e.provider = 'github'
           AND e.provider_event_id = ?
           AND e.account_id = ?
           AND e.signature_valid = 1
           AND e.webhook_id = ?
         LIMIT 1
      `).bind(redeliver[1], accountId, registration.id).first();
      if (!ownedDelivery?.id) return json({ ok: false, error: 'github_webhook_delivery_not_owned' }, 404);
      const result = await redeliverGitHubAppWebhookDelivery(env, accountId, redeliver[1], fetchImpl);
      return json({ ok: true, ...result }, 202);
    } catch (error) {
      const code = clean(error?.code) || 'github_webhook_redelivery_failed';
      return json({ ok: false, error: code }, Number(error?.status) || 502);
    }
  }
  return json({ ok: false, error: 'not_found' }, 404);
}
