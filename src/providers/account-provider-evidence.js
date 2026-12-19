/** Hosted provider discovery. No provider secret export or machine fallback. */
import { studioRequest } from '../remote-control/studio-client.js';
import { resolveAccountAuthority } from '../lib/auth.js';
import { getAccountModelInventory } from '../commands/account-model-inventory.js';

function strings(value) {
  return Array.isArray(value) ? [...new Set(value.filter(v => typeof v === 'string' && v))] : [];
}
function failure(error) {
  return { state: error?.status === 401 || error?.status === 403 ? 'needs_authorization' : 'unavailable',
    http_status: error?.status || null };
}

export async function collectHostedCloudflare(options = {}) {
  if (options.discoverRemote === false || options.noNetwork) return { state:'skipped', plane:'account', probes:{} };
  const request = options.requestStudio || studioRequest;
  const authority = options.accountAuthority || await (options.authorityLoader || resolveAccountAuthority)({
    env: options.env, home: options.home,
  });
  if (!authority?.value) return {state:'account_auth_required',plane:'account',probes:{}};
  const get = route => request(route, {
    env: options.env, home: options.home, root: options.root,
    hostOrigin: options.hostOrigin || authority.session?.host_origin || undefined,
    authorityMode:'account', authorityLoader:async()=>authority, fetchImpl:options.accountFetchImpl || options.fetchImpl,
  });
  try {
    const [connection, permissions] = await Promise.all([
      get('/api/connections/cloudflare'), get('/api/connections/cloudflare/permissions'),
    ]);
    if (connection?.ok !== true || permissions?.ok !== true) return {state:'unavailable',plane:'account',probes:{}};
    const selected = connection.connection;
    // Never combine different provider accounts or independently selected grants.
    if (!selected || connection.account_selection_required || permissions.account_selection_required ||
        !selected.connection_id || selected.connection_id !== permissions.connection_id) {
      return {state: selected ? 'account_selection_required' : 'not_connected',plane:'account',
        offered_count: permissions.available_permissions?.length ?? null,probes:{},
        next:'agentsam cloudflare login --list-packs'};
    }
    const scopes = strings(permissions.granted_scopes);
    const observedScopes = strings(selected.scopes);
    if (scopes.length !== observedScopes.length || scopes.some(s=>!observedScopes.includes(s))) {
      return {state:'grant_changed_during_discovery',plane:'account',probes:{}};
    }
    const capabilities = (permissions.available_capabilities || []).map(row => {
      const required = strings(row.scopes);
      return { id:row.id,label:row.label,scopes:required,
        grant_state:required.length ? required.every(s=>scopes.includes(s)) ? 'granted' : 'missing_scope' : 'unknown' };
    });
    const probes = {};
    let resourceState = 'skipped';
    if (options.probe !== false) {
      try {
        const resources = await get('/api/connections/cloudflare/resources?connection_id='+encodeURIComponent(selected.connection_id));
        resourceState = resources?.status || 'unknown';
        for (const family of ['r2','images','stream','d1']) {
          const row = resources?.[family];
          if (row) probes['cloudflare.'+family] = {
            operation:'read',status:row.status || 'unknown',
            verified:resources?.ok === true && row.status === 'connected' && row.available === true,
            count:Number.isFinite(row.count) ? row.count : null,
            source:'hosted_cloudflare_resource_probe',
          };
        }
      } catch(error) { resourceState = failure(error).state; }
    }
    return {state:'grant_observed',plane:'account',auth_source:'hosted_oauth',connection_id:selected.connection_id,
      account_id:selected.cloudflare_account_id || null,expires_at:selected.expires_at || null,
      offered_count:permissions.available_permissions?.length ?? null,granted_scopes:scopes,
      granted_count:scopes.length,capabilities,probes,resource_state:resourceState,
      note:'Current selected grant; only tested resource reads are verified. No local credential fallback.',
      next:'agentsam cloudflare login --list-packs'};
  } catch(error) {return {...failure(error),plane:'account',probes:{}};}
}

export async function collectHostedProviderEvidence(options = {}) {
  if (options.noNetwork || options.discoverRemote === false) return {state:'skipped',plane:'account'};
  const authority = options.accountAuthority || await (options.authorityLoader || resolveAccountAuthority)({
    env:options.env,home:options.home,
  });
  if (!authority?.value) return {state:'account_auth_required',plane:'account'};
  const request = options.requestStudio || studioRequest;
  let context = options.accountContext;
  try {
    context ||= await request('/api/sdk/context?include=capabilities&probe=providers',{
      env:options.env,home:options.home,root:options.root,
      hostOrigin:options.hostOrigin || authority.session?.host_origin || undefined,
      authorityMode:'account',authorityLoader:async()=>authority,fetchImpl:options.accountFetchImpl || options.fetchImpl,
    });
  } catch(error) {return {...failure(error),plane:'account'};}
  if (context?.authenticated !== true || !context.account_id) return {state:'identity_unverified',plane:'account'};
  const [cloudflare,models] = await Promise.all([
    collectHostedCloudflare({...options,accountAuthority:authority}),
    (options.modelInventoryLoader || getAccountModelInventory)({
      env:options.env,home:options.home,root:options.root,authority,
      fetchImpl:options.accountFetchImpl || options.fetchImpl,
    }).catch(()=>({ok:false})),
  ]);
  return {state:'identity_verified',plane:'account',account_id:context.account_id,
    provider_inventory:context.provider_inventory || {state:'unavailable'},
    cloudflare,model_inventory:{state:models.ok ? 'inventory_verified':'unverified',
      count:models.ok ? models.inventory?.availableModels?.length ?? null : null},
    note:'Installation, grant, login and vault metadata are recorded state; only live probes establish operation evidence.'};
}
