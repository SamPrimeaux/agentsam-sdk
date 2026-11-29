import { lookupAccountApiKey } from '@inneranimalmedia/agentsam-identity/core/account-api-key';
import { createAccountWorkspacePolicy } from '@inneranimalmedia/agentsam-identity/server/mcp-workspace-policy';

// An aak_ account key is verified against this worker's own agentsam_api_credentials.
// The shared identity helper owns hashing, revocation, expiry and the service-key rule.
async function localApiKeyContext(env,bearer){
  if(!bearer.startsWith('aak_'))return null;
  const key=await lookupAccountApiKey(env.DB,bearer);
  return key?{auth_type:'agentsam_api_key',owner_account_id:key.accountId,tokenPermissions:key.scopes}:null;
}

// Interactive sessions are resolved by Studio Identity before this fallback.
// Non-interactive callers must present an account API key issued and stored by
// Local Studio. Platform IAM tokens, MCP resource tokens and service keys are
// never introspected or accepted as Local Studio account authority.
export async function resolveMcpCliAccount(request, env, purpose) {
  const authorization=request.headers.get('authorization')||'';
  if(!/^Bearer\s+\S+$/i.test(authorization)||!env?.DB)return null;
  const bearer=authorization.replace(/^Bearer\s+/i,'').trim();
  const context=await localApiKeyContext(env,bearer);
  if(!context || context.auth_type!=='agentsam_api_key')return null;

  const scopes=new Set(context.tokenPermissions);
  // MCP registration is an interactive account action. The caller resolves a
  // validated Local Studio session before reaching this API-key-only fallback.
  if(purpose==='register')return null;
  if(purpose!=='workspace')return null;
  if(!(scopes.has('terminal:exec:local') && (scopes.has('account:read')||scopes.has('iam:workspaces'))))return null;

  const account=await env.DB.prepare("SELECT id FROM accounts WHERE id=? AND status='active'")
    .bind(context.owner_account_id).first();
  return account?.id||null;
}

export async function handleMcpWorkspacePolicy(request,env,accountId){
  const reply=(body,status)=>Response.json(body,{status,headers:{'cache-control':'no-store'}});
  if(!accountId)return reply({ok:false,error:'unauthorized'},401);
  if(request.method!=='GET')return reply({ok:false,error:'method_not_allowed'},405);
  const q=new URL(request.url).searchParams;
  const workspaceId=q.get('workspace_id'),connectionId=q.get('connection_id'),operation=q.get('operation');
  if(![workspaceId,connectionId].every(v=>typeof v==='string'&&/^[a-z0-9_-]{1,128}$/i.test(v))||
     !['workspace.read','workspace.stat','workspace.list'].includes(operation))return reply({ok:false,error:'mcp_workspace_context_invalid'},400);
  const decision=await createAccountWorkspacePolicy({db:env.DB,accountId,workspaceId,connectionId})({
    principal:{kind:'oauth',account_id:accountId},operation,
  });
  // This is an account policy decision, not a device grant. The local host
  // must separately validate its existing workspace capability and root.
  return decision.allowed?reply({ok:true,accountId,workspaceId,connectionId,instanceId:decision.instanceId,root:decision.root},200):
    reply({ok:false,error:decision.reason},403);
}
