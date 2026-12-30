import { resolveAccountProviderCredential } from './provider-credential-runtime.js';
import { resolveStudioGoalsCliCredential } from './studio-goals-auth.js';

const PROVIDER_SERVICES = Object.freeze({
  openai: ['openai'],
  meta: ['meta', 'muse'],
  anthropic: ['anthropic'],
  gemini: ['gemini', 'google'],
  xai: ['xai', 'grok'],
  cursor: ['cursor'],
  cloudflare: ['cloudflare'],
});
const SERVICE_PROVIDER = Object.freeze({
  openai: 'openai', meta: 'meta', muse: 'meta', anthropic: 'anthropic',
  gemini: 'gemini', google: 'gemini', xai: 'xai', grok: 'xai',
  cursor: 'cursor', cloudflare: 'cloudflare',
});

function clean(value) { return value == null ? '' : String(value).trim(); }
function json(body, status = 200) {
  return Response.json(body, {
    status,
    headers: { 'cache-control': 'private, no-store', pragma: 'no-cache' },
  });
}
function metadataOf(value) {
  try {
    const parsed = typeof value === 'string' ? JSON.parse(value || '{}') : value || {};
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : {};
  } catch {
    return {};
  }
}

/**
 * Account-scoped CLI model credential handoff.
 * Authenticated Local Studio sessions and scoped aak_* account credentials can use it.
 * The secret is returned once over TLS to the authenticated CLI process and is
 * never written to a machine vault, local SQLite database, logs, or response cache.
 */
