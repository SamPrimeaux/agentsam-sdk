import { importVaultMasterKey, decryptVaultSecret } from '@inneranimalmedia/agentsam-vault';
import { oauthAad, sealOauthToken, unsealOauthToken } from '@inneranimalmedia/agentsam-vault/oauth';

const GRANT_FORMAT = 'oauth-envelope-v1';
const STATE_FORMAT = 'oauth-envelope-v1';
const LEGACY_OAUTH_CLIENT_ID = 'legacy-inneranimalmedia';
const now = () => Math.floor(Date.now() / 1000);
const REFRESH_LEASE = Symbol('pluginOAuthRefreshLease');
const REFRESH_LEASE_SECONDS = 60;
const wait = ms => new Promise(resolve => setTimeout(resolve,ms));
const refreshError = code => Object.assign(new Error(code),{code});
const changes = result => Number(result?.meta?.changes ?? result?.changes ?? 0);

/** A bounded, cross-isolate refresh lease in the existing grant metadata.
 * No new credential store, no tokens in metadata. A replacement login or
 * disconnect invalidates the old ciphertext and its lease. */
export async function withPluginOAuthGrantRefresh(env, observed, operation, {skewSeconds=90,waitMs=5000,refreshWithoutExpiry=false}={}) {
  if (!observed?.id || !observed.account_id || !observed.installation_id) throw refreshError('plugin_oauth_not_connected');
  const deadline=Date.now()+waitMs;
  const owner=crypto.randomUUID();
  while (true) {
    const grant=await getPluginOAuthGrant(env,observed.account_id,observed.installation_id);
    if (!grant || grant.id!==observed.id || grant.provider_key!==observed.provider_key ||
        grant.client_id!==observed.client_id || grant.resource_url!==observed.resource_url ||
        grant.provider_account_id!==observed.provider_account_id) throw refreshError('plugin_oauth_grant_changed');
    if (Number(grant.installation_enabled ?? 1)!==1 || grant.setup_status==='disabled') throw refreshError('plugin_oauth_connection_disabled');
    const credentials=await getPluginOAuthCredentials(env,grant);
    const expiry=Number(credentials.expires_at||grant.expires_at||0);
    if (credentials.access_token && (expiry>now()+skewSeconds+2 || (!expiry&&!refreshWithoutExpiry))) return operation(grant,credentials);
    const timestamp=now();
    const acquired=await env.DB.prepare(
      "UPDATE agentsam_plugin_oauth_grants SET metadata_json=json_set(metadata_json,'$.__refresh_lease',json_object('owner',?,'expires_at',?)) "+
      "WHERE id=? AND account_id=? AND installation_id=? AND credentials_ciphertext=? AND revoked_at IS NULL "+
      "AND COALESCE(CAST(json_extract(metadata_json,'$.__refresh_lease.expires_at') AS INTEGER),0)<=? "+
      "AND EXISTS (SELECT 1 FROM agentsam_plugin_installations i WHERE i.id=agentsam_plugin_oauth_grants.installation_id AND i.account_id=agentsam_plugin_oauth_grants.account_id AND i.enabled=1 AND i.setup_status<>'disabled')"
    ).bind(owner,timestamp+REFRESH_LEASE_SECONDS,grant.id,grant.account_id,grant.installation_id,grant.credentials_ciphertext,timestamp).run();
    if(changes(acquired)===1){
      grant[REFRESH_LEASE]=owner;
      try { return await operation(grant,credentials); }
      finally {
        // A failed release only leaves a bounded lease; never hide the real result.
        try { await env.DB.prepare(
          "UPDATE agentsam_plugin_oauth_grants SET metadata_json=json_remove(metadata_json,'$.__refresh_lease') WHERE id=? AND account_id=? AND json_extract(metadata_json,'$.__refresh_lease.owner')=?"
        ).bind(grant.id,grant.account_id,owner).run(); } catch { /* expires automatically */ }
      }
    }
    if(Date.now()>=deadline)throw refreshError('plugin_oauth_refresh_in_progress');
    await wait(Math.min(150,Math.max(1,deadline-Date.now())));
  }
}


export function clean(value) {
  return value == null ? '' : String(value).trim();
}

function vaultMaterial(env) {
  return clean(env?.VAULT_MASTER_KEY || env?.VAULT_KEY);
}

function parseObject(value) {
  if (value && typeof value === 'object' && !Array.isArray(value)) return { ...value };
  try {
    const parsed = JSON.parse(String(value || '{}'));
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : {};
  } catch {
    return {};
  }
}

