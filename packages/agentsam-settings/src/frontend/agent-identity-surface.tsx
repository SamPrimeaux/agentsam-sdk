import { useEffect, useRef, useState } from "react";
import { Bot, List, ShieldCheck, Monitor, Fingerprint, Mail, Pencil, ImagePlus, Send, Inbox, ChevronLeft, Settings, X } from "lucide-react";
import type { SettingsAgent, SettingsAgentDraft, SettingsAgentIdentity, SettingsHost } from "../contracts/index";

export type AgentProfileTab="Activity"|"Permissions"|"Computer"|"Identity"|"Mail";
const tabs=[["Activity",List],["Permissions",ShieldCheck],["Computer",Monitor],["Identity",Fingerprint],["Mail",Mail]] as const;
const field="agent-profile-field w-full min-h-11 rounded-xl border border-border bg-background px-3 py-2 text-sm";
const action="agent-profile-action rounded-xl border border-border px-4 py-3 text-sm";
const primary="agent-profile-primary rounded-full px-5 py-3 text-sm font-semibold disabled:opacity-40";
const emptyAppearance={companionId:null,avatarDataUrl:null};

async function thumbnail(file:File){
  if(!/^image\/(png|jpeg|webp|avif)$/.test(file.type)||file.size>12*1024*1024)throw new Error("Choose a PNG, JPEG, WebP or AVIF image under 12 MB.");
  const url=URL.createObjectURL(file);
  try{
    const img=new Image();img.src=url;await img.decode();
    const canvas=document.createElement("canvas");canvas.width=canvas.height=160;
    const ctx=canvas.getContext("2d");if(!ctx)throw new Error("Image processing unavailable.");
    const size=Math.min(img.naturalWidth,img.naturalHeight);
    ctx.drawImage(img,(img.naturalWidth-size)/2,(img.naturalHeight-size)/2,size,size,0,0,160,160);
    const data=canvas.toDataURL("image/webp",.78);
    if(data.length>65536)throw new Error("This image could not be compressed to the avatar size.");
    return data;
  }finally{URL.revokeObjectURL(url);}
}