export async function handleSdkProviderCredentialRequest(request, env, options = {}) {
  if (request.method !== 'POST') return json({ ok: false, error: 'method_not_allowed' }, 405);
  if (!String(request.headers.get('content-type') || '').toLowerCase().startsWith('application/json')) {
    return json({ ok: false, error: 'json_content_type_required' }, 415);
  }
  // Raw provider material is for the explicitly authorized native CLI
  // process, not a web/renderer session. Browser-origin requests never receive it.
  const auth = request.headers.get('authorization') || '';
  if (request.headers.get('cookie') || request.headers.get('origin') || request.headers.get('sec-fetch-site')
      || !/^Bearer\s+\S+$/i.test(auth)) {
    return json({ok:false,error:'provider_credential_native_bearer_required'},403);
  }
  const explicitKey = /^Bearer\s+(?:aak_|brk_)/i.test(auth);
  const resolveAccount = options.resolveAccount || (async (req, host) => {
    const credential = await resolveStudioGoalsCliCredential(req,host);
    if (!credential) return null;
    // A model invocation grant alone is not a grant to export the upstream
    // provider key (which could be used directly outside AgentSam's controls).
    // Existing explicit full-account credentials are the compatibility lane.
    if (!credential.scopes.includes('*')) throw Object.assign(new Error('provider_credential_export_denied'),{code:'provider_credential_export_denied'});
    return credential.accountId;
  });
  let accountId = '';
  try {
    // Native CLI sessions and browser sessions are the primary identity path.
    // Scoped aak_* credentials remain supported for headless/API-key clients.
    const principal = !explicitKey && typeof options.resolveSessionUser === 'function'
      ? await options.resolveSessionUser(request, env)
      : null;
    if (principal?.id) {
      const resolveAccountIdForUser = options.resolveAccountIdForUser;
      accountId = clean(await resolveAccountIdForUser?.(env.DB, principal.id));
      if (!accountId) return json({ ok: false, error: 'account_membership_unavailable' }, 403);
      if (options.authorizeSession && !await options.authorizeSession(accountId,principal.id)) return json({ok:false,error:'provider_credential_export_denied'},403);
    } else {
      accountId = clean(await resolveAccount(request, env));
    }
  } catch (error) {
    if (error?.code==='provider_credential_export_denied') return json({ok:false,error:error.code},403);
    // Do not downgrade an identity-store failure into an API-key fallback.
    return json({ ok: false, error: 'identity_store_unavailable', retryable: true }, 503);
  }
  if (!accountId) return json({ ok: false, error: 'unauthorized_account_cli' }, 401);

  const body = await request.json().catch(() => null);
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    return json({ ok: false, error: 'invalid_provider_credential_request' }, 400);
  }
  const provider = clean(body.provider).toLowerCase();
  const services = PROVIDER_SERVICES[provider];
  if (!services) return json({ ok: false, error: 'unsupported_provider' }, 400);
  const credentialId = clean(body.credential_id);
  if (credentialId && credentialId.length > 160) return json({ ok: false, error: 'invalid_credential_id' }, 400);
  if (!env?.DB?.prepare) return json({ ok: false, error: 'identity_store_unavailable' }, 503);

  let rows;
  try {
    const placeholders = services.map(() => '?').join(',');
    const sql = "SELECT id, service_name, metadata_json, secret_type FROM user_secrets "
      + "WHERE account_id = ? AND kind = 'provider_key' AND is_active = 1 "
      + "AND (expires_at IS NULL OR expires_at > unixepoch()) "
      + "AND LOWER(service_name) IN (" + placeholders + ") "
      + "ORDER BY updated_at DESC LIMIT 100";
    const result = await env.DB.prepare(sql).bind(accountId, ...services).all();
    rows = result?.results || [];
  } catch {
    return json({ ok: false, error: 'provider_credential_lookup_failed' }, 503);
  }

  const selected = credentialId
    ? rows.find((row) => String(row.id || '') === credentialId)
    : null;
  if (credentialId && (!selected || SERVICE_PROVIDER[clean(selected.service_name).toLowerCase()] !== provider)) {
    return json({ ok: false, error: 'provider_credential_not_found' }, 404);
  }
  if (credentialId && clean(selected.secret_type).toLowerCase() !== 'api_key') {
    return json({ ok: false, error: 'provider_api_key_required' }, 404);
  }

  let cloudflareAccountId = null;
  if (provider === 'cloudflare') {
    // Cloudflare account identity is non-secret metadata and may live on an
    // account-owned credential bundle (for example R2), even when the model
    // API token remains in the machine's protected provider profile. Never
    // treat that bundle as a model API token and never use the owner account ID.
    let identityRows;
    try {
      const result = await env.DB.prepare(
        "SELECT kind, metadata_json FROM user_secrets WHERE account_id = ? AND LOWER(service_name) = 'cloudflare' "
        + "AND is_active = 1 AND (expires_at IS NULL OR expires_at > unixepoch()) "
        + "AND kind IN ('provider_key', 'credential_bundle') ORDER BY updated_at DESC LIMIT 100",
      ).bind(accountId).all();
      identityRows = result?.results || [];
    } catch {
      return json({ ok: false, error: 'cloudflare_account_identity_lookup_failed' }, 503);
    }
    const accountIds = new Set(identityRows
      .filter((row) => Number(row.is_active ?? 1) === 1)
      .map((row) => clean(metadataOf(row.metadata_json).cloudflare_account_id))
      .filter((value) => /^[a-f0-9]{32}$/i.test(value)));
    if (accountIds.size > 1) {
      return json({ ok: false, error: 'cloudflare_account_selection_required' }, 409);
    }
    cloudflareAccountId = [...accountIds][0] || null;
  }

  const candidateRows = credentialId
    ? [selected]
    : [...new Map(rows.map((row) => [String(row.service_name || '').toLowerCase(), row])).values()];
  if (!candidateRows.length) {
    return json({
      ok: false,
      error: 'provider_credential_not_found',
      ...(cloudflareAccountId ? { cloudflare_account_id: cloudflareAccountId } : {}),
    }, 404);
  }
  if (candidateRows.length > 1) return json({ ok: false, error: 'provider_connection_required' }, 409);
  if (clean(candidateRows[0].secret_type).toLowerCase() !== 'api_key') {
    return json({ ok: false, error: 'provider_api_key_required' }, 404);
  }
  const serviceName = clean(candidateRows[0].service_name).toLowerCase();
  if (SERVICE_PROVIDER[serviceName] !== provider) {
    return json({ ok: false, error: 'model_credential_provider_mismatch' }, 409);
  }
  if (provider === 'cloudflare' && !cloudflareAccountId) {
    return json({ ok: false, error: 'cloudflare_account_id_required' }, 409);
  }

  const resolveCredential = options.resolveCredential || resolveAccountProviderCredential;
  // One account may hold several active keys for the same provider (a rotated
  // key, or a second project key). A terminal turn has no way to ask which one,
  // and every key here is owned by the authenticated account, so with no explicit
  // credential_id the most recently updated key is used. An explicit credential_id
  // still selects exactly that key. Different provider aliases (for example meta
  // and muse) remain an explicit choice above.
  const sameService = rows.filter((row) => clean(row.service_name).toLowerCase() === serviceName);
  const connectionCount = credentialId ? 1 : sameService.length;
  let credential;
  try {
    credential = await resolveCredential(env, accountId, {
      provider: serviceName,
      kind: 'provider_api_key',
      credentialId: credentialId || undefined,
      allowLatest: !credentialId,
      actor: 'agentsam:cli:model-runtime',
    });
  } catch (error) {
    const code = clean(error?.code || error?.message);
    if (code === 'provider_connection_required') return json({ ok: false, error: code }, 409);
    if (code === 'credential_scope_not_granted') return json({ ok: false, error: code }, 403);
    return json({ ok: false, error: 'provider_credential_resolution_failed' }, 503);
  }
  if (!credential?.value) return json({ ok: false, error: 'provider_credential_not_found' }, 404);

  return json({
    ok: true,
    provider,
    credential_id: credential.credentialId || credential.ref || credentialId || null,
    source: 'account_vault',
    ...(connectionCount > 1 ? { selection: 'latest_of_connections', connection_count: connectionCount } : {}),
    value: String(credential.value),
    ...(cloudflareAccountId ? { cloudflare_account_id: cloudflareAccountId } : {}),
  });
}