/** Identifies grants from the retired Local Studio OAuth client. Callers must still require a successful explicit callback before replacing credentials. */
export function isLegacyPluginOAuthGrant(row) {
  if (!row) return false;
  const metadata = parseObject(row.metadata_json);
  const clientId = clean(row.client_id);
  const legacyClientId = clean(metadata.legacy_oauth_client_id);
  const metadataClientId = clean(metadata.oauth_client_id);
  const markedLegacy = clientId === LEGACY_OAUTH_CLIENT_ID || legacyClientId === LEGACY_OAUTH_CLIENT_ID;
  return markedLegacy
    && (!clientId || clientId === LEGACY_OAUTH_CLIENT_ID)
    && (!metadataClientId || metadataClientId === LEGACY_OAUTH_CLIENT_ID);
}

/** Canonical preferred-connection marker: metadata_json.is_preferred, the
 * field the provider store's setPreferred rewrites on every grant. Mirrors
 * in resource_scope_json go stale on reselection and are not authority. */
export function pluginOAuthGrantIsPreferred(row) {
  const metadata = parseObject(row?.metadata_json);
  return metadata.is_preferred === true || metadata.is_preferred === 1;
}

export function normalizePluginOAuthScopes(value) {
  let values = [];
  if (Array.isArray(value)) values = value;
  else {
    const raw = clean(value);
    try {
      const parsed = JSON.parse(raw);
      values = Array.isArray(parsed) ? parsed : [raw];
    } catch {
      values = raw.split(/[\s,]+/);
    }
  }
  return [...new Set(values.flatMap((item) => clean(item).split(/[\s,]+/)).filter(Boolean))];
}

export function pluginOAuthGrantAad(accountId, installationId) {
  return oauthAad('agentsam_plugin_oauth_grants', clean(accountId), clean(installationId));
}

export function pluginOAuthStateAad(accountId, stateHash) {
  return oauthAad('agentsam_plugin_oauth_states', clean(accountId), clean(stateHash));
}

export async function sealPluginOAuthPayload(env, accountId, installationId, value) {
  const material = vaultMaterial(env);
  if (!material) throw new Error('vault_required');
  return sealOauthToken(material, JSON.stringify(value ?? {}), pluginOAuthGrantAad(accountId, installationId));
}

export async function unsealPluginOAuthPayload(env, accountId, installationId, ciphertext) {
  const material = vaultMaterial(env);
  if (!material) throw new Error('vault_required');
  const plaintext = await unsealOauthToken(material, ciphertext, pluginOAuthGrantAad(accountId, installationId));
  return parseObject(plaintext);
}

export async function sealPluginOAuthState(env, accountId, stateHash, value) {
  const material = vaultMaterial(env);
  if (!material) throw new Error('vault_required');
  return sealOauthToken(material, JSON.stringify(value ?? {}), pluginOAuthStateAad(accountId, stateHash));
}

export async function unsealPluginOAuthState(env, row) {
  const material = vaultMaterial(env);
  if (!material) throw new Error('vault_required');
  if (row?.state_format === STATE_FORMAT) {
    const plaintext = await unsealOauthToken(
      material,
      row.verifier_ciphertext,
      pluginOAuthStateAad(row.account_id, row.state_hash),
    );
    return parseObject(plaintext);
  }
  if (row?.state_format === 'legacy_plugin_v1') {
    const key = await importVaultMasterKey(material);
    const aad = clean(row.account_id) + ':agentsam-mcp-oauth:' + clean(row.state_hash);
    return parseObject(await decryptVaultSecret(key, row.verifier_ciphertext, aad));
  }
  throw new Error('plugin_oauth_state_format_unsupported');
}

