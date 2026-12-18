/**
 * Read-only account connection probes. Use the same OAuth owners and provider
 * operations as the app. Never export bearer tokens or provider response bodies.
 */
import { connectorStatus, listGitHubConnectionRepositories, resolveConnectorAccess } from './connector-oauth.js';

const CLOUD_PROJECT_READ_SCOPES = [
  'https://www.googleapis.com/auth/cloud-platform.read-only',
  'https://www.googleapis.com/auth/cloud-platform',
];

export async function probeHostedProviderConnections(env, accountId, options = {}) {
  const status = options.connectorStatus || connectorStatus;
  const githubRepos = options.listGitHubConnectionRepositories || listGitHubConnectionRepositories;
  const googleAccess = options.resolveConnectorAccess || resolveConnectorAccess;
  const fetcher = options.fetchImpl || fetch;
  const observe = async provider => {
    let rows;
    try { rows = await status(env,accountId,provider); }
    catch { return {state:'unavailable',connections:[]}; }
    if (!Array.isArray(rows) || !rows.length) return {state:'no_connection_confirmed',connections:[]};
    const connections = [];
    // Bound provider resource probes; inventory can contain many connected accounts.
    for (const row of rows.slice(0,8)) {
      const result = {connection_id:row.connection_id, provider, status:row.status,
        granted_scopes:Array.isArray(row.scopes)?row.scopes:[],
        identity_evidence:row.status==='connected'?'connector_status_confirmed':'unverified',
        resource_probe:{state:'unverified'}};
      if (!['disabled','reconnect_required'].includes(row.status) && row.accountIdentifier) {
        try {
          if (provider==='github') {
            const url=new URL('https://agentsam.invalid/api/work/github/repos');
            url.searchParams.set('connection_id','github:'+row.accountIdentifier);
            const response=await githubRepos(new Request(url),env,accountId,fetcher);
            const data=await response.json().catch(()=>null);
            result.resource_probe={operation:'repository.list',state:response.ok&&data?.ok===true?'read_verified':'unverified',
              http_status:response.status, count:Array.isArray(data?.repositories)?data.repositories.length:null};
          } else if(provider==='google_cloud') {
            const grant=await googleAccess(env,accountId,'google_cloud',row.accountIdentifier,{requiredScopes:CLOUD_PROJECT_READ_SCOPES,fetchImpl:fetcher});
            if (!grant?.ok || !grant.accessToken) {
              result.resource_probe={operation:'projects.list',state:'unverified',reason:grant?.code||'credential_unavailable'};
            } else {
              const response=await fetcher('https://cloudresourcemanager.googleapis.com/v1/projects?pageSize=1',{
                headers:{authorization:'Bearer '+grant.accessToken,accept:'application/json'},
                redirect:'error',signal:AbortSignal.timeout(8000),
              });
              result.resource_probe={operation:'projects.list',state:response.ok?'read_verified':response.status===401||response.status===403?'needs_authorization':'unverified',
                http_status:response.status};
            }
          }
        } catch {result.resource_probe={...result.resource_probe,state:'probe_failed'};}
      }
      connections.push(result);
    }
    return {state:'observed',connections,truncated:rows.length>8};
  };
  const providers=await Promise.all(['github','google_cloud'].map(async provider=>[provider,await observe(provider)]));
  return {state:'observed',observed_at:new Date().toISOString(),providers:Object.fromEntries(providers),
    note:'Each connection is verified separately; resource reads do not imply write authority.'};
}
