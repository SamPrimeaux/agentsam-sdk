import { queryScopedBasinRuntimeProbes } from '@inneranimalmedia/agentsam-analytics/server';
import { createBasinSqlExecutor } from '@inneranimalmedia/agentsam-connector-cloudflare/families/basin';
import { resolveAccountProviderCredential } from './provider-credential-runtime.js';

// This host uses the existing installation's AGENTSAM_ACTIVITY destination.
// The portable connector does not know this bucket or the installation account.
const TARGET = Object.freeze({ bucket: 'agentsam-analytics', namespace: 'agentsam_runtime', table: 'events_v1' });
export const BASIN_TOKEN_NAME = 'CLOUDFLARE_BASIN_SQL_TOKEN';
const ACTIONS = {
  basin_credential_required: 'Add your existing Basin SQL token in account Vault (Cloudflare, CLOUDFLARE_BASIN_SQL_TOKEN), then refresh.',
  basin_destination_invalid: 'Ask the installation administrator to verify the Basin destination.',
  basin_permission_required: 'Check the saved token permissions for this Basin catalog, then refresh.',
  basin_rate_limited: 'Wait and refresh the history.',
  basin_query_unreachable: 'Check connectivity to Cloudflare and refresh.',
  basin_query_failed: 'Check Basin SQL and refresh.',
  basin_response_invalid: 'Ask support to inspect the Basin response contract.',
  basin_scope_mismatch: 'Ask support to inspect the analytics account isolation.',
  basin_vault_unavailable: 'Check your account Vault connection and refresh.',
};
function unavailable(code) {
  return { status: 'unavailable', reason: code, action: ACTIONS[code] || ACTIONS.basin_query_failed, eventCount: null, eventIds: [] };
}

/** Only called after the host has confirmed connection ownership.
 * Lake rows are not execution proofs: return exact IDs for comparison to D1.
 * A successful empty query is not a missing measurement.
 */
export async function readBasinRuntimeProbeEvidence(env, accountId, connectionId, {
  resolveCredential = resolveAccountProviderCredential,
  createExecutor = createBasinSqlExecutor,
  now = Date.now(),
} = {}) {
  if (!/^[a-f0-9]{32}$/i.test(env?.CLOUDFLARE_ACCOUNT_ID || '')) return unavailable('basin_destination_invalid');
  let credential;
  try {
    credential = await resolveCredential(env, accountId, {
      provider: 'cloudflare', secretName: BASIN_TOKEN_NAME, actor: 'agentsam:basin-runtime-probes',
    });
  } catch {
    return unavailable('basin_vault_unavailable');
  }
  if (!credential?.value || credential.accountId !== accountId || credential.provider !== 'cloudflare') {
    return unavailable('basin_credential_required');
  }
  try {
    const execute = createExecutor({ accountId: env.CLOUDFLARE_ACCOUNT_ID, bucket: TARGET.bucket, token: credential.value });
    const rows = await queryScopedBasinRuntimeProbes({
      accountId, connectionId, namespace: TARGET.namespace, table: TARGET.table,
      sinceUnixMs: Math.max(0, now - 30 * 86400000), execute,
    });
    if (!Array.isArray(rows) || rows.length > 100 || rows.some(row =>
      row.account_id !== accountId || row.source_id !== connectionId || typeof row.event_id !== 'string' || !row.event_id)) {
      return unavailable('basin_scope_mismatch');
    }
    const eventIds = [...new Set(rows.map(row => row.event_id))];
    return { status: 'queried', reason: null, action: null, eventCount: eventIds.length, eventIds };
  } catch (error) {
    const code = Object.hasOwn(ACTIONS, error?.code) ? error.code : 'basin_query_failed';
    return unavailable(code);
  }
}

/** Validate the exact named account credential against the actual catalog,
 * without reading any tenant records or making any configuration changes. */
export async function testBasinSqlCredential(env, accountId, credentialId, {
  resolveCredential = resolveAccountProviderCredential,
  createExecutor = createBasinSqlExecutor,
} = {}) {
  try {
    const credential = await resolveCredential(env, accountId, {
      provider: 'cloudflare', kind: 'provider_api_key', credentialId, secretName: BASIN_TOKEN_NAME,
      actor: 'agentsam:basin-vault-test',
    });
    if (!credential?.value || credential.accountId !== accountId || credential.provider !== 'cloudflare') {
      return { ok: false, reason: 'basin_credential_required', action: ACTIONS.basin_credential_required };
    }
    const execute = createExecutor({ accountId: env.CLOUDFLARE_ACCOUNT_ID, bucket: TARGET.bucket, token: credential.value });
    const rows = await execute('SELECT event_id FROM '+TARGET.namespace+'.'+TARGET.table+' WHERE 1 = 0 LIMIT 1');
    if (!Array.isArray(rows) || rows.length !== 0) throw Object.assign(new Error('scope'), { code: 'basin_scope_mismatch' });
    return { ok: true, kind: 'basin_sql' };
  } catch(error) {
    const reason = Object.hasOwn(ACTIONS, error?.code) ? error.code : 'basin_vault_unavailable';
    return { ok: false, reason, action: ACTIONS[reason] };
  }
}
