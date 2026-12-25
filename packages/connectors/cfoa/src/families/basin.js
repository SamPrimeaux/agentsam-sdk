/**
 * Read-only Basin Catalog/Pipelines discovery from an authenticated Cloudflare
 * connector client. Do not persist tokens or assume account permissions.
 */
export async function discoverBasinResources(client) {
  if (!client || typeof client.request !== 'function' || !client.accountId) {
    return { enabled: false, status: 'unavailable', source: 'not configured', warehouses: [], pipelines: [], catalogTables: [], checkedAt: null };
  }
  const account=encodeURIComponent(client.accountId);
  const [catalog,pipelines]=await Promise.allSettled([
    client.request('GET', `/accounts/${account}/basin-catalog`,{operation:'basin.catalog.list'}),
    client.request('GET', `/accounts/${account}/pipelines/v1/pipelines`,{operation:'basin.pipelines.list'}),
  ]);
  if (catalog.status==='rejected'&&pipelines.status==='rejected') {
    return {enabled:true,status:'permission_required',source:'Cloudflare Basin API',
      warehouses:[],pipelines:[],catalogTables:[],checkedAt:null};
  }
  const warehouses=Array.isArray(catalog.value?.result?.warehouses)?catalog.value.result.warehouses.map(w=>({
    id:String(w.id),label:String(w.name||w.bucket||w.id),status:String(w.status||'unknown'),
  })):[];
  const response=pipelines.status==='fulfilled'?pipelines.value:{};
  const list=Array.isArray(response.result)?response.result:
    Array.isArray(response.result?.results)?response.result.results:[];
  return {enabled:true,status:catalog.status==='fulfilled'?'connected':'permission_required',
    source:'Cloudflare Basin API',warehouses,
    pipelines:list.map(p=>({id:String(p.id),label:String(p.name||p.id),status:String(p.status||'unknown'),lastEventAt:null})),
    // Catalog table list needs separately authorized Iceberg catalog discovery.
    // Never turn a warehouse into fictitious tables.
    catalogTables:[],checkedAt:new Date().toISOString()};
}

/** Construct a dedicated Basin SQL transport. No OAuth or environment fallback.
 * Callers must supply an authorized token and build their own scoped SQL.
 */
export function createBasinSqlExecutor({ accountId, bucket, token, fetchImpl = globalThis.fetch, timeoutMs = 15000 } = {}) {
  const fail = (code) => Object.assign(new Error(code), { code });
  if (!/^[a-f0-9]{32}$/i.test(accountId || '') || !/^[a-z0-9][a-z0-9-]{1,62}$/.test(bucket || '')) {
    throw fail('basin_destination_invalid');
  }
  if (typeof token !== 'string' || !token.trim() || /[\r\n]/.test(token)) throw fail('basin_credential_required');
  const endpoint = 'https://api.sql.cloudflarestorage.com/api/v1/accounts/' + accountId + '/basin-sql/query/' + bucket;
  const performFetch = fetchImpl === globalThis.fetch ? globalThis.fetch.bind(globalThis) : fetchImpl;
  return async (query) => {
    if (typeof query !== 'string' || !/^\s*SELECT\b/i.test(query) || query.length > 10000) throw fail('basin_query_invalid');
    let response;
    try {
      response = await performFetch(endpoint, {
        method: 'POST',
        redirect: 'error',
        headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json', Accept: 'application/json' },
        body: JSON.stringify({ query }),
        signal: AbortSignal.timeout(timeoutMs),
      });
    } catch {
      throw fail('basin_query_unreachable');
    }
    if (response.status === 401 || response.status === 403) throw fail('basin_permission_required');
    if (response.status === 429) throw fail('basin_rate_limited');
    if (!response.ok) throw fail('basin_query_failed');
    let body;
    try { body = await response.json(); } catch { throw fail('basin_response_invalid'); }
    if (body?.success !== true) throw fail('basin_query_failed');
    if (!Array.isArray(body.result?.rows) || body.result.rows.some(row => !row || typeof row !== 'object' || Array.isArray(row))) {
      throw fail('basin_response_invalid');
    }
    return body.result.rows;
  };
}
