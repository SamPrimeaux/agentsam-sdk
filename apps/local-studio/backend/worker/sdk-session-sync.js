import { getChatSession, createChatSession } from '@inneranimalmedia/agentsam-cms/chat-storage';

const json=(body,status=200)=>Response.json(body,{status,headers:{'cache-control':'private, no-store'}});
const count=value=>Number.isSafeInteger(value)&&value>=0?value:0;
export async function handleSdkSessionSync(request,env,accountId) {
  if (!accountId) return json({ok:false,error:'Authentication is required.'},401);
  if (request.method!=='POST') return json({ok:false,error:'Use POST to synchronize session metadata.'},405);
  let input;
  try { input=await request.json(); } catch { return json({ok:false,error:'Invalid session metadata.'},400); }
  if (!input || !/^asess_[0-9a-f-]{36}$/i.test(input.conversation_id||'')) return json({ok:false,error:'A valid CLI conversation identifier is required.'},400);
  const id=input.conversation_id;
  const title=String(input.title||'Agent Sam session').trim().slice(0,160)||'Agent Sam session';
  const now=Math.min(Math.floor(Date.now()/1000),Math.floor(Date.parse(input.updated_at)/1000)||Math.floor(Date.now()/1000));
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
  await env.DB.prepare(`UPDATE agentsam_chat_sessions SET title=?,updated_at=?,last_model_key=COALESCE(?,last_model_key),
    total_tokens_in=MAX(total_tokens_in,?),total_tokens_out=MAX(total_tokens_out,?)
    WHERE conversation_id=? AND account_id=? AND state='active' AND updated_at<=?`)
    .bind(title,now,input.model_key?String(input.model_key).slice(0,160):null,count(input.tokens_in),count(input.tokens_out),id,accountId,now).run();
  row=await getChatSession(env.DB,accountId,id);
  if (!row || row.state!=='active') return json({ok:false,error:'Conversation is no longer active.'},409);
  return json({ok:true,session:{conversation_id:row.conversation_id,account_id:row.account_id,title:row.title,state:row.state,updated_at:row.updated_at}});
}
