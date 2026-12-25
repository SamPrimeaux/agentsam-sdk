import { getChatSession, createChatSession, listChatSessions, updateChatSession } from '@inneranimalmedia/agentsam-cms/chat-storage';

const json=(body,status=200,headers={})=>Response.json(body,{status,headers:{'cache-control':'private, no-store',...headers}});
const count=value=>Number.isSafeInteger(value)&&value>=0?value:0;
export async function handleSdkSessionSync(request,env,accountId) {
  if (!accountId) return json({ok:false,error:'Authentication is required.'},401);
  const url = new URL(request.url);
  const collection = url.pathname === '/api/sdk/sessions';
  if (!collection) return handleSessionDetail(request, env, accountId, url);
  if (request.method === 'GET') return handleSessionList(env, accountId, url);
  if (request.method!=='POST') return json({ok:false,error:'Use GET or POST.'},405,{allow:'GET, POST'});
  let input;
  try { input=await request.json(); } catch { return json({ok:false,error:'Invalid session metadata.'},400); }
  if (!input || !/^asess_[0-9a-f-]{36}$/i.test(input.conversation_id||'')) return json({ok:false,error:'A valid CLI conversation identifier is required.'},400);
  const id=input.conversation_id;
  const title=String(input.title||'Agent Sam session').trim().slice(0,160)||'Agent Sam session';
  const serverNow=Math.floor(Date.now()/1000);
  const now=Math.min(serverNow,Math.floor(Date.parse(input.updated_at)/1000)||serverNow);
  let row=await getChatSession(env.DB,accountId,id);
  if (!row) {
    try { row=await createChatSession(env.DB,{conversationId:id,accountId,title,sessionKind:'chat',now}); }
    catch(error) {
      row=await getChatSession(env.DB,accountId,id);
      if (!row) {
        const exists=await env.DB.prepare('SELECT 1 AS present FROM agentsam_chat_sessions WHERE conversation_id=? LIMIT 1').bind(id).first();
        if (exists) return json({ok:false,error:'The conversation could not be found or belongs to another account.'},404);
        return json({ok:false,error:'Session storage is temporarily unavailable.'},503);
      }
    }
  }
  if (row.state!=='active' || row.session_kind!=='chat') return json({ok:false,error:'This conversation is not an active chat.'},409);
  const updated=await env.DB.prepare(`UPDATE agentsam_chat_sessions SET title=?,updated_at=?,last_model_key=COALESCE(?,last_model_key),
    total_tokens_in=MAX(total_tokens_in,?),total_tokens_out=MAX(total_tokens_out,?)
    WHERE conversation_id=? AND account_id=? AND state='active' AND updated_at<=?`)
    .bind(title,serverNow,input.model_key?String(input.model_key).slice(0,160):null,count(input.tokens_in),count(input.tokens_out),id,accountId,now).run();
  row=await getChatSession(env.DB,accountId,id);
  if (!row || row.state!=='active') return json({ok:false,error:'Conversation is no longer active.'},409);
  // A retry after a lost acknowledgement is a no-op if the cloud already
  // has the submitted payload (or greater monotonic token counters).
  if (Number(updated?.meta?.changes ?? updated?.changes ?? 0) === 0 &&
      (row.title!==title || (input.model_key && row.last_model_key!==String(input.model_key).slice(0,160)) ||
       row.total_tokens_in<count(input.tokens_in) || row.total_tokens_out<count(input.tokens_out)))
    return json({ok:false,error:'Session metadata has changed on the server. Refresh before retrying.'},409);
  return json({ok:true,session:{conversation_id:row.conversation_id,account_id:row.account_id,title:row.title,state:row.state,updated_at:row.updated_at}});
}


