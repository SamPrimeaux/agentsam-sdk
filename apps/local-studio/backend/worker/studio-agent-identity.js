// Account ownership is established by active membership, never by a caller-provided account id.
const reply=(body,status=200)=>Response.json(body,{status,headers:{"cache-control":"no-store"}});
const slug=/^[a-z][a-z0-9-]{0,63}$/;
const localPart=/^[a-z0-9](?:[a-z0-9._-]{0,62}[a-z0-9])?$/;
const image=/^data:image\/(?:png|jpeg|webp);base64,[A-Za-z0-9+/]+={0,2}$/;
const root="/api/settings/agents/";

async function ownedAgent(db,actor,id){
 return db.prepare("SELECT p.id,p.user_id AS account_id,p.slug,p.display_name,p.access_mode FROM agentsam_subagent_profile p JOIN accounts a ON a.id=p.user_id AND a.status='active' JOIN account_memberships m ON m.account_id=a.id AND m.user_id=? AND m.status='active' AND m.role IN ('owner','admin') WHERE p.id=? AND p.is_platform_global=0 AND p.is_active=1 LIMIT 1").bind(actor,id).first();
}

async function domains(db,account){
 const result=await db.prepare(`
  SELECT d.id,d.domain_name AS domain,
   MAX(CASE WHEN p.verification_status='verified' AND p.can_send=1 THEN 1 ELSE 0 END) AS can_send,
   MAX(CASE WHEN p.verification_status='verified' AND p.can_receive=1 THEN 1 ELSE 0 END) AS can_receive
  FROM domains d
  JOIN email_domain_providers p ON p.domain_id=d.id
  WHERE d.status='active' AND p.account_id=? AND p.status='active'
  GROUP BY d.id,d.domain_name
  ORDER BY d.domain_name
 `).bind(account).all();
 const output=[];
 for(const row of result.results||[]){
  const providerRows=await db.prepare(`
   SELECT id,provider,verification_status,can_send,can_receive,status,region
   FROM email_domain_providers
   WHERE account_id=? AND domain_id=? AND status='active'
   ORDER BY CASE provider WHEN 'resend' THEN 0 WHEN 'cloudflare' THEN 1 ELSE 2 END
  `).bind(account,row.id).all();
  const providers=(providerRows.results||[]).map(p=>({
   id:p.id,provider:p.provider,verificationStatus:p.verification_status,
   canSend:p.can_send===1&&p.verification_status==='verified',
   canReceive:p.can_receive===1&&p.verification_status==='verified',
   status:p.status,region:p.region||null,
  }));
  output.push({
   id:row.id,domain:row.domain,canSend:row.can_send===1,canReceive:row.can_receive===1,
   providers,
  });
 }
 return output;
}

async function readIdentity(db,agent){
 const [appearance,mail,availableDomains]=await Promise.all([
  db.prepare("SELECT companion_id AS companionId,avatar_data_url AS avatarDataUrl FROM agentsam_agent_appearance WHERE account_id=? AND agent_id=?").bind(agent.account_id,agent.id).first(),
  db.prepare(`
   SELECT e.id,e.address,e.display_name AS senderName,e.status,
    e.domain_id AS domainId,e.email_domain_provider_id AS providerId,
    p.provider,e.route_kind AS routeKind
   FROM email_addresses e
   LEFT JOIN email_domain_providers p ON p.id=e.email_domain_provider_id
   WHERE e.account_id=? AND e.agent_id=? AND e.address_type='mailbox'
    AND e.status IN ('pending','active','paused')
   ORDER BY CASE e.status WHEN 'active' THEN 0 WHEN 'pending' THEN 1 ELSE 2 END,
    e.updated_at DESC LIMIT 1
  `).bind(agent.account_id,agent.id).first(),
  domains(db,agent.account_id),
 ]);
 return {ok:true,appearance:appearance||{companionId:null,avatarDataUrl:null},mail:mail||null,domains:availableDomains};
}