export async function savePluginOAuthState(env, input = {}) {
  const accountId = clean(input.accountId);
  const pluginId = clean(input.pluginId);
  const stateHash = clean(input.stateHash);
  const clientId = clean(input.clientId);
  const resourceUrl = clean(input.resourceUrl);
  const redirectUri = clean(input.redirectUri);
  if (!accountId || !pluginId || !stateHash || !clientId || !resourceUrl || !redirectUri) {
    throw new Error('plugin_oauth_state_fields_required');
  }
  const payload = {
    verifier: clean(input.verifier),
    ...(input.payload && typeof input.payload === 'object' ? input.payload : {}),
  };
  const ciphertext = await sealPluginOAuthState(env, accountId, stateHash, payload);
  const scopes = normalizePluginOAuthScopes(input.scopes);
  await env.DB.prepare(
    `DELETE FROM agentsam_plugin_oauth_states
     WHERE account_id=? AND plugin_id=? AND flow_kind=? AND expires_at<=?`,
  ).bind(accountId, pluginId, clean(input.flowKind) || 'provider', now()).run();
  await env.DB.prepare(
    `INSERT INTO agentsam_plugin_oauth_states (
       state_hash,account_id,plugin_id,client_id,verifier_ciphertext,scopes_json,
       resource_url,redirect_uri,source_client,expires_at,flow_kind,provider_key,
       installation_id,state_format,metadata_json
     ) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
  ).bind(
    stateHash,accountId,pluginId,clientId,ciphertext,JSON.stringify(scopes),
    resourceUrl,redirectUri,clean(input.sourceClient) || 'web',
    Number(input.expiresAt || now() + 600),
    clean(input.flowKind) || 'provider',
    clean(input.providerKey) || null,
    clean(input.installationId) || null,
    STATE_FORMAT,
    JSON.stringify(input.metadata && typeof input.metadata === 'object' ? input.metadata : {}),
  ).run();
  return { stateHash, expiresAt: Number(input.expiresAt || now() + 600) };
}

export async function consumePluginOAuthState(env, stateHash) {
  const hash = clean(stateHash);
  if (!hash) return null;
  const row = await env.DB.prepare(
    'SELECT * FROM agentsam_plugin_oauth_states WHERE state_hash=? AND consumed_at IS NULL AND expires_at>? LIMIT 1',
  ).bind(hash, now()).first();
  if (!row) return null;
  const consumed = await env.DB.prepare(
    'UPDATE agentsam_plugin_oauth_states SET consumed_at=? WHERE state_hash=? AND consumed_at IS NULL AND expires_at>?',
  ).bind(now(), hash, now()).run();
  if (Number(consumed?.meta?.changes ?? consumed?.changes ?? 0) !== 1) return null;
  const payload = await unsealPluginOAuthState(env, row);
  return { row: { ...row, consumed_at: now() }, payload };
}

export async function ensurePluginOAuthInstallation(env, input = {}) {
  const accountId = clean(input.accountId);
  const pluginKey = clean(input.pluginKey);
  const providerKey = clean(input.providerKey);
  const instanceKey = clean(input.instanceKey) || 'default';
  if (!accountId || !pluginKey || !providerKey) throw new Error('plugin_oauth_installation_fields_required');
  const plugin = await env.DB.prepare(
    `SELECT id,plugin_key,provider_key,plugin_kind,composer_visible,settings_visible
     FROM agentsam_plugins
     WHERE plugin_key=? AND provider_key=? AND plugin_kind='oauth'
     LIMIT 1`,
  ).bind(pluginKey, providerKey).first();
  if (!plugin) throw new Error('plugin_oauth_definition_missing');
  const providerAccountId = clean(input.providerAccountId);
  if (providerAccountId) {
    const existingByIdentity = await env.DB.prepare(
      `SELECT * FROM agentsam_plugin_installations
       WHERE account_id=? AND plugin_id=?
         AND (
           lower(instance_key)=lower(?)
           OR (
             json_valid(resource_scope_json)
             AND lower(json_extract(resource_scope_json,'$.provider_account_id'))=lower(?)
           )
         )
       ORDER BY CASE WHEN instance_key=? THEN 0 ELSE 1 END,updated_at DESC
       LIMIT 1`,
    ).bind(accountId,plugin.id,instanceKey,providerAccountId,instanceKey).first();
    if (existingByIdentity) return {plugin,installation:existingByIdentity};
  }
  const existingCaseVariant = await env.DB.prepare(
    `SELECT * FROM agentsam_plugin_installations
     WHERE account_id=? AND plugin_id=? AND lower(instance_key)=lower(?) LIMIT 1`,
  ).bind(accountId,plugin.id,instanceKey).first();
  if (existingCaseVariant) return {plugin,installation:existingCaseVariant};
  await env.DB.prepare(
    `INSERT OR IGNORE INTO agentsam_plugin_installations
       (account_id,plugin_id,instance_key,enabled,setup_status,secret_ref,
        resource_scope_json,config_json,health_status,composer_visible,settings_visible)
     VALUES (?,?,?,1,'unconfigured',NULL,?,?, 'unknown',?,?)`,
  ).bind(
    accountId,plugin.id,instanceKey,
    JSON.stringify({
      owner: 'account',
      provider: providerKey,
      provider_account_id: clean(input.providerAccountId) || null,
      credential_authority: 'agentsam_plugin_oauth_grants',
    }),
    '{}',Number(plugin.composer_visible ?? 1),Number(plugin.settings_visible ?? 1),
  ).run();
  const installation = await env.DB.prepare(
    `SELECT * FROM agentsam_plugin_installations
     WHERE account_id=? AND plugin_id=? AND instance_key=? LIMIT 1`,
  ).bind(accountId,plugin.id,instanceKey).first();
  if (!installation) throw new Error('plugin_oauth_installation_create_failed');
  return { plugin, installation };
}

export async function getPluginOAuthGrant(env, accountId, installationId, options = {}) {
  const includeRevoked = options.includeRevoked === true;
  const row = await env.DB.prepare(
    `SELECT g.*,i.instance_key,i.enabled AS installation_enabled,i.setup_status,
            i.secret_ref,i.health_status,i.resource_scope_json,i.config_json,p.plugin_key,p.display_name,p.plugin_kind
     FROM agentsam_plugin_oauth_grants g
     JOIN agentsam_plugin_installations i
       ON i.id=g.installation_id AND i.account_id=g.account_id AND i.plugin_id=g.plugin_id
     JOIN agentsam_plugins p ON p.id=g.plugin_id
     WHERE g.account_id=? AND g.installation_id=?
       ${includeRevoked ? '' : 'AND g.revoked_at IS NULL'}
     LIMIT 1`,
  ).bind(clean(accountId),clean(installationId)).first();
  return row || null;
}

export async function getPluginOAuthGrantByProviderAccount(env, accountId, providerKey, providerAccountId, options = {}) {
  const includeRevoked = options.includeRevoked === true;
  const clauses = ['g.account_id=?','g.provider_key=?','lower(g.provider_account_id)=lower(?)'];
  const binds = [clean(accountId),clean(providerKey),clean(providerAccountId)];
  if (options.pluginKey) { clauses.push('p.plugin_key=?'); binds.push(clean(options.pluginKey)); }
  if (options.clientId) { clauses.push('g.client_id=?'); binds.push(clean(options.clientId)); }
  if (!includeRevoked) clauses.push('g.revoked_at IS NULL');
  const row = await env.DB.prepare(
    `SELECT g.*,i.instance_key,i.enabled AS installation_enabled,i.setup_status,
            i.secret_ref,i.health_status,i.resource_scope_json,i.config_json,p.plugin_key,p.display_name,p.plugin_kind
     FROM agentsam_plugin_oauth_grants g
     JOIN agentsam_plugin_installations i
       ON i.id=g.installation_id AND i.account_id=g.account_id AND i.plugin_id=g.plugin_id
     JOIN agentsam_plugins p ON p.id=g.plugin_id
     WHERE ${clauses.join(' AND ')}
     ORDER BY g.updated_at DESC LIMIT 1`,
  ).bind(...binds).first();
  return row || null;
}

export async function getPluginOAuthGrantById(env, accountId, grantId, options = {}) {
  const includeRevoked = options.includeRevoked === true;
  const row = await env.DB.prepare(
    `SELECT g.*,i.instance_key,i.enabled AS installation_enabled,i.setup_status,
            i.secret_ref,i.health_status,i.resource_scope_json,i.config_json,p.plugin_key,p.display_name,p.plugin_kind
     FROM agentsam_plugin_oauth_grants g
     JOIN agentsam_plugin_installations i
       ON i.id=g.installation_id AND i.account_id=g.account_id AND i.plugin_id=g.plugin_id
     JOIN agentsam_plugins p ON p.id=g.plugin_id
     WHERE g.account_id=? AND g.id=?
       ${includeRevoked ? '' : 'AND g.revoked_at IS NULL'}
     LIMIT 1`,
  ).bind(clean(accountId),clean(grantId)).first();
  return row || null;
}

export async function getPluginOAuthGrantBySecretRef(env, accountId, secretRef) {
  const prefix = 'plugin-oauth-grant:';
  const raw = clean(secretRef);
  if (!raw.startsWith(prefix)) return null;
  return getPluginOAuthGrantById(env, accountId, raw.slice(prefix.length));
}

export async function listPluginOAuthGrants(env, accountId, options = {}) {
  const clauses = ['g.account_id=?','g.revoked_at IS NULL'];
  const binds = [clean(accountId)];
  if (options.providerKey) {
    clauses.push('g.provider_key=?');
    binds.push(clean(options.providerKey));
  }
  if (options.pluginKey) {
    clauses.push('p.plugin_key=?');
    binds.push(clean(options.pluginKey));
  }
  if (options.clientId) {
    clauses.push('g.client_id=?');
    binds.push(clean(options.clientId));
  }
  if (options.grantKind) {
    clauses.push('g.grant_kind=?');
    binds.push(clean(options.grantKind));
  }
  const result = await env.DB.prepare(
    `SELECT g.*,i.instance_key,i.enabled AS installation_enabled,i.setup_status,
            i.secret_ref,i.health_status,i.resource_scope_json,i.config_json,p.plugin_key,p.display_name,p.plugin_kind
     FROM agentsam_plugin_oauth_grants g
     JOIN agentsam_plugin_installations i
       ON i.id=g.installation_id AND i.account_id=g.account_id AND i.plugin_id=g.plugin_id
     JOIN agentsam_plugins p ON p.id=g.plugin_id
     WHERE ${clauses.join(' AND ')}
     ORDER BY g.updated_at DESC,i.instance_key COLLATE NOCASE ASC`,
  ).bind(...binds).all();
  return result?.results || [];
}

export async function resolvePluginOAuthGrant(env, accountId, providerKey, connectionId = '', options = {}) {
  const selected = clean(connectionId);
  const matchesIdentity = grant => Boolean(grant)
    && grant.provider_key === clean(providerKey)
    && (!options.pluginKey || grant.plugin_key === clean(options.pluginKey))
    && (!options.clientId || grant.client_id === clean(options.clientId))
    && (!options.grantKind || grant.grant_kind === clean(options.grantKind));
  const requireEnabled = grant => {
    if (Number(grant.installation_enabled ?? 1)!==1 || grant.setup_status==='disabled') {
      throw new Error('plugin_oauth_connection_disabled');
    }
    return grant;
  };
  if (selected.startsWith('pinst_')) {
    const grant = await getPluginOAuthGrant(env,accountId,selected);
    if (!matchesIdentity(grant)) throw new Error('plugin_oauth_connection_not_found');
    return requireEnabled(grant);
  }
  if (selected.startsWith('pgrant_')) {
    const grant = await getPluginOAuthGrantById(env,accountId,selected);
    if (!matchesIdentity(grant)) throw new Error('plugin_oauth_connection_not_found');
    return requireEnabled(grant);
  }
  const filters = {
    providerKey,
    ...(options.pluginKey ? {pluginKey:options.pluginKey} : {}),
    ...(options.clientId ? {clientId:options.clientId} : {}),
    ...(options.grantKind ? {grantKind:options.grantKind} : {}),
  };
  if (selected) {
    const separator = selected.indexOf(':');
    if (separator <= 0 || selected.slice(0,separator).toLowerCase() !== clean(providerKey).toLowerCase()) {
      throw new Error('plugin_oauth_connection_id_invalid');
    }
    const matchesForIdentity = (await listPluginOAuthGrants(env,accountId,filters))
      .filter(grant=>clean(grant.provider_account_id).toLowerCase()===selected.slice(separator+1).toLowerCase());
    if (matchesForIdentity.length > 1) throw new Error('plugin_oauth_connection_required');
    if (!matchesForIdentity.length) throw new Error('plugin_oauth_connection_not_found');
    return requireEnabled(matchesForIdentity[0]);
  }
  const grants = await listPluginOAuthGrants(env,accountId,filters);
  if (!grants.length) return null;
  if (grants.length > 1) {
    // No explicit selection: the single preferred connection wins. Zero or
    // several preferred markers is ambiguous and fails closed instead of
    // guessing a provider account.
    const preferred = grants.filter(pluginOAuthGrantIsPreferred);
    if (preferred.length !== 1) throw new Error('plugin_oauth_connection_required');
    return requireEnabled(preferred[0]);
  }
  return requireEnabled(grants[0]);
}

async function decryptLegacyUserGrant(env, row) {
  const legacy = parseObject(row.credentials_ciphertext);
  const material = vaultMaterial(env);
  if (!material) throw new Error('vault_required');
  const legacyProvider = clean(legacy.legacy_aad_provider || row.provider_key);
  const legacyAccountId = clean(legacy.legacy_account_id || row.account_id);
  const legacyAccountIdentifier = clean(legacy.legacy_account_identifier || row.provider_account_id);
  const aad = oauthAad(legacyProvider,legacyAccountId,legacyAccountIdentifier);
  const decrypt = async (value) => {
    if (!clean(value)) return null;
    try {
      return await unsealOauthToken(material,value,aad);
    } catch {
      return unsealOauthToken(material,value);
    }
  };
  const [accessToken,refreshToken] = await Promise.all([
    decrypt(legacy.legacy_access_token_encrypted),
    decrypt(legacy.legacy_refresh_token_encrypted),
  ]);
  const oldMeta = parseObject(legacy.legacy_metadata_json);
  const credentials = {
    access_token: accessToken,
    refresh_token: refreshToken,
    token_type: 'Bearer',
    expires_at: row.expires_at == null ? null : Number(row.expires_at),
    scopes: normalizePluginOAuthScopes(legacy.legacy_scopes || row.scopes_json),
    client_id: clean(row.client_id) || clean(legacy.legacy_oauth_client_id) || null,
    oauth_owner: clean(legacy.legacy_oauth_owner || oldMeta.oauth_owner || row.metadata_json?.oauth_owner),
    provider_account_id: clean(row.provider_account_id),
    metadata: oldMeta,
  };
  if (credentials.client_id?.startsWith('legacy-')) credentials.client_id = null;
  return credentials;
}

async function decryptLegacyRemotePluginGrant(env, row) {
  const material = vaultMaterial(env);
  if (!material) throw new Error('vault_required');
  const metadata = parseObject(row.metadata_json);
  const pluginId = clean(metadata.legacy_plugin_id || row.plugin_id);
  const aad = clean(row.account_id) + ':agentsam-mcp-oauth:' + pluginId;
  const key = await importVaultMasterKey(material);
  const plaintext = await decryptVaultSecret(key,row.credentials_ciphertext,aad);
  return parseObject(plaintext);
}

export async function getPluginOAuthCredentials(env, grant) {
  if (!grant || grant.revoked_at || !grant.credentials_ciphertext) throw new Error('plugin_oauth_not_connected');
  if (grant.credential_format === GRANT_FORMAT) {
    return unsealPluginOAuthPayload(env,grant.account_id,grant.installation_id,grant.credentials_ciphertext);
  }
  let credentials;
  if (grant.credential_format === 'legacy_user_oauth_v1') {
    credentials = await decryptLegacyUserGrant(env,grant);
  } else if (grant.credential_format === 'legacy_remote_mcp_v1') {
    credentials = await decryptLegacyRemotePluginGrant(env,grant);
  } else {
    throw new Error('plugin_oauth_credential_format_unsupported');
  }
  const sealed = await sealPluginOAuthPayload(env,grant.account_id,grant.installation_id,credentials);
  const updated = await env.DB.prepare(
    `UPDATE agentsam_plugin_oauth_grants
     SET credentials_ciphertext=?,credential_format=?,updated_at=?
     WHERE id=? AND account_id=? AND credentials_ciphertext=? AND revoked_at IS NULL`,
  ).bind(sealed,GRANT_FORMAT,now(),grant.id,grant.account_id,grant.credentials_ciphertext).run();
  if (Number(updated?.meta?.changes ?? updated?.changes ?? 0) === 1) {
    grant.credentials_ciphertext = sealed;
    grant.credential_format = GRANT_FORMAT;
  } else {
    const current=await getPluginOAuthGrant(env,grant.account_id,grant.installation_id);
    if(!current||current.credentials_ciphertext===grant.credentials_ciphertext)throw refreshError('plugin_oauth_grant_changed');
    Object.assign(grant,current);
    return getPluginOAuthCredentials(env,grant);
  }
  return credentials;
}

export async function savePluginOAuthGrant(env, input = {}, options = {}) {
  const accountId = clean(input.accountId);
  const pluginId = clean(input.pluginId);
  const installationId = clean(input.installationId);
  const providerKey = clean(input.providerKey);
  if (!accountId || !pluginId || !installationId || !providerKey) {
    throw new Error('plugin_oauth_grant_fields_required');
  }
  const installation = await env.DB.prepare(
    `SELECT i.id,i.account_id,i.plugin_id,i.instance_key,i.enabled,i.setup_status,i.config_json,
            p.provider_key,p.plugin_key,p.plugin_kind
     FROM agentsam_plugin_installations i
     JOIN agentsam_plugins p ON p.id=i.plugin_id
     WHERE i.id=? AND i.account_id=? AND i.plugin_id=? LIMIT 1`,
  ).bind(installationId,accountId,pluginId).first();
  if (!installation || installation.provider_key !== providerKey || !['oauth','mcp'].includes(installation.plugin_kind)) {
    throw new Error('plugin_oauth_installation_not_owned');
  }
  const credentials = input.credentials && typeof input.credentials === 'object' ? input.credentials : {};
  if (!Object.keys(credentials).length) throw new Error('plugin_oauth_credentials_required');
  const grantId = 'pgrant_' + crypto.randomUUID().replace(/-/g,'').slice(0,16);
  const ciphertext = await sealPluginOAuthPayload(env,accountId,installationId,credentials);
  const scopes = normalizePluginOAuthScopes(input.scopes ?? credentials.scopes);
  const metadata = {
    ...(input.metadata && typeof input.metadata === 'object' ? input.metadata : {}),
    ...(input.providerAccountId ? { provider_account_id: clean(input.providerAccountId) } : {}),
  };
  delete metadata.__refresh_lease; // explicit consent invalidates any older refresh lease
  const expiresAt = input.expiresAt == null
    ? (credentials.expires_at == null ? null : Number(credentials.expires_at))
    : Number(input.expiresAt);
  const timestamp = now();
  const stateGuard = options.stateHash ? {
    sql: `EXISTS (
      SELECT 1 FROM agentsam_plugin_oauth_states
      WHERE state_hash=? AND account_id=? AND plugin_id=? AND (installation_id=? OR installation_id IS NULL)
        AND flow_kind='remote_plugin' AND consumed_at IS NOT NULL AND expires_at>?
    )`,
    args: [options.stateHash,accountId,pluginId,installationId,timestamp],
  } : {sql:'1',args:[]};
  let scopeGuard = {sql:'',args:[]};
  if (options.previousScopesJson === null) {
    scopeGuard = {sql:'WHERE agentsam_plugin_oauth_grants.revoked_at IS NOT NULL',args:[]};
  } else if (options.previousScopesJson !== undefined) {
    scopeGuard = {
      sql:'WHERE agentsam_plugin_oauth_grants.revoked_at IS NULL AND agentsam_plugin_oauth_grants.scopes_json=?',
      args:[options.previousScopesJson],
    };
  }
  const writeGrant = env.DB.prepare(
    `INSERT INTO agentsam_plugin_oauth_grants (
       id,account_id,plugin_id,installation_id,grant_kind,provider_key,provider_account_id,
       client_id,resource_url,issuer_url,credentials_ciphertext,credential_format,scopes_json,
       expires_at,connected_at,updated_at,revoked_at,last_refresh_at,last_refresh_error_code,
       refresh_failure_count,metadata_json
     )
     SELECT ?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,NULL,NULL,NULL,0,?
     WHERE ${stateGuard.sql}
     ON CONFLICT(installation_id) DO UPDATE SET
       grant_kind=excluded.grant_kind,provider_key=excluded.provider_key,
       provider_account_id=excluded.provider_account_id,client_id=excluded.client_id,
       resource_url=excluded.resource_url,issuer_url=excluded.issuer_url,
       credentials_ciphertext=excluded.credentials_ciphertext,
       credential_format=excluded.credential_format,scopes_json=excluded.scopes_json,
       expires_at=excluded.expires_at,updated_at=excluded.updated_at,revoked_at=NULL,
       last_refresh_error_code=NULL,refresh_failure_count=0,metadata_json=excluded.metadata_json
     ${scopeGuard.sql}`,
  ).bind(
    grantId,accountId,pluginId,installationId,clean(input.grantKind) || 'provider',providerKey,
    clean(input.providerAccountId) || null,clean(input.clientId) || null,
    clean(input.resourceUrl) || null,clean(input.issuerUrl) || null,ciphertext,GRANT_FORMAT,
    JSON.stringify(scopes),Number.isFinite(expiresAt) ? expiresAt : null,
    timestamp,timestamp,JSON.stringify(metadata),...stateGuard.args,...scopeGuard.args,
  );
  const resourceScope = {
    ...parseObject(input.resourceScope),
    owner: 'account',
    provider: providerKey,
    provider_account_id: clean(input.providerAccountId) || null,
    credential_authority: 'agentsam_plugin_oauth_grants',
  };
  // Single-authorization principle: savePluginOAuthGrant is only called from
  // explicit Connect/Reconnect callbacks (connector, cloudflare, gmail,
  // remote plugin). Authorizing the plugin IS the approval, so an explicit
  // connect clears any prior user_disabled switch-off and enables the
  // installation. Never report connected while the row stays disabled.
  const updateInstallation = env.DB.prepare(
    `UPDATE agentsam_plugin_installations
     SET secret_ref=(SELECT 'plugin-oauth-grant:' || g.id FROM agentsam_plugin_oauth_grants g
                     WHERE g.installation_id=agentsam_plugin_installations.id),
         config_json=json_remove(CASE WHEN json_valid(config_json) THEN config_json ELSE '{}' END,'$.user_disabled'),
         enabled=1,
         composer_visible=1,
         setup_status='connected',
         resource_scope_json=?,health_status='unknown',last_health_at=NULL,last_healthy_at=NULL,
         consecutive_failures=0,last_error_code=NULL,last_error_message=NULL,updated_at=?
     WHERE id=? AND account_id=? AND plugin_id=?
       AND EXISTS (SELECT 1 FROM agentsam_plugin_oauth_grants g
                   WHERE g.installation_id=agentsam_plugin_installations.id AND g.credentials_ciphertext=?)`,
  ).bind(JSON.stringify(resourceScope),timestamp,installationId,accountId,pluginId,ciphertext);
  // A failed installation or tool projection must leave the previous grant usable.
  const projections = options.project?.(stateGuard) || [];
  const results = await env.DB.batch([writeGrant,updateInstallation,...projections]);
  if (Number(results[0]?.meta?.changes ?? results[0]?.changes ?? 0)!==1) {
    throw new Error(options.stateHash ? 'plugin_oauth_state_cancelled' : 'plugin_oauth_grant_changed');
  }
  return getPluginOAuthGrant(env,accountId,installationId);
}

export async function updatePluginOAuthGrantCredentials(env, grant, credentials, options = {}) {
  if (!grant) throw refreshError('plugin_oauth_not_connected');
  const sealed = await sealPluginOAuthPayload(env,grant.account_id,grant.installation_id,credentials);
  const scopes = normalizePluginOAuthScopes(options.scopes ?? grant.scopes_json);
  const rawExpiry = options.expiresAt ?? credentials.expires_at ?? grant.expires_at ?? null;
  const expiresAt = rawExpiry == null ? null : Number(rawExpiry);
  const timestamp = now();
  const lease=grant[REFRESH_LEASE];
  const result = await env.DB.prepare(
    "UPDATE agentsam_plugin_oauth_grants SET credentials_ciphertext=?,credential_format=?,scopes_json=?,expires_at=?,updated_at=?,last_refresh_error_code=NULL,refresh_failure_count=0 "+
    "WHERE id=? AND account_id=? AND credentials_ciphertext=? AND revoked_at IS NULL "+
    "AND EXISTS (SELECT 1 FROM agentsam_plugin_installations i WHERE i.id=agentsam_plugin_oauth_grants.installation_id AND i.account_id=agentsam_plugin_oauth_grants.account_id AND i.enabled=1 AND i.setup_status<>'disabled') "+
    (lease?"AND json_extract(metadata_json,'$.__refresh_lease.owner')=?":""),
  ).bind(sealed,GRANT_FORMAT,JSON.stringify(scopes),Number.isFinite(expiresAt) ? expiresAt : null,
    timestamp,grant.id,grant.account_id,grant.credentials_ciphertext,...(lease?[lease]:[])).run();
  if(changes(result)===1){
    grant.credentials_ciphertext=sealed;
    grant.credential_format=GRANT_FORMAT;
    grant.scopes_json=JSON.stringify(scopes);
    grant.expires_at=Number.isFinite(expiresAt)?expiresAt:null;
  }
  const current=await getPluginOAuthGrant(env,grant.account_id,grant.installation_id);
  if(!current||Number(current.installation_enabled??1)!==1||current.setup_status==='disabled')throw refreshError('plugin_oauth_connection_disabled');
  if(changes(result)!==1&&current.credentials_ciphertext===grant.credentials_ciphertext)throw refreshError('plugin_oauth_refresh_in_progress');
  return current;
}

async function markRefresh(env,grant,{errorCode=null,authError=false}={}) {
  if(!grant?.id||!grant.credentials_ciphertext)return false;
  const timestamp=now();
  const lease=grant[REFRESH_LEASE];
  const condition="WHERE id=? AND account_id=? AND credentials_ciphertext=? AND revoked_at IS NULL "+
    (lease?"AND json_extract(metadata_json,'$.__refresh_lease.owner')=?":"");
  const args=[grant.id,grant.account_id,grant.credentials_ciphertext,...(lease?[lease]:[])];
  const changed=await env.DB.prepare(errorCode
    ? "UPDATE agentsam_plugin_oauth_grants SET last_refresh_at=?,last_refresh_error_code=?,refresh_failure_count=COALESCE(refresh_failure_count,0)+1,updated_at=? "+condition
    : "UPDATE agentsam_plugin_oauth_grants SET last_refresh_at=?,last_refresh_error_code=NULL,refresh_failure_count=0,updated_at=? "+condition
  ).bind(...(errorCode?[timestamp,errorCode,timestamp]:[timestamp,timestamp]),...args).run();
  if(changes(changed)!==1)return false;
  // Ciphertext guard prevents a stale in-flight failure from poisoning a newer
  // explicit reconnect or successful refresh between these two writes.
  const guard="WHERE id=? AND account_id=? AND enabled=1 AND setup_status<>'disabled' "+
    "AND EXISTS (SELECT 1 FROM agentsam_plugin_oauth_grants g WHERE g.id=? AND g.account_id=? AND g.credentials_ciphertext=? AND g.revoked_at IS NULL)";
  await env.DB.prepare(errorCode?
    "UPDATE agentsam_plugin_installations SET health_status=?,last_error_code=?,last_error_message=?,consecutive_failures=COALESCE(consecutive_failures,0)+1,updated_at=? "+guard:
    "UPDATE agentsam_plugin_installations SET health_status='unknown',last_error_code=NULL,last_error_message=NULL,consecutive_failures=0,updated_at=? "+guard
  ).bind(...(errorCode?[authError?'auth_error':'degraded',errorCode,errorCode,timestamp]:[timestamp]),
    grant.installation_id,grant.account_id,grant.id,grant.account_id,grant.credentials_ciphertext).run();
  return true;
}
export async function markPluginOAuthGrantRefreshSuccess(env,grant){
  return markRefresh(env,grant);
}
export async function markPluginOAuthGrantRefreshFailure(env,grant,code,options={}){
  // Do not persist upstream bodies or token-bearing error descriptions.
  const errorCode=clean(code).replace(/[^a-zA-Z0-9_.-]/g,'_').slice(0,120)||'oauth_refresh_failed';
  return markRefresh(env,grant,{errorCode,authError:options.authError!==false});
}

export async function revokePluginOAuthGrant(env, accountId, installationId) {
  const grant = await getPluginOAuthGrant(env,accountId,installationId,{includeRevoked:true});
  if (!grant) return { ok:false,error:'plugin_oauth_connection_not_found' };
  const timestamp = now();
  await env.DB.prepare(
    'UPDATE agentsam_plugin_oauth_grants SET credentials_ciphertext=NULL,revoked_at=?,updated_at=? WHERE id=? AND account_id=?',
  ).bind(timestamp,timestamp,grant.id,accountId).run();
  await env.DB.prepare(
    `UPDATE agentsam_plugin_installations
     SET secret_ref=NULL,
         setup_status=CASE WHEN COALESCE(CASE WHEN json_valid(config_json) THEN json_extract(config_json,'$.user_disabled') END,0)=1 THEN 'disabled' ELSE 'unconfigured' END,
         health_status='unknown',last_error_code=NULL,last_error_message=NULL,
         consecutive_failures=0,updated_at=?
     WHERE id=? AND account_id=?`,
  ).bind(timestamp,installationId,accountId).run();
  return { ok:true,connection_id:installationId };
}