export function AgentIdentitySurface({agent,draft,host,tab,onTab}:{agent:SettingsAgent|null;draft:SettingsAgentDraft;host:SettingsHost;tab:AgentProfileTab;onTab:(tab:AgentProfileTab)=>void}){
  const [data,setData]=useState<SettingsAgentIdentity|null>(null);
  const [loading,setLoading]=useState(false);
  const [busy,setBusy]=useState(false);
  const [error,setError]=useState("");
  const [editAppearance,setEditAppearance]=useState(false);
  const [mailStep,setMailStep]=useState<"intro"|"create"|null>(null);
  const [local,setLocal]=useState(draft.slug);
  const [domain,setDomain]=useState("");
  const [sender,setSender]=useState(draft.name);
  const [imageFailed,setImageFailed]=useState(false);
  const upload=useRef<HTMLInputElement>(null);
  const companions=host.listAgentCompanions?.()||[];
  const appearance=data?.appearance||emptyAppearance;
  const companion=companions.find(c=>c.id===appearance.companionId)||companions.find(c=>c.id===draft.slug)||companions.find(c=>c.id==="geaux")||companions[0];
  const src=appearance.avatarDataUrl||companion?.portraitUrl;
  const editable=Boolean(agent&&!agent.readOnly&&host.loadAgentIdentity);
  useEffect(()=>{setImageFailed(false);},[src]);
  useEffect(()=>{
    let live=true;
    if(agent&&host.loadAgentIdentity){
      setLoading(true);setError("");
      host.loadAgentIdentity(agent.id).then(value=>{if(live){setData(value);setDomain(value.domains.find(d=>d.canSend)?.id||"");}})
      .catch(e=>{if(live)setError(e instanceof Error?e.message:"Could not load agent identity.");})
      .finally(()=>{if(live)setLoading(false);});
    }
    return()=>{live=false;};
  },[agent?.id,host]);
  async function changeAppearance(next:SettingsAgentIdentity["appearance"]){
    if(!agent||!host.saveAgentAppearance)return;
    setBusy(true);setError("");
    try{setData(await host.saveAgentAppearance(agent.id,next));setEditAppearance(false);}
    catch(e){setError(e instanceof Error?e.message:"Could not save appearance.");}
    finally{setBusy(false);}
  }
  async function reserve(){
    if(!agent||!host.reserveAgentMail)return;
    setBusy(true);setError("");
    try{setData(await host.reserveAgentMail(agent.id,{localPart:local,domainId:domain,senderName:sender}));setMailStep(null);}
    catch(e){setError(e instanceof Error?e.message:"Could not reserve email.");}
    finally{setBusy(false);}
  }
  async function release(){
    if(!agent||!host.releaseAgentMail||!window.confirm("Release this pending address reservation?"))return;
    setBusy(true);setError("");
    try{setData(await host.releaseAgentMail(agent.id));}
    catch(e){setError(e instanceof Error?e.message:"Could not release email.");}
    finally{setBusy(false);}
  }
  return <div className="space-y-5">
    <header className="agent-identity-centered">
      <div className="agent-identity-avatar">
        {src&&!imageFailed?<img src={src} alt={companion?.name||"Agent avatar"} onError={()=>setImageFailed(true)}/>:<Bot size={48} aria-hidden="true"/>}
        <button aria-label="Customize agent appearance" type="button" disabled={!editable||loading} onClick={()=>setEditAppearance(v=>!v)} className="agent-identity-edit"><Pencil size={16}/></button>
      </div>
      <h2>{draft.name||"New agent"}</h2>
      <p className="text-sm text-muted-foreground">{agent?draft.active?"Enabled":"Disabled":"Not yet saved"}{companion?" · "+companion.name:""}</p>
      <div className="agent-identity-tabs" role="tablist" aria-label="Agent profile">
        {tabs.map(([name,Icon])=><button key={name} type="button" role="tab" aria-selected={tab===name} title={name} onClick={()=>onTab(name)}><Icon size={21}/><span>{name}</span></button>)}
      </div>
    </header>
    {editAppearance&&<section className="agent-identity-panel space-y-3" aria-label="Customize appearance">
      <div className="flex items-center justify-between"><h3 className="font-semibold">Customize appearance</h3><button type="button" aria-label="Close appearance" onClick={()=>setEditAppearance(false)}><X size={20}/></button></div>
      <input ref={upload} type="file" accept="image/png,image/jpeg,image/webp,image/avif" hidden onChange={async e=>{const f=e.target.files?.[0];if(!f)return;try{await changeAppearance({...appearance,avatarDataUrl:await thumbnail(f)});}catch(err){setError(err instanceof Error?err.message:"Image processing failed.");}e.target.value="";}}/>
      <button type="button" disabled={busy} className={action+" flex items-center gap-2 w-full"} onClick={()=>upload.current?.click()}><ImagePlus size={18}/> Upload image</button>
      <button type="button" disabled={busy} className={action+" w-full"} onClick={()=>void changeAppearance(emptyAppearance)}>Automatic appearance</button>
      <div className="agent-companion-picker">
        {companions.map(c=><button type="button" key={c.id} disabled={busy} aria-pressed={appearance.companionId===c.id&&!appearance.avatarDataUrl} onClick={()=>void changeAppearance({companionId:c.id,avatarDataUrl:null})}><img src={c.portraitUrl} alt=""/><span>{c.name}</span></button>)}
      </div>
      {agent && host.openCompanionStudio ? <button type="button" className={action+" w-full"} onClick={()=>host.openCompanionStudio?.(agent.id)}>Manage companion library and habitats</button> : null}
    </section>}
    {error&&<p className="agent-identity-error" role="alert">{error.replace(/_/g," ")}</p>}
    {tab==="Activity"&&<section className="agent-identity-panel"><h3 className="font-semibold">Activity</h3><p className="text-sm text-muted-foreground mt-2">Per-agent run history is not linked to these profiles yet. No activity is fabricated.</p>{data?.mail&&<p className="text-sm mt-3">Mail · {data.mail.address} · {data.mail.status.replace(/_/g," ")}</p>}</section>}
    {tab==="Mail"&&<section className="agent-identity-panel space-y-4" aria-label="Agent mail">
      {loading?<p role="status">Loading agent mail…</p>:!agent?<p>Save this agent before creating an email address.</p>:!data?<p className="text-muted-foreground">Agent email configuration is unavailable.</p>:data.mail?
        <><div className="flex items-center justify-between gap-2"><h3 className="font-semibold">Email identity</h3><Settings size={19}/></div><p className="break-all font-medium">{data.mail.address}</p><p className="text-sm text-muted-foreground">{data.mail.senderName}</p><p className="text-sm" role="status">{data.mail.status==="pending_routing"?"Address reserved. Inbound routing and sender verification are not complete; mail is not active.":data.mail.status.replace(/_/g," ")}</p>{data.mail.status==="pending_routing"&&editable?<button type="button" disabled={busy} className={action} onClick={()=>void release()}>Release reservation</button>:null}</>:
        mailStep==="intro"?<><h3 className="text-xl font-semibold">{draft.name}’s got mail</h3><div className="space-y-4"><p><Inbox size={22}/> <strong>Give your agent its own email</strong><br/><span className="text-sm text-muted-foreground">A dedicated address on an authorized domain.</span></p><p><Send size={22}/> <strong>Delegate your emails</strong><br/><span className="text-sm text-muted-foreground">Forward invitations, documents and requests after routing and verification are complete.</span></p><p><ShieldCheck size={22}/> <strong>You’re in control</strong><br/><span className="text-sm text-muted-foreground">Sending to others requires your authorization.</span></p></div><button type="button" className={primary+" w-full"} onClick={()=>setMailStep("create")}>Continue</button></>:
        mailStep==="create"?<><button type="button" className="flex gap-1 items-center" onClick={()=>setMailStep("intro")}><ChevronLeft size={18}/> Back</button><h3 className="text-xl font-semibold">Create an email for {draft.name}</h3><p className="text-sm text-muted-foreground">Choose how your agent appears to others.</p><label className="block space-y-1"><span>Email name</span><input className={field} value={local} onChange={e=>setLocal(e.target.value.toLowerCase())} autoCapitalize="none" autoCorrect="off"/></label><label className="block space-y-1"><span>Domain</span><select className={field} value={domain} onChange={e=>setDomain(e.target.value)}><option value="">Select an authorized domain</option>{data.domains.map(d=><option key={d.id} value={d.id} disabled={!d.canSend}>@{d.domain}{!d.canSend?" (sending not verified)":!d.canReceive?" (inbound not ready)":""}</option>)}</select></label>{!data.domains.some(d=>d.canSend)&&<p className="text-sm text-muted-foreground">No verified sending domains are available for this account.</p>}<label className="block space-y-1"><span>Sender name</span><input className={field} value={sender} onChange={e=>setSender(e.target.value)} maxLength={120}/></label><p className="text-xs text-muted-foreground">Creating an identity reserves the address. You will not be able to send or receive until mail routing and sender authorization are verified.</p><button className={primary+" w-full"} type="button" disabled={busy||!local||!domain||!sender.trim()||!editable} onClick={()=>void reserve()}>{busy?"Reserving…":"Reserve email"}</button></>:
        <div className="agent-mail-empty"><Mail size={48} aria-hidden="true"/><h3 className="text-lg font-semibold">Give {draft.name} an email address</h3><p className="text-sm text-muted-foreground">Your agent doesn’t have an email address yet.</p><button type="button" className={primary} disabled={!editable} onClick={()=>setMailStep("intro")}>Create an email</button></div>}
    </section>}
  </div>;
}
