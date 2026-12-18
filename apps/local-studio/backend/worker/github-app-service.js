import { createPrivateKey, createSign } from 'node:crypto';

const GITHUB_API = 'https://api.github.com';
const GITHUB_API_VERSION = '2022-11-28';
const DEFAULT_GITHUB_WEBHOOK_URL = 'https://agentsam.inneranimalmedia.com/api/webhooks/github';
const MAX_INSTALLATION_PAGES = 10;
const MAX_REPOSITORY_PAGES = 20;

function clean(value) {
  return String(value ?? '').trim();
}
function object(value) {
  return value && typeof value === 'object' && !Array.isArray(value) ? value : {};
}
function parseObject(value) {
  if (value && typeof value === 'object' && !Array.isArray(value)) return value;
  try {
    const parsed = JSON.parse(String(value || '{}'));
    return object(parsed);
  } catch {
    return {};
  }
}
function parseArray(value) {
  try {
    const parsed = JSON.parse(String(value || '[]'));
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}
function positiveInteger(value) {
  const parsed = Number(value);
  return Number.isSafeInteger(parsed) && parsed > 0 ? parsed : null;
}
function base64url(value) {
  return Buffer.from(typeof value === 'string' ? value : JSON.stringify(value)).toString('base64url');
}
function normalizePrivateKey(value) {
  return clean(value).replace(/\\n/g, '\n');
}
function normalizeUrl(value) {
  try {
    const url = new URL(String(value || ''));
    return `${url.origin}${url.pathname}`.replace(/\/$/, '');
  } catch {
    return '';
  }
}
function nextPageUrl(response) {
  const link = response?.headers?.get?.('Link') || '';
  const next = link.split(',').map(part => part.trim()).find(part => /rel="next"/.test(part));
  return next?.match(/<([^>]+)>/)?.[1] || '';
}

export class GitHubAppError extends Error {
  constructor(code, message = code, status = 502, details = null) {
    super(message);
    this.name = 'GitHubAppError';
    this.code = code;
    this.status = status;
    this.details = details;
  }
}

export function createGitHubAppJwt(env, nowSeconds = Math.floor(Date.now() / 1000)) {
  const appId = clean(env?.GITHUB_APP_ID);
  const privateKeyPem = normalizePrivateKey(env?.GITHUB_APP_PRIVATE_KEY);
  if (!/^\d+$/.test(appId)) {
    throw new GitHubAppError('github_app_id_missing', 'GitHub App ID is not configured', 503);
  }
  if (!privateKeyPem.includes('BEGIN') || !privateKeyPem.includes('PRIVATE KEY')) {
    throw new GitHubAppError('github_app_private_key_missing', 'GitHub App private key is not configured', 503);
  }
  const header = base64url({ alg: 'RS256', typ: 'JWT' });
  const payload = base64url({ iss: appId, iat: nowSeconds - 60, exp: nowSeconds + 540 });
  const unsigned = `${header}.${payload}`;
  try {
    const signer = createSign('RSA-SHA256');
    signer.update(unsigned);
    signer.end();
    const signature = signer.sign(createPrivateKey(privateKeyPem)).toString('base64url');
    return `${unsigned}.${signature}`;
  } catch (error) {
    throw new GitHubAppError('github_app_jwt_sign_failed', 'GitHub App JWT signing failed', 503, {
      cause: String(error?.message || error),
    });
  }
}

async function githubJson(fetchImpl, url, { token, method = 'GET', body = null } = {}) {
  const headers = {
    Accept: 'application/vnd.github+json',
    'X-GitHub-Api-Version': GITHUB_API_VERSION,
    'User-Agent': 'AgentSam-Platform',
    Authorization: `Bearer ${token}`,
  };
  if (body !== null) headers['Content-Type'] = 'application/json';
  let response;
  try {
    response = await fetchImpl(url, {
      method,
      headers,
      ...(body !== null ? { body: JSON.stringify(body) } : {}),
      redirect: 'error',
      signal: AbortSignal.timeout(15000),
    });
  } catch (error) {
    throw new GitHubAppError('github_api_unreachable', 'GitHub API could not be reached', 502, {
      cause: String(error?.message || error),
    });
  }
  const data = await response.json().catch(() => ({}));
  if (!response.ok) {
    const providerMessage = clean(data?.message) || `GitHub API returned ${response.status}`;
    const code = response.status === 401 ? 'github_app_auth_failed'
      : response.status === 403 ? 'github_app_permission_denied'
      : response.status === 404 ? 'github_resource_not_found'
      : 'github_api_request_failed';
    throw new GitHubAppError(code, providerMessage, response.status, {
      providerStatus: response.status,
      providerCode: data?.documentation_url || null,
    });
  }
  return { data: data ?? {}, response };
}

export async function getGitHubAppInfo(env, fetchImpl = fetch) {
  const jwt = createGitHubAppJwt(env);
  const { data } = await githubJson(fetchImpl, `${GITHUB_API}/app`, { token: jwt });
  const expectedId = Number(clean(env.GITHUB_APP_ID));
  if (Number(data?.id) !== expectedId) {
    throw new GitHubAppError('github_app_identity_mismatch', 'GitHub authenticated a different App ID', 502, {
      expectedId,
      actualId: data?.id ?? null,
    });
  }
  return data;
}

async function getGitHubUserIdentity(userAccessToken, fetchImpl = fetch) {
  const token = clean(userAccessToken);
  if (!token) {
    throw new GitHubAppError('github_user_oauth_required', 'Reconnect the GitHub user account before synchronizing App installations', 409);
  }
  const { data } = await githubJson(fetchImpl, `${GITHUB_API}/user`, { token });
  const id = positiveInteger(data?.id);
  const login = clean(data?.login);
  if (!id || !login) {
    throw new GitHubAppError('github_user_identity_invalid', 'GitHub did not return a verifiable user identity', 502);
  }
  return { id, login };
}

function assertGitHubUserGrantMatches(row, identity, requestedLogin = '') {
  const metadata = row?.grantMetadata || parseObject(row?.grant_metadata_json);
  const expectedLogin = clean(row?.provider_account_id || metadata.provider_account_id || metadata.github_login).toLowerCase();
  const expectedId = positiveInteger(metadata.github_account_id);
  const requested = clean(requestedLogin).toLowerCase();
  if ((expectedLogin && expectedLogin !== identity.login.toLowerCase())
      || (expectedId && expectedId !== identity.id)
      || (requested && requested !== identity.login.toLowerCase())) {
    throw new GitHubAppError('github_user_identity_mismatch', 'The GitHub user token does not match the account-owned OAuth identity', 403, {
      expectedLogin: expectedLogin || requested || null,
      actualLogin: identity.login,
    });
  }
}

export async function listGitHubUserInstallations(userAccessToken, appId, fetchImpl = fetch) {
  const token = clean(userAccessToken);
  const expectedAppId = positiveInteger(appId);
  if (!token) {
    throw new GitHubAppError('github_user_oauth_required', 'Reconnect the GitHub user account before synchronizing App installations', 409);
  }
  if (!expectedAppId) {
    throw new GitHubAppError('github_app_id_missing', 'GitHub App ID is not configured', 503);
  }
  const installations = [];
  let url = `${GITHUB_API}/user/installations?per_page=100&page=1`;
  let totalCount = 0;
  for (let page = 0; page < MAX_INSTALLATION_PAGES && url; page += 1) {
    const { data, response } = await githubJson(fetchImpl, url, { token });
    const rows = data?.installations;
    if (!Array.isArray(rows)) {
      throw new GitHubAppError('github_user_installations_invalid', 'GitHub returned an invalid user installation list');
    }
    if (Number.isFinite(Number(data?.total_count))) totalCount = Number(data.total_count);
    installations.push(...rows.filter(item => positiveInteger(item?.app_id) === expectedAppId));
    const next = nextPageUrl(response);
    if (next && new URL(next).origin !== GITHUB_API) {
      throw new GitHubAppError('github_app_pagination_invalid', 'GitHub returned an unexpected pagination URL');
    }
    url = next;
  }
  if (url) {
    throw new GitHubAppError('github_user_installations_incomplete', 'GitHub installation listing exceeded the supported page limit; no partial snapshot was saved', 409, {
      totalCount,
      pagesRead: MAX_INSTALLATION_PAGES,
    });
  }
  return { installations, totalCount };
}

export async function createGitHubInstallationAccessToken(env, installationId, fetchImpl = fetch, options = {}) {
  const id = clean(installationId);
  if (!/^\d+$/.test(id)) {
    throw new GitHubAppError('github_app_installation_id_missing', 'GitHub App installation ID is missing', 400);
  }
  const jwt = createGitHubAppJwt(env);
  const { data } = await githubJson(fetchImpl, `${GITHUB_API}/app/installations/${encodeURIComponent(id)}/access_tokens`, {
    token: jwt,
    method: 'POST',
    body: options.repositoryIds?.length ? { repository_ids: options.repositoryIds } : {},
  });
  if (!clean(data?.token)) {
    throw new GitHubAppError('github_installation_token_missing', 'GitHub did not return an installation access token');
  }
  return {
    token: data.token,
    expiresAt: data.expires_at || null,
    permissions: object(data.permissions),
    repositories: Array.isArray(data.repositories) ? data.repositories : null,
  };
}

async function listInstallationRepositories(fetchImpl, accessToken, installationId) {
  const repositories = [];
  let totalCount = null;
  let url = `${GITHUB_API}/installation/repositories?per_page=100&page=1`;
  let complete = true;
  for (let page = 0; page < MAX_REPOSITORY_PAGES && url; page += 1) {
    const { data, response } = await githubJson(fetchImpl, url, { token: accessToken });
    const rows = data?.repositories;
    if (!Array.isArray(rows)) {
      throw new GitHubAppError('github_repository_list_invalid', 'GitHub returned an invalid installation repository list');
    }
    if (Number.isFinite(Number(data?.total_count))) totalCount = Number(data.total_count);
    for (const repository of rows) {
      const id = positiveInteger(repository?.id);
      const fullName = clean(repository?.full_name);
      if (!id || !/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(fullName)) continue;
      repositories.push({
        id,
        full_name: fullName,
        private: repository.private === true,
        default_branch: clean(repository.default_branch) || null,
        description: clean(repository.description) || null,
        html_url: clean(repository.html_url) || `https://github.com/${fullName}`,
        updated_at: clean(repository.updated_at) || null,
        permissions: object(repository.permissions),
      });
    }
    const next = nextPageUrl(response);
    if (next && new URL(next).origin !== GITHUB_API) {
      throw new GitHubAppError('github_app_pagination_invalid', 'GitHub returned an unexpected repository pagination URL');
    }
    url = next;
  }
  if (url || (totalCount != null && totalCount > repositories.length)) complete = false;
  return {
    repositories,
    repository_count: totalCount ?? repositories.length,
    repositories_complete: complete,
    repositories_sync_status: complete ? 'synced' : 'truncated',
    repositories_error_code: null,
  };
}

export async function loadGitHubPluginInstallation(env, accountId, pluginInstallationId = '', options = {}) {
  if (!env?.DB?.prepare) {
    throw new GitHubAppError('github_account_database_unavailable', 'AgentSam account database is unavailable', 503);
  }
  const clientId = clean(env.GITHUB_CLIENT_ID);
  if (!clientId) throw new GitHubAppError('github_client_id_missing', 'GitHub App client ID is not configured', 503);
  const base = `
    SELECT i.id AS plugin_installation_id, i.account_id, i.instance_key, i.resource_scope_json,
           i.config_json, i.enabled, i.setup_status, i.health_status,
           g.provider_account_id, g.client_id, g.metadata_json AS grant_metadata_json, g.revoked_at
      FROM agentsam_plugin_installations i
      JOIN agentsam_plugins p ON p.id = i.plugin_id
      JOIN agentsam_plugin_oauth_grants g
        ON g.installation_id = i.id AND g.account_id = i.account_id
       AND g.provider_key = 'github' AND g.grant_kind = 'provider'
     WHERE i.account_id = ? AND p.plugin_key = 'github' AND p.provider_key = 'github'
       AND p.plugin_kind = 'oauth'
       AND ${options.includeDisabled === true ? "i.setup_status IN ('connected','disabled')" : "i.enabled = 1 AND i.setup_status = 'connected'"}
       AND g.revoked_at IS NULL
       AND COALESCE(g.client_id, json_extract(g.metadata_json,'$.oauth_client_id')) = ?`;
  const statement = pluginInstallationId
    ? env.DB.prepare(`${base} AND i.id = ? ORDER BY i.updated_at DESC LIMIT 1`).bind(accountId, clientId, pluginInstallationId)
    : env.DB.prepare(`${base} ORDER BY CASE WHEN json_valid(i.resource_scope_json) = 1 AND json_extract(i.resource_scope_json, '$.provider') = 'github' THEN 0 ELSE 1 END, g.updated_at DESC, i.updated_at DESC LIMIT 10`).bind(accountId, clientId);
  const result = await statement.all();
  return (result?.results || []).map(row => ({
    ...row,
    resourceScope: parseObject(row.resource_scope_json),
    config: parseObject(row.config_json),
    grantMetadata: parseObject(row.grant_metadata_json),
  }));
}

function installationSnapshot(installation, repositorySnapshot = {}, previous = {}, appInfo = {}, now = Math.floor(Date.now() / 1000)) {
  const account = object(installation?.account);
  const permissions = object(installation?.permissions);
  const priorPermissions = JSON.stringify(object(previous.permissions));
  const nextPermissions = JSON.stringify(permissions);
  const permissionsStatus = previous.permissions_status === 'accepted' && priorPermissions === nextPermissions
    ? 'accepted'
    : 'observed';
  return {
    ...previous,
    id: positiveInteger(installation?.id),
    app_id: positiveInteger(installation?.app_id) || positiveInteger(appInfo?.id),
    account_id: positiveInteger(account.id) || positiveInteger(installation?.target_id) || previous.account_id || null,
    account_login: clean(account.login) || previous.account_login || null,
    account_type: clean(account.type) || clean(installation?.target_type) || previous.account_type || null,
    repository_selection: installation?.repository_selection === 'all' ? 'all' : 'selected',
    permissions,
    permissions_status: permissionsStatus,
    suspended_at: installation?.suspended_at ?? null,
    status: installation?.suspended_at ? 'suspended' : 'active',
    repositories: Array.isArray(repositorySnapshot.repositories)
      ? repositorySnapshot.repositories
      : Array.isArray(previous.repositories) ? previous.repositories : [],
    repository_count: repositorySnapshot.repository_count ?? previous.repository_count ?? null,
    repositories_complete: typeof repositorySnapshot.repositories_complete === 'boolean'
      ? repositorySnapshot.repositories_complete
      : previous.repositories_complete === true,
    repositories_sync_status: repositorySnapshot.repositories_sync_status || previous.repositories_sync_status || 'pending',
    repositories_error_code: repositorySnapshot.repositories_error_code || null,
    created_at: clean(installation?.created_at) || previous.created_at || null,
    updated_at: clean(installation?.updated_at) || previous.updated_at || null,
    last_synced_at: now,
  };
}

async function saveInstallationSnapshots(env, row, snapshots, appInfo, now, { replaceAll = false, healthStatus = 'healthy', errorCode = null, errorMessage = null } = {}) {
  const scope = parseObject(row.resource_scope_json);
  const previous = Array.isArray(scope.github_app_installations)
    ? scope.github_app_installations.map(item => object(item))
    : [];
  const byId = new Map(previous.map(item => [String(item.id), item]));
  if (replaceAll) {
    const fetchedIds = new Set(snapshots.map(item => String(item.id)));
    for (const item of previous) {
      if (fetchedIds.has(String(item.id))) continue;
      byId.set(String(item.id), {
        ...item,
        status: item.status === 'deleted' ? 'deleted' : 'not_visible',
        sync_status: item.status === 'deleted' ? 'deleted' : 'not_returned_by_github_app',
        last_synced_at: now,
      });
    }
  }
  for (const snapshot of snapshots) byId.set(String(snapshot.id), snapshot);
  const all = [...byId.values()].filter(item => positiveInteger(item.id)).sort((a, b) => Number(a.id) - Number(b.id));
  scope.github_app = {
    app_id: positiveInteger(appInfo?.id),
    app_slug: clean(appInfo?.slug) || null,
    app_name: clean(appInfo?.name) || 'GitHub App',
    synced_at_unix: now,
  };
  scope.github_app_installations = all;
  scope.github_app_installations_synced_at = now;
  await env.DB.prepare(`
    UPDATE agentsam_plugin_installations
       SET resource_scope_json = ?, health_status = ?, last_health_at = ?,
           last_healthy_at = CASE WHEN ? = 'healthy' THEN ? ELSE last_healthy_at END,
           consecutive_failures = CASE WHEN ? IN ('healthy','disabled') THEN 0 ELSE COALESCE(consecutive_failures,0)+1 END,
           last_error_code = ?, last_error_message = ?, updated_at = ?
     WHERE id = ? AND account_id = ?
  `).bind(
    JSON.stringify(scope), healthStatus, now, healthStatus, now, healthStatus,
    errorCode, errorMessage ? String(errorMessage).slice(0, 240) : null,
    now, row.plugin_installation_id, row.account_id,
  ).run();
  return { scope, installations: all };
}

async function persistCodeRepositories(DB, accountId, repositories) {
  for (const repo of repositories || []) {
    const fullName = clean(repo.full_name);
    const [owner, name] = fullName.split('/');
    if (!owner || !name) continue;
    await DB.prepare(`
      INSERT INTO code_repositories (
        id, account_id, provider, provider_repository_id, owner, name, repo_full_name,
        default_branch, source_uri, is_active, created_at, updated_at
      ) VALUES (?, ?, 'github', ?, ?, ?, ?, ?, ?, 1, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP)
      ON CONFLICT(id) DO UPDATE SET
        provider_repository_id = excluded.provider_repository_id,
        owner = excluded.owner,
        name = excluded.name,
        repo_full_name = excluded.repo_full_name,
        default_branch = excluded.default_branch,
        source_uri = excluded.source_uri,
        is_active = 1,
        updated_at = CURRENT_TIMESTAMP
    `).bind(
      `github:${fullName.toLowerCase()}`, accountId, String(repo.id), owner, name,
      fullName, clean(repo.default_branch) || 'main', clean(repo.html_url) || `https://github.com/${fullName}`,
    ).run();
  }
}

export async function resolveGitHubAppInstallation(env, accountId, accountIdentifier = '', fetchImpl = fetch, options = {}) {
  const rows = await loadGitHubPluginInstallation(env, accountId, options.pluginInstallationId || '');
  if (!rows.length) {
    throw new GitHubAppError('github_plugin_installation_missing', 'No enabled GitHub plugin installation exists for this AgentSam account', 409);
  }
  const userAccessToken = clean(options.userAccessToken);
  const identity = await getGitHubUserIdentity(userAccessToken, fetchImpl);
  const wantedLogin = clean(accountIdentifier).toLowerCase();
  const selectedRow = rows.find(row => {
    const metadata = row.grantMetadata || {};
    const login = clean(row.provider_account_id || metadata.provider_account_id || metadata.github_login).toLowerCase();
    const githubId = positiveInteger(metadata.github_account_id);
    return (!login || login === identity.login.toLowerCase()) && (!githubId || githubId === identity.id);
  });
  if (!selectedRow) {
    throw new GitHubAppError('github_user_identity_mismatch', 'The GitHub user token does not match any connected GitHub grant on this AgentSam account', 403, {
      actualLogin: identity.login,
    });
  }
  assertGitHubUserGrantMatches(selectedRow, identity, wantedLogin);
  const scope = selectedRow.resourceScope || {};
  const appScope = scope.github_app || {};
  const githubAccountId = Number(selectedRow.grantMetadata?.github_account_id || appScope.github_account_id || scope.github_account_id || 0);
  const login = clean(selectedRow.provider_account_id || selectedRow.grantMetadata?.provider_account_id || selectedRow.grantMetadata?.github_login || appScope.github_account_login || selectedRow.instance_key).toLowerCase();
  const appInfo = await getGitHubAppInfo(env, fetchImpl);
  const userInstallations = await listGitHubUserInstallations(userAccessToken, appInfo.id, fetchImpl);
  const appInstallations = userInstallations.installations;
  let match = null;
  const priorIds = Array.isArray(scope.github_app_installations)
    ? scope.github_app_installations.map(item => positiveInteger(item?.id)).filter(Boolean)
    : [];
  const requestedId = positiveInteger(options.installationId);
  const byExplicitId = requestedId ? appInstallations.filter(item => Number(item.id) === requestedId) : [];
  const byIdentity = appInstallations.filter(item =>
    (githubAccountId && Number(item.account?.id) === githubAccountId)
    || (login && clean(item.account?.login).toLowerCase() === login)
  );
  const byKnownSnapshot = appInstallations.filter(item => priorIds.includes(Number(item.id)));
  const candidates = requestedId ? byExplicitId
    : byIdentity.length ? byIdentity
    : byKnownSnapshot.length ? byKnownSnapshot
    : appInstallations.length === 1 ? appInstallations
    : [];
  if (candidates.length === 1) match = candidates[0];
  else if (candidates.length > 1) {
    throw new GitHubAppError('github_app_installation_selection_required', 'More than one GitHub App installation is available to this connected user; select an installation explicitly', 409, {
      installations: candidates.map(item => ({ id: item.id, login: item.account?.login || null, accountId: item.account?.id || null, accountType: item.account?.type || null })),
    });
  }
  if (!match) {
    throw new GitHubAppError('github_app_installation_not_found', 'No GitHub App installation visible to the connected GitHub user matches this account', 409, {
      account: clean(accountIdentifier) || null,
      knownInstallations: appInstallations.map(item => ({ id: item.id, login: item.account?.login, accountId: item.account?.id })),
    });
  }
  const previous = (selectedRow.resourceScope.github_app_installations || []).find(item => String(item.id) === String(match.id)) || {};
  const snapshot = installationSnapshot(match, {}, previous, appInfo);
  await saveInstallationSnapshots(env, selectedRow, [snapshot], appInfo, Math.floor(Date.now() / 1000));
  return { app: appInfo, installation: match, pluginInstallationId: selectedRow.plugin_installation_id };
}

export async function resolveGitHubAppInstallationAccess(env, accountId, accountIdentifier = '', fetchImpl = fetch, options = {}) {
  const resolved = await resolveGitHubAppInstallation(env, accountId, accountIdentifier, fetchImpl, options);
  const token = await createGitHubInstallationAccessToken(env, resolved.installation.id, fetchImpl, options);
  return { ...resolved, ...token, authSource: 'github_app_installation' };
}

export async function syncGitHubWebhookRegistration(env, accountId, appInfo) {
  if (!env?.DB?.prepare || !accountId) return { status: 'unavailable', error: 'database_unavailable' };
  const appId = String(positiveInteger(appInfo?.id) || positiveInteger(env.GITHUB_APP_ID) || '');
  if (!appId) return { status: 'unavailable', error: 'github_app_id_missing' };
  const existing = await env.DB.prepare(`
    SELECT id, endpoint_url, events_json, status, metadata_json, last_verified_at_unix,
           provider_webhook_id, provider_resource_id
      FROM agentsam_webhooks
     WHERE account_id = ? AND provider = 'github' AND provider_resource_id = ?
     ORDER BY updated_at_unix DESC LIMIT 2
  `).bind(accountId, appId).all();
  const rows = existing?.results || [];
  if (!rows.length) return { status: 'missing', error: 'github_webhook_registration_missing' };
  if (rows.length > 1) return { status: 'ambiguous', error: 'github_webhook_registration_ambiguous' };
  const row = rows[0];
  const remoteWebhook = object(appInfo?.webhook);
  const remoteUrl = clean(remoteWebhook.url);
  const expectedUrl = clean(row.endpoint_url) || DEFAULT_GITHUB_WEBHOOK_URL;
  const urlMatches = Boolean(remoteUrl) && normalizeUrl(remoteUrl) === normalizeUrl(expectedUrl);
  const remoteActive = typeof remoteWebhook.active === 'boolean' ? remoteWebhook.active : null;
  const secretConfigured = Boolean(clean(env.GITHUB_WEBHOOK_SECRET));
  const errorCode = !secretConfigured ? 'github_webhook_secret_missing'
    : remoteActive === true && !remoteUrl ? 'github_webhook_url_missing'
    : remoteUrl && !urlMatches ? 'github_webhook_url_mismatch'
    : null;
  const previous = parseObject(row.metadata_json);
  const signedVerified = previous.subscription_verification === 'signed_delivery_verified' && Number(row.last_verified_at_unix) > 0;
  const status = remoteActive === false ? 'disabled'
    : errorCode ? 'failed'
    : (remoteActive === true && urlMatches) || signedVerified ? 'active'
    : 'pending';
  const events = Array.isArray(appInfo?.events)
    ? [...new Set(appInfo.events.map(clean).filter(Boolean))].sort()
    : parseArray(row.events_json);
  const metadata = {
    ...parseObject(row.metadata_json),
    source: 'github_app_settings_api',
    app_id: Number(appId),
    app_name: clean(appInfo?.name) || 'AgentSam Local Studio',
    app_slug: clean(appInfo?.slug) || null,
    remote_webhook_active: remoteActive,
    remote_webhook_url: remoteUrl || null,
    events_verified_from_github_api: Array.isArray(appInfo?.events),
    subscription_verification: status === 'active' ? (signedVerified ? 'signed_delivery_verified' : 'remote_api_verified') : 'not_verified',
    secret_source: 'worker_env',
    secret_binding: 'GITHUB_WEBHOOK_SECRET',
    secret_configured: secretConfigured,
  };
  const verifiedAt = remoteActive === true && urlMatches && secretConfigured ? Math.floor(Date.now() / 1000) : null;
  const errorMessage = errorCode === 'github_webhook_secret_missing'
    ? 'GITHUB_WEBHOOK_SECRET is not configured in this Worker environment.'
    : errorCode === 'github_webhook_url_missing'
      ? 'GitHub reports an active webhook but did not return its configured URL.'
      : errorCode === 'github_webhook_url_mismatch'
        ? `GitHub App webhook URL does not match ${expectedUrl}`
        : null;
  await env.DB.prepare(`
    UPDATE agentsam_webhooks
       SET events_json = ?, status = ?,
           last_verified_at_unix = COALESCE(?, last_verified_at_unix),
           last_error_code = ?, last_error_message = ?, metadata_json = ?, updated_at_unix = ?
     WHERE id = ? AND account_id = ?
  `).bind(
    JSON.stringify(events), status, verifiedAt, errorCode, errorMessage,
    JSON.stringify(metadata), Math.floor(Date.now() / 1000), row.id, accountId,
  ).run();
  return {
    id: row.id,
    status,
    providerWebhookId: row.provider_webhook_id || null,
    endpointUrl: expectedUrl,
    remoteUrl: remoteUrl || null,
    events,
    verifiedAt,
  };
}

export async function syncGitHubAppInstallations({ env, accountId, pluginInstallationId = '', userAccessToken = '', fetchImpl = fetch, now = Math.floor(Date.now() / 1000) }) {
  const rows = await loadGitHubPluginInstallation(env, accountId, pluginInstallationId, { includeDisabled: true });
  if (!rows.length) {
    throw new GitHubAppError('github_plugin_installation_missing', 'No connected GitHub provider grant exists for this AgentSam account', 409);
  }
  const row = rows[0];
  const identity = await getGitHubUserIdentity(userAccessToken, fetchImpl);
  assertGitHubUserGrantMatches(row, identity);
  const appInfo = await getGitHubAppInfo(env, fetchImpl);
  const userInstallations = await listGitHubUserInstallations(userAccessToken, appInfo.id, fetchImpl);
  const remoteInstallations = userInstallations.installations;
  const previous = Array.isArray(row.resourceScope.github_app_installations)
    ? row.resourceScope.github_app_installations.map(item => object(item))
    : [];
  const previousById = new Map(previous.map(item => [String(item.id), item]));
  const snapshots = [];
  const repositoryErrors = [];

  for (const installation of remoteInstallations) {
    const id = positiveInteger(installation?.id);
    if (!id || (positiveInteger(installation?.app_id) && positiveInteger(installation.app_id) !== positiveInteger(env.GITHUB_APP_ID))) continue;
    const prior = previousById.get(String(id)) || {};
    let repositorySnapshot;
    try {
      const access = await createGitHubInstallationAccessToken(env, id, fetchImpl);
      repositorySnapshot = await listInstallationRepositories(fetchImpl, access.token, id);
      if (repositorySnapshot.repositories.length) await persistCodeRepositories(env.DB, accountId, repositorySnapshot.repositories);
    } catch (error) {
      const code = String(error?.code || 'github_repository_scope_sync_failed');
      repositoryErrors.push({ installationId: id, code });
      repositorySnapshot = {
        repositories: Array.isArray(prior.repositories) ? prior.repositories : [],
        repository_count: prior.repository_count ?? null,
        repositories_complete: false,
        repositories_sync_status: 'error',
        repositories_error_code: code,
      };
    }
    snapshots.push(installationSnapshot(installation, repositorySnapshot, prior, appInfo, now));
  }

  const activeCount = snapshots.filter(item => item.status === 'active').length;
  const repositorySyncComplete = activeCount > 0 && snapshots.every(item => item.repositories_complete === true);
  const repositorySyncFailed = snapshots.some(item => item.repositories_sync_status === 'error');
  const repositorySyncIncomplete = snapshots.some(item => item.repositories_complete !== true);
  const healthStatus = activeCount > 0 && !repositorySyncFailed && !repositorySyncIncomplete ? 'healthy' : 'degraded';
  const errorCode = snapshots.length === 0 ? 'github_app_installation_missing'
    : activeCount === 0 ? 'github_app_installation_unavailable'
    : repositorySyncFailed ? 'github_repository_scope_sync_failed'
    : repositorySyncIncomplete ? 'github_repository_scope_incomplete'
    : null;
  const errorMessage = errorCode === 'github_app_installation_missing'
    ? 'The connected GitHub user has no visible installation of this AgentSam App.'
    : errorCode === 'github_app_installation_unavailable'
      ? 'No active AgentSam GitHub App installation is visible to the connected GitHub user.'
      : errorCode === 'github_repository_scope_sync_failed'
        ? 'The App installation was found, but one or more repository selections could not be synchronized.'
        : errorCode === 'github_repository_scope_incomplete'
          ? 'The App installation was found, but the complete repository selection has not yet been synchronized.'
          : null;
  const connectionHealthStatus = Number(row.enabled) === 1 ? healthStatus : 'disabled';
  const saved = await saveInstallationSnapshots(env, row, snapshots, appInfo, now, {
    replaceAll: true,
    healthStatus: connectionHealthStatus,
    errorCode: connectionHealthStatus === 'disabled' ? null : errorCode,
    errorMessage: connectionHealthStatus === 'disabled' ? null : errorMessage,
  });
  const webhook = await syncGitHubWebhookRegistration(env, accountId, appInfo);
  return {
    ok: true,
    healthStatus,
    installationCount: snapshots.length,
    activeInstallationCount: activeCount,
    installationStatus: snapshots.length === 0 ? 'not_installed'
      : activeCount === 0 ? 'unavailable'
      : repositorySyncComplete ? 'verified' : 'repository_scope_incomplete',
    repositorySyncComplete,
    repositoryErrors,
    installations: saved.installations,
    webhook,
    app: {
      id: Number(appInfo.id),
      name: clean(appInfo.name),
      slug: clean(appInfo.slug),
      events: Array.isArray(appInfo.events) ? appInfo.events : [],
    },
  };
}

export async function redeliverGitHubAppWebhookDelivery(env, accountId, deliveryId, fetchImpl = fetch) {
  const account = clean(accountId);
  const id = clean(deliveryId);
  if (!account) {
    throw new GitHubAppError('github_account_required', 'An authenticated account is required to redeliver a GitHub event', 401);
  }
  if (!/^[A-Za-z0-9-]{1,128}$/.test(id)) {
    throw new GitHubAppError('github_webhook_delivery_id_invalid', 'GitHub webhook delivery ID is invalid', 400);
  }
  if (!env?.DB?.prepare) {
    throw new GitHubAppError('github_webhook_delivery_lookup_unavailable', 'GitHub delivery ownership could not be verified', 503);
  }
  const appId = String(positiveInteger(env.GITHUB_APP_ID) || '');
  if (!appId) {
    throw new GitHubAppError('github_app_id_unavailable', 'The GitHub App identity is not configured', 503);
  }
  const webhook = await env.DB.prepare(`
    SELECT provider_webhook_id FROM agentsam_webhooks
     WHERE account_id = ? AND provider = 'github' AND provider_resource_id = ?
       AND provider_webhook_id IS NOT NULL
     ORDER BY updated_at_unix DESC LIMIT 1
  `).bind(account, appId).first();
  if (!webhook?.provider_webhook_id) {
    throw new GitHubAppError('github_webhook_registration_missing', 'The account-owned GitHub App control-plane registration is unavailable', 404);
  }
  const ownedDelivery = await env.DB.prepare(`
    SELECT provider_event_id, event_type, metadata_json
      FROM agentsam_webhook_events
     WHERE account_id = ? AND provider = 'github' AND provider_event_id = ?
       AND signature_valid = 1 AND json_valid(metadata_json) = 1
       AND CAST(json_extract(metadata_json, '$.app_id') AS TEXT) = ?
       AND CAST(json_extract(metadata_json, '$.hook_id') AS TEXT) = ?
       AND (
         status = 'failed'
         OR (status = 'ignored' AND (
           json_extract(metadata_json, '$.recovered_from_unassigned') IN (1, 'true')
           OR error_code IN ('github_installation_unmapped','github_installation_missing','github_installation_snapshot_missing','github_webhook_registration_unmapped')
         ))
       )
     LIMIT 1
  `).bind(account, id, appId, webhook.provider_webhook_id).first();
  if (!ownedDelivery?.provider_event_id) {
    throw new GitHubAppError('github_webhook_delivery_not_owned', 'This delivery is not a redeliverable, account-mapped GitHub App delivery', 404);
  }
  const jwt = createGitHubAppJwt(env);
  // The stored X-GitHub-Delivery GUID is not the numeric REST delivery ID.
  // Resolve it within this App's delivery history after checking local ownership.
  let url = `${GITHUB_API}/app/hook/deliveries?per_page=100`;
  let delivery = null;
  const installationId = positiveInteger(parseObject(ownedDelivery.metadata_json).installation_id);
  for (let page = 0; page < MAX_INSTALLATION_PAGES && url; page += 1) {
    const { data, response } = await githubJson(fetchImpl, url, { token: jwt });
    if (!Array.isArray(data)) throw new GitHubAppError('github_webhook_delivery_listing_invalid');
    delivery = data.find(item => clean(item.guid) === id
      && positiveInteger(item.id) && clean(item.event) === clean(ownedDelivery.event_type)
      && (!installationId || positiveInteger(item.installation_id) === installationId));
    if (delivery) break;
    const next = nextPageUrl(response);
    if (next && (new URL(next).origin !== GITHUB_API || new URL(next).pathname !== '/app/hook/deliveries')) {
      throw new GitHubAppError('github_webhook_delivery_pagination_invalid');
    }
    url = next;
  }
  if (!delivery) throw new GitHubAppError('github_webhook_delivery_not_available', 'GitHub no longer lists this delivery in the available history', 404);
  const { data } = await githubJson(fetchImpl, `${GITHUB_API}/app/hook/deliveries/${positiveInteger(delivery.id)}/attempts`, {
    token: jwt,
    method: 'POST',
  });
  return { ok: true, deliveryId: id, result: data };
}

export async function listGitHubAppRepositories(env, accountId, accountIdentifier = '', fetchImpl = fetch, options = {}) {
  const access = await resolveGitHubAppInstallationAccess(env, accountId, accountIdentifier, fetchImpl, options);
  const repositorySnapshot = await listInstallationRepositories(fetchImpl, access.token, access.installation.id);
  const repositories = repositorySnapshot.repositories.map(repo => ({
    id: String(repo.id),
    fullName: repo.full_name,
    description: repo.description || '',
    private: Boolean(repo.private),
    defaultBranch: repo.default_branch || 'main',
    updatedAt: repo.updated_at || '',
    htmlUrl: repo.html_url || `https://github.com/${repo.full_name}`,
    permissions: {
      pull: repo.permissions?.pull === true,
      push: repo.permissions?.push === true,
      admin: repo.permissions?.admin === true,
    },
  }));
  await persistCodeRepositories(env.DB, accountId, repositorySnapshot.repositories);
  const rows = await loadGitHubPluginInstallation(env, accountId, access.pluginInstallationId);
  if (rows[0]) {
    const prior = (rows[0].resourceScope.github_app_installations || []).find(item => String(item.id) === String(access.installation.id)) || {};
    const snapshot = installationSnapshot(access.installation, repositorySnapshot, prior, access.app);
    await saveInstallationSnapshots(env, rows[0], [snapshot], access.app, Math.floor(Date.now() / 1000));
  }
  return {
    ok: true,
    repositories,
    hasMore: !repositorySnapshot.repositories_complete,
    authSource: access.authSource,
    appId: Number(access.app?.id) || null,
    appName: clean(access.app?.name) || 'GitHub App',
    appInstallationId: String(access.installation.id),
    appAccount: { id: access.installation.account?.id ?? null, login: access.installation.account?.login ?? null },
    installationPermissions: object(access.installation.permissions),
    tokenPermissions: access.permissions,
    tokenExpiresAt: access.expiresAt,
  };
}