export async function handleStudioAgentIdentity(request,env,actor){
 const match=new URL(request.url).pathname.slice(root.length).match(/^([a-z0-9_-]{3,91})\/(identity|appearance|mail)$/i);
 if(!match)return reply({ok:false,error:"agent_identity_route_not_found"},404);
 if(!actor)return reply({ok:false,error:"unauthorized"},401);
 const [,id,section]=match;
 const agent=await ownedAgent(env.DB,actor,id);
 if(!agent)return reply({ok:false,error:"agent_not_found_or_not_authorized"},404);
 if(section==="identity"&&request.method==="GET")return reply(await readIdentity(env.DB,agent));
 if(agent.access_mode!=="read_write")return reply({ok:false,error:"agent_read_only"},403);
 const origin=request.headers.get("origin");
 if((origin&&origin!==new URL(request.url).origin)||request.headers.get("sec-fetch-site")==="cross-site")return reply({ok:false,error:"origin_not_allowed"},403);

 if(section==="mail"&&request.method==="DELETE"){
  // A reservation can be released. An active address needs provider-side teardown first.
  const result=await env.DB.prepare(`
   UPDATE email_addresses
   SET status='deprecated',route_kind='none',
    route_config_json=json_set(route_config_json,'$.reservation_state','released'),
    updated_at=unixepoch()
   WHERE account_id=? AND agent_id=? AND address_type='mailbox' AND status='pending'
  `).bind(agent.account_id,id).run();
  if(!result.meta?.changes)return reply({ok:false,error:"mailbox_not_pending"},409);
  return reply(await readIdentity(env.DB,agent));
 }

 if(!((section==="appearance"&&request.method==="PUT")||(section==="mail"&&request.method==="POST")))return reply({ok:false,error:"method_not_allowed"},405);
 if(!request.headers.get("content-type")?.startsWith("application/json"))return reply({ok:false,error:"json_content_type_required"},415);
 const raw=await request.json().catch(()=>null);
 if(!raw||typeof raw!=="object"||Array.isArray(raw))return reply({ok:false,error:"invalid_request"},400);

 if(section==="appearance"){
  const companionId=raw.companionId??null, avatar=raw.avatarDataUrl??null;
  if((companionId!==null&&(typeof companionId!=="string"||!slug.test(companionId)))||(avatar!==null&&(typeof avatar!=="string"||avatar.length>65536||!image.test(avatar))))return reply({ok:false,error:"invalid_agent_appearance"},400);
  await env.DB.prepare("INSERT INTO agentsam_agent_appearance (account_id,agent_id,companion_id,avatar_data_url,updated_by) VALUES (?,?,?,?,?) ON CONFLICT(account_id,agent_id) DO UPDATE SET companion_id=excluded.companion_id,avatar_data_url=excluded.avatar_data_url,updated_by=excluded.updated_by,updated_at=unixepoch()").bind(agent.account_id,id,companionId,avatar,actor).run();
  return reply(await readIdentity(env.DB,agent));
 }

 const local=String(raw.localPart||"").trim().toLowerCase(), sender=String(raw.senderName||"").trim();
 if(!localPart.test(local)||local.includes("..")||!sender||sender.length>120||/[\r\n<>]/.test(sender))return reply({ok:false,error:"invalid_mail_identity"},400);
 const domain=(await domains(env.DB,agent.account_id)).find(d=>d.id===raw.domainId);
 if(!domain)return reply({ok:false,error:"domain_not_authorized"},403);
 const provider=(raw.providerId
  ?domain.providers.find(p=>p.id===raw.providerId&&p.canSend)
  :domain.providers.find(p=>p.canSend));
 if(!provider)return reply({ok:false,error:"domain_not_authorized_or_send_unverified"},403);
 const address=local+"@"+domain.domain.toLowerCase();

 const existingAgentAddress=await env.DB.prepare(
  "SELECT 1 AS used FROM email_addresses WHERE account_id=? AND agent_id=? AND address_type='mailbox' AND status IN ('pending','active') LIMIT 1",
 ).bind(agent.account_id,id).first();
 if(existingAgentAddress)return reply({ok:false,error:"agent_mailbox_already_reserved"},409);

 // Canonical address registry is authoritative. Legacy registries remain
 // collision checks during the compatibility period; no new legacy writes occur.
 const collision=await env.DB.prepare(`
  SELECT 1 AS used FROM email_addresses WHERE lower(address)=?
  UNION ALL SELECT 1 FROM resend_emails WHERE lower(address)=?
  UNION ALL SELECT 1 FROM professional_emails WHERE lower(email)=?
  UNION ALL SELECT 1 FROM email_routing WHERE lower(from_email)=?
  UNION ALL SELECT 1 FROM email_routing_rules
    WHERE lower(custom_address)=? OR (lower(custom_address)=? AND lower(domain)=?)
  UNION ALL SELECT 1 FROM agentsam_agent_mailboxes WHERE lower(address)=?
  LIMIT 1
 `).bind(address,address,address,address,address,local,domain.domain.toLowerCase(),address).first();
 if(collision)return reply({ok:false,error:"mail_address_unavailable"},409);

 try{
  const mailboxId="eaddr_"+crypto.randomUUID().replace(/-/g,"");
  const routeConfig={
   provider:provider.provider,
   reservation_state:"reserved",
   routing_configured:false,
   sender_verified:false,
   sender_name:sender,
   route_setup_required:true,
  };
  await env.DB.batch([
   env.DB.prepare(`
    INSERT INTO email_addresses (
     id,account_id,agent_id,domain_id,email_domain_provider_id,address,
     local_part,domain,display_name,label,purpose,address_type,route_kind,
     route_config_json,status,created_at,updated_at
    ) VALUES (?,?,?,?,?,?,?,?,?,?,?,'mailbox','agent',?,'pending',unixepoch(),unixepoch())
   `).bind(mailboxId,agent.account_id,id,domain.id,provider.id,address,local,domain.domain,sender,"Agent mailbox","agent_mailbox",JSON.stringify(routeConfig)),
   env.DB.prepare("INSERT INTO notifications (id,recipient_id,recipient_type,channel,subject,message,data,entity_type,entity_id,status) VALUES (?,?,'user','in_app',?,?,?,'agent_mailbox',?,'pending')")
    .bind("notif_"+crypto.randomUUID().replace(/-/g,""),actor,"Agent email setup started","The address "+address+" is reserved for "+agent.display_name+". Routing and sender verification are still required.",JSON.stringify({mailboxId,agentId:id,event:"agent_mail.reserved"}),mailboxId),
  ]);
 }catch(e){
  if(/unique|constraint|email_address_conflict|agent_mailbox_already_reserved/i.test(String(e?.message||e)))return reply({ok:false,error:"mail_address_or_agent_already_reserved"},409);
  throw e;
 }
 return reply(await readIdentity(env.DB,agent),201);
}