// SDK history is metadata only: never expose transcript/digest storage keys.
function detail(row) {
  return {
    conversation_id: row.conversation_id, account_id: row.account_id, title: row.title,
    created_at: row.created_at, updated_at: row.updated_at, state: row.state,
    session_kind: row.session_kind, project_id: row.project_id, is_starred: row.is_starred,
    message_count: row.message_count, artifact_count: row.artifact_count,
    last_model_key: row.last_model_key, last_turn_status: row.last_turn_status,
    last_turn_at: row.last_turn_at, total_tokens_in: row.total_tokens_in, total_tokens_out: row.total_tokens_out,
    parent_conversation_id: row.parent_conversation_id, expires_at: row.expires_at,
    state_changed_at: row.state_changed_at,
  };
}
function listed(row, accountId) {
  return {
    conversation_id: row.id, account_id: accountId, title: row.title, project_id: row.projectId,
    is_starred: row.pinned, updated_at: row.updatedAt, created_at: row.createdAt,
    message_count: row.messageCount, artifact_count: row.artifactCount,
    last_turn_status: row.lastTurnStatus, last_model_key: row.lastModelKey,
    last_turn_at: row.lastTurnAt, total_tokens_in: row.tokensIn, total_tokens_out: row.tokensOut,
    state_changed_at: row.stateChangedAt, state: row.state, session_kind: row.kind,
    parent_conversation_id: row.parentConversationId, expires_at: row.expiresAt,
  };
}
function integer(params, key, fallback, min, max) {
  if (!params.has(key)) return fallback;
  const value = params.get(key);
  if (!/^\d+$/.test(value) || !Number.isSafeInteger(Number(value)) || Number(value)<min || Number(value)>max) throw new TypeError('invalid_parameter');
  return Number(value);
}
async function handleSessionList(env, accountId, url) {
  const p=url.searchParams;
  const allowed=new Set(['state','kind','q','since','until','sort','limit','cursor_updated_at','cursor_id','durable','parent']);
  if ([...p.keys()].some(key=>!allowed.has(key)||p.getAll(key).length!==1)) return json({ok:false,error:'Unsupported or repeated session query parameter.'},400);
  let opts;
  try {
    const state=p.get('state')||'active', sessionKind=p.get('kind')||'chat', sort=p.get('sort')||'newest';
    if (!['active','archived','trashed','all'].includes(state) || !['chat','side_chat','subagent'].includes(sessionKind) || !['newest','oldest'].includes(sort)) throw new TypeError('invalid_filter');
    const durable=p.get('durable')||'true';
    if (!['true','false'].includes(durable)) throw new TypeError('invalid_durable');
    const limit=integer(p,'limit',50,1,100);
    const since=integer(p,'since',0,0,9999999999);
    const until=integer(p,'until',Math.floor(Date.now()/1000),0,9999999999);
    if (since>until || (p.has('cursor_updated_at')!==p.has('cursor_id'))) throw new TypeError('invalid_cursor');
    const id=p.get('cursor_id');
    if (id!==null && (!id || id.length>256)) throw new TypeError('invalid_cursor');
    const after=id===null?null:{id,updatedAt:integer(p,'cursor_updated_at',null,since,until)};
    const query=p.get('q')||'', parentConversationId=p.get('parent')||null;
    if(query.length>100 || (parentConversationId && parentConversationId.length>256)) throw new TypeError('invalid_query');
    opts={state,sessionKind,sort,durableOnly:durable==='true',limit,since,until,after,query,parentConversationId};
  } catch { return json({ok:false,error:'Invalid session query parameters.'},400); }
  const rows=await listChatSessions(env.DB,accountId,{...opts,limit:opts.limit+1,includeSyncMetadata:true});
  const page=rows.slice(0,opts.limit);
  const last=page.at(-1);
  return json({ok:true,account_id:accountId,sessions:page.map(row=>listed(row,accountId)),
    until:opts.until,next_cursor:rows.length>opts.limit&&last?{updated_at:last.updatedAt,id:last.id}:null});
}
async function version(row) {
  const value=JSON.stringify([row.updated_at,row.title,row.is_starred,row.state,row.project_id]);
  const digest=await crypto.subtle.digest('SHA-256',new TextEncoder().encode(value));
  return '"'+Array.from(new Uint8Array(digest),v=>v.toString(16).padStart(2,'0')).join('')+'"';
}
async function handleSessionDetail(request,env,accountId,url) {
  let id;
  try { id=decodeURIComponent(url.pathname.slice('/api/sdk/sessions/'.length)); }
  catch { return json({ok:false,error:'Invalid conversation identifier.'},400); }
  if (!id || id.length>256 || id.includes('/')) return json({ok:false,error:'Invalid conversation identifier.'},400);
  if (!['GET','PATCH','DELETE'].includes(request.method)) return json({ok:false,error:'Use GET, PATCH or DELETE.'},405,{allow:'GET, PATCH, DELETE'});
  const row=await getChatSession(env.DB,accountId,id);
  if (!row) return json({ok:false,error:'Session not found.'},404);
  const etag=await version(row);
  if (request.method==='GET') return json({ok:true,session:detail(row)},200,{etag});
  if (row.session_kind!=='chat') return json({ok:false,error:'Only chat sessions can be managed here.'},409);
  const match=request.headers.get('if-match');
  if (!match) return json({ok:false,error:'Retrieve the current session and supply If-Match.'},428);
  if (match!==etag) return json({ok:false,error:'Session metadata has changed. Refresh before retrying.'},412);
  let patch={state:'trashed'};
  if (request.method==='PATCH') {
    try { patch=await request.json(); } catch { return json({ok:false,error:'Invalid session patch.'},400); }
    const keys=patch&&typeof patch==='object'&&!Array.isArray(patch)?Object.keys(patch):[];
    if (!keys.length||keys.some(key=>!['title','pinned','state','projectId'].includes(key))||
      ('title' in patch&&(typeof patch.title!=='string'||!patch.title.trim()||patch.title.length>160))||
      ('pinned' in patch&&typeof patch.pinned!=='boolean')||
      ('state' in patch&&!['active','archived','trashed'].includes(patch.state))||
      ('projectId' in patch&&patch.projectId!==null&&(typeof patch.projectId!=='string'||!patch.projectId.trim()||patch.projectId.length>128)))
      return json({ok:false,error:'Invalid session patch.'},400);
  }
  try {
    if (!await updateChatSession(env.DB,accountId,id,patch,{expected:row})) return json({ok:false,error:'Session metadata has changed. Refresh before retrying.'},412);
  } catch (error) {
    if (error instanceof TypeError) return json({ok:false,error:'Invalid or unavailable session metadata.'},400);
    throw error;
  }
  const updated=await getChatSession(env.DB,accountId,id);
  return json({ok:true,session:detail(updated)},200,{etag:await version(updated)});
}
