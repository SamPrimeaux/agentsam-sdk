import { cloneElement, isValidElement, useCallback, useEffect, useId, useMemo, useRef, useState } from "react";
import type { FormEvent, ReactElement, ReactNode } from "react";
import {
  AlertCircle, ArrowDownUp, Check, ChevronLeft, ChevronRight, Copy, Eye, EyeOff,
  KeyRound, LockKeyhole, Plus, RefreshCw, Search, Server, ShieldCheck, Trash2, X,
} from "lucide-react";
import type {
  KeyManagerHost, SettingsCredential, SettingsCredentialAccess, SettingsCredentialSubject,
  SettingsMintInput, SettingsMintResult, SettingsPermissionOption, SettingsSecret, SettingsSecretInput,
  SettingsService, SettingsVaultDiagnostic,
} from "../contracts";

type Props = {
  view: string;
  host: KeyManagerHost;
  onChanged?: () => Promise<void>;
  initialService?: string;
  startAdd?: boolean;
};

const inputClass = "min-h-10 w-full rounded-lg border border-border bg-background px-3 py-2 text-sm text-foreground outline-none focus:ring-2 focus:ring-accent/40 disabled:opacity-50";
const btn = "inline-flex min-h-9 items-center justify-center gap-1.5 rounded-lg px-3 py-1.5 text-sm font-medium focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent disabled:pointer-events-none disabled:opacity-45";
const primary = btn + " bg-foreground text-background hover:opacity-90";
const secondary = btn + " border border-border text-foreground hover:bg-muted";
const danger = btn + " border border-destructive/40 text-destructive hover:bg-destructive/10";
const tiny = "text-xs leading-relaxed text-muted-foreground";
const pageSize = 15;
const subjectLabels = {account:"Account",repo:"Repository",instance:"Machine instance",connection:"Machine connection"} as const;

function human(value: string | undefined | null) {
  return value ? value.replace(/[_-]/g, " ").replace(/^./, (c) => c.toUpperCase()) : "Unavailable";
}
function dateLabel(value?: number | string | null, empty = "Unavailable") {
  if (!value || value === "Never" || value === "Unavailable") return empty;
  if (value === "No expiration") return value;
  const date = typeof value === "number" ? new Date(value * 1000) : new Date(value);
  return Number.isNaN(date.getTime()) ? empty : date.toLocaleDateString(undefined, {month:"short",day:"numeric",year:"numeric"});
}
const errors: Record<string, string> = {
  credential_subject_not_found: "This resource is no longer available to your account. Refresh the subject inventory.",
  credential_subject_id_required: "Select an authorized resource.",
  credential_expiration_invalid: "Choose a future expiration date.",
  scopes_required: "Select at least one explicitly authorized capability.",
  unknown_scopes: "One or more selected capabilities are no longer available.",
  no_read_only_capabilities: "No eligible read-only capabilities are available.",
  credential_access_unavailable: "Your credential permissions could not be loaded.",
  credential_receipt_unavailable: "The issuance receipt could not be confirmed. Refresh inventory before retrying.",
  provider_test_not_supported: "A safe verification probe is not available for this credential.",
  provider_credential_rejected: "The provider rejected authentication. Check the credential with the provider.",
  provider_connection_failed: "The provider could not be reached or verified.",
  provider_not_available: "This service does not accept account Vault credentials.",
  vault_kms_downgrade_refused: "The Vault refused a custody downgrade.",
  credential_name_conflict: "This name already belongs to an existing credential. Use a distinct name.",
  secret_name_conflict: "A secret already uses this name. Add a replacement with a distinct name.",
  vault_active_secret_exists: "An existing active record has this name. Save a uniquely named credential and verify it separately.",
  credential_admin_required: "Your account role is not authorized to view or manage credentials.",
  credential_permanent_requires_owner: "Only an account owner may explicitly issue a credential without expiration.",
  vault_secret_conflict: "A secret already uses this name. Add a replacement with a distinct name.",
  authenticated_account_required: "Sign in to an AgentSam account to continue.",
  credential_access_denied: "Your current account role does not authorize this action.",
  passkey_required: "Confirm the credential change with your configured passkey.",
  passkey_cancelled: "Confirmation cancelled.",
};
function safeError(cause: unknown, fallback = "The request could not be confirmed. Refresh the inventory before retrying.") {
  const code = cause instanceof Error ? cause.message : "";
  if (errors[code]) return errors[code];
  // Never concatenate arbitrary host/transport text into a protected input surface.
  if (/^[a-z][a-z0-9_-]{1,80}$/.test(code)) return fallback + " (" + code + ")";
  return fallback;
}
function Status({value,tone}: {value:string; tone?:"good"|"bad"|"neutral"|"warn"}) {
  const color = tone === "good" ? "border-emerald-500/25 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300"
    : tone === "bad" ? "border-destructive/30 bg-destructive/10 text-destructive"
    : tone === "warn" ? "border-amber-500/25 bg-amber-500/10 text-amber-800 dark:text-amber-200"
    : "border-border bg-muted/50 text-muted-foreground";
  return <span className={"inline-flex max-w-full items-center rounded-full border px-2 py-0.5 text-[11px] font-medium leading-4 " + color}>{value}</span>;
}
function Notice({children,tone="error"}:{children:ReactNode;tone?:"error"|"info"|"success"}) {
  return <div role={tone === "error" ? "alert" : "status"} className={"flex items-start gap-2 rounded-lg border p-3 text-sm leading-relaxed " + (tone==="error"?"border-destructive/30 bg-destructive/5 text-destructive":tone==="success"?"border-emerald-500/25 bg-emerald-500/5 text-foreground":"border-border bg-muted/25 text-muted-foreground")}>
    {tone === "success" ? <Check className="mt-0.5 size-4 shrink-0"/> : <AlertCircle className="mt-0.5 size-4 shrink-0"/>}<div className="min-w-0 break-words">{children}</div>
  </div>;
}
function Header({title,description,action}:{title:string;description:string;action?:ReactNode}) {
  return <header className="flex flex-wrap items-start justify-between gap-4 border-b border-border pb-4"><div className="min-w-0"><h2 className="text-lg font-semibold tracking-tight">{title}</h2><p className="mt-1 max-w-2xl text-sm leading-relaxed text-muted-foreground">{description}</p></div><div className="flex flex-wrap items-center gap-2">{action}</div></header>;
}
function Field({label,children,hint}:{label:string;children:ReactNode;hint?:string}) {
  const id=useId();
  const nativeControl=isValidElement(children)&&typeof children.type==="string"&&["input","select","textarea"].includes(children.type);
  return <div className="block min-w-0">{nativeControl?<label htmlFor={id} className="mb-1.5 block text-sm font-medium">{label}</label>:<span className="mb-1.5 block text-sm font-medium">{label}</span>}{nativeControl?cloneElement(children as ReactElement<{id?:string;"aria-describedby"?:string}>,{id,"aria-describedby":hint?id+"-help":undefined}):children}{hint && <p id={id+"-help"} className={"mt-1 "+tiny}>{hint}</p>}</div>;
}
function Dialog({title,description,children,onClose,busy=false}:{title:string;description?:string;children:ReactNode;onClose:()=>void;busy?:boolean}) {
  const ref=useRef<HTMLDialogElement>(null);
  useEffect(() => {const node=ref.current;if(node&&!node.open)node.showModal();return()=>{if(node?.open)node.close();};},[]);
  return <dialog ref={ref} aria-label={title} onCancel={event=>{event.preventDefault();if(!busy)onClose();}} className="fixed inset-0 m-auto max-h-[94dvh] w-[calc(100%-1rem)] max-w-2xl overflow-y-auto rounded-xl border border-border bg-background p-0 text-foreground shadow-2xl backdrop:bg-black/55 sm:w-full">
    <div className="p-4 sm:p-6"><header className="flex items-start justify-between gap-3"><div><h3 className="text-lg font-semibold tracking-tight">{title}</h3>{description&&<p className={"mt-1 "+tiny}>{description}</p>}</div><button type="button" aria-label="Close dialog" disabled={busy} className={secondary+" shrink-0 px-2"} onClick={onClose}><X className="size-4"/></button></header><div className="mt-5">{children}</div></div>
  </dialog>;
}
function SearchBox({value,onChange,label}:{value:string;onChange:(s:string)=>void;label:string}) {
  return <div className="relative min-w-0 flex-1"><Search className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-muted-foreground"/><input className={inputClass+" pl-9"} aria-label={label} placeholder={label} value={value} onChange={e=>onChange(e.target.value)}/></div>;
}
function Empty({title,description}:{title:string;description:string}) {
  return <div className="rounded-lg border border-dashed border-border p-7 text-center"><p className="text-sm font-semibold">{title}</p><p className={"mx-auto mt-1 max-w-md "+tiny}>{description}</p></div>;
}
function Loading({label}:{label:string}) {
  return <div role="status" className="flex min-h-32 items-center justify-center gap-2 rounded-lg border border-border text-sm text-muted-foreground"><RefreshCw className="size-4 animate-spin"/>{label}</div>;
}
function Detail({label,children}:{label:string;children:ReactNode}) {
  return <div className="min-w-0"><dt className={tiny}>{label}</dt><dd className="mt-1 break-words text-sm font-medium">{children}</dd></div>;
}
function Pages({total,page,onPage}:{total:number;page:number;onPage:(n:number)=>void}) {
  const count=Math.max(1,Math.ceil(total/pageSize));const current=Math.min(page,count-1);
  return <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-muted-foreground"><span>{total?Math.min(current*pageSize+1,total)+"–"+Math.min((current+1)*pageSize,total)+" of "+total: "0 results"}</span><div className="flex gap-1"><button type="button" aria-label="Previous page" className={secondary+" px-2"} disabled={current===0} onClick={()=>onPage(current-1)}><ChevronLeft className="size-4"/></button><button type="button" aria-label="Next page" className={secondary+" px-2"} disabled={current>=count-1} onClick={()=>onPage(current+1)}><ChevronRight className="size-4"/></button></div></div>;
}
function getPage<T>(items:T[],page:number) {const p=Math.min(page,Math.max(0,Math.ceil(items.length/pageSize)-1));return items.slice(p*pageSize,(p+1)*pageSize);}
function CopyValue({value,label}:{value:string;label:string}) {
  const [outcome,setOutcome]=useState("");
  return <button type="button" className={secondary} onClick={()=>void navigator.clipboard.writeText(value).then(()=>setOutcome("Copied")).catch(()=>setOutcome("Could not copy"))}><Copy className="size-3.5"/>{outcome||label}</button>;
}
function OneTimeSecret({receipt,onClose,rotation}:{receipt:SettingsMintResult;onClose:()=>void;rotation:boolean}) {
  const [revealed,setRevealed]=useState(false);
  return <Dialog title={rotation?"Replacement credential issued":"Credential issued"} description="This is the only time the full credential can be retrieved." onClose={onClose}>
    <div className="space-y-4"><Notice tone="success">{rotation?"Keep using your previous credential until the replacement is installed and verified; revoke the old key explicitly afterwards.":"The server returned a new credential. Save it in a secure password manager or use your approved credential-store workflow."}</Notice>
      <Field label="One-time credential"><div className="flex gap-2"><input readOnly value={receipt.secretOnce} type={revealed?"text":"password"} spellCheck={false} autoComplete="off" className={inputClass+" min-w-0 font-mono"} aria-label="One-time credential"/><button type="button" className={secondary+" px-2"} aria-label={revealed?"Hide credential":"Reveal credential"} onClick={()=>setRevealed(!revealed)}>{revealed?<EyeOff className="size-4"/>:<Eye className="size-4"/>}</button></div></Field>
      <dl className="grid gap-3 rounded-lg border border-border p-3 sm:grid-cols-2"><Detail label="Name">{receipt.credential.name}</Detail><Detail label="Tracking ID"><code>{receipt.credential.trackingId}</code></Detail>{receipt.env&&<Detail label="Compatible environment variable"><code>{receipt.env}</code></Detail>}</dl>
      <div className="flex flex-wrap justify-end gap-2"><CopyValue value={receipt.secretOnce} label="Copy credential"/><button type="button" className={primary} onClick={onClose}>Done</button></div>
    </div></Dialog>;
}
function credentialStatus(item:SettingsCredential) {
  if(item.status!=="active")return {value:human(item.status),tone:"neutral" as const};
  if(item.expiresAtUnix&&item.expiresAtUnix-Date.now()/1000<7*86400)return {value:"Expiring",tone:"warn" as const};
  return {value:"Active",tone:"good" as const};
}
function scopeLabel(item:SettingsCredential) {return item.subjectType?subjectLabels[item.subjectType]:"Unavailable";}
function subjectLabel(item:SettingsCredential,subjects:SettingsCredentialSubject[]) {
  return subjects.find(s=>s.type===item.subjectType&&s.id===item.subjectId)?.label || item.subjectId || "Unavailable";
}
function CredentialDetails({item,subjects,permissions,canViewUsage,onClose}:{item:SettingsCredential;subjects:SettingsCredentialSubject[];permissions:SettingsPermissionOption[];canViewUsage:boolean;onClose:()=>void}) {
  return <Dialog title={item.name} description="Credential identity and observed account metadata" onClose={onClose}>
    <div className="space-y-5"><div className="flex flex-wrap items-center gap-2"><Status {...credentialStatus(item)}/><span className={tiny}>{item.kind==="service"?"Service credential":item.kind==="account"?"Account credential":"Provider credential"}</span><CopyValue value={item.trackingId} label="Copy tracking ID"/></div>
      <dl className="grid grid-cols-2 gap-4"><Detail label="Tracking ID"><code>{item.trackingId}</code></Detail><Detail label="Safe key prefix"><code>{item.secretPreview||"Unavailable"}</code></Detail><Detail label="Account owner">{item.accountId||"Unavailable"}</Detail><Detail label="Issuing actor">{item.mintedBy||item.createdBy||"Unavailable"}</Detail><Detail label="Subject">{scopeLabel(item)} · {subjectLabel(item,subjects)}</Detail><Detail label="Client">{human(item.clientType)}</Detail><Detail label="Authority">{human(item.authorityType)}</Detail><Detail label="Created">{dateLabel(item.createdAtUnix||item.created)}</Detail><Detail label="Expires">{dateLabel(item.expiresAtUnix||item.expires,"No expiration reported")}</Detail><Detail label="Last observed use">{dateLabel(item.lastUsedAtUnix||item.lastUsed)}</Detail>{item.rotatedFrom&&<Detail label="Rotated from"><code>{item.rotatedFrom}</code></Detail>}</dl>
      <section className="space-y-2 border-t border-border pt-4"><h4 className="text-sm font-semibold">Issued permissions</h4><p className={tiny}>These are the recorded grants. Effective authorization also depends on the subject and current account policy at execution time.</p>{item.scopes?.length?<div className="max-h-48 space-y-1.5 overflow-y-auto">{item.scopes.map(scope=><div className="rounded-md bg-muted/40 p-2 text-xs" key={scope}><code className="break-all font-medium">{scope}</code><div className="mt-0.5 text-muted-foreground">{scope==="*"?"Account wildcard":permissions.find(p=>p.key===scope)?.description||"Registry description unavailable"}</div></div>)}</div>:<p className={tiny}>{item.permissions||"Unavailable"}</p>}</section>
      <section className="space-y-2 border-t border-border pt-4"><h4 className="text-sm font-semibold">Usage and spending</h4><Detail label="Observed monthly spend">{canViewUsage?item.monthlySpend||"Unavailable":"Not authorized"}</Detail>{canViewUsage&&item.observedUsage?.status==="partial"&&<dl className="grid grid-cols-2 gap-3 rounded-lg border border-border p-3"><Detail label="Observed ACP records">{item.observedUsage.observations??"Unavailable"}</Detail><Detail label="ACP reservations">{item.observedUsage.reservations??"Unavailable"}</Detail><Detail label="Period start">{dateLabel(item.observedUsage.periodStartUnix)}</Detail><Detail label="Period end">{dateLabel(item.observedUsage.periodEndUnix)}</Detail><div className="col-span-2"><p className={tiny}>Client-reported execution observations are partial and are not settled billing.</p></div></dl>}<p className={tiny}>Per-key usage breakdowns and hard limits are unavailable unless the host supplies enforceable attribution and policy. Missing telemetry does not mean zero requests or spend.</p></section>
    </div>
  </Dialog>;
}
function AccessDetails({access,onClose}:{access:SettingsCredentialAccess|null;onClose:()=>void}) {
  return <Dialog title="Your access" description="Current permissions reported by the authenticated host, not inferred from the page." onClose={onClose}>{!access?<Notice>Credential access evidence is unavailable. Administrative actions are disabled.</Notice>:<div className="space-y-3"><Detail label="Account role">{human(access.role)}</Detail><dl className="divide-y divide-border rounded-lg border border-border">{([["View inventory",access.canView],["Create credentials",access.canCreate],["Issue replacements",access.canRotate],["Revoke credentials",access.canRevoke],["View usage",access.canViewUsage],["Per-credential spending controls",access.spendControlsSupported]] as const).map(([label,on])=><div key={label} className="flex items-center justify-between gap-3 p-3 text-sm"><dt>{label}</dt><dd><Status value={on?"Allowed":label.includes("spending")?"Unavailable":"Not authorized"} tone={on?"good":"neutral"}/></dd></div>)}</dl><Detail label="Supported subjects">{access.subjectTypes.map(type=>subjectLabels[type]).join(", ")||"Unavailable"}</Detail></div>}</Dialog>;
}
function MintDialog({host,access,permissions,subjects,onClose,onReceipt}:{host:KeyManagerHost;access:SettingsCredentialAccess;permissions:SettingsPermissionOption[];subjects:SettingsCredentialSubject[];onClose:()=>void;onReceipt:(r:SettingsMintResult)=>void}) {
  const [step,setStep]=useState(0), [kind,setKind]=useState<"account"|"service">("account"), [client,setClient]=useState<NonNullable<SettingsMintInput["clientType"]>>("cli"), [name,setName]=useState("");
  const [subjectType,setSubjectType]=useState<SettingsCredentialSubject["type"]>("account"),[subjectId,setSubjectId]=useState(""),[subjectQuery,setSubjectQuery]=useState("");
  const [expiration,setExpiration]=useState<SettingsMintInput["expiration"]>("30 days"),[customDate,setCustomDate]=useState("");
  const [mode,setMode]=useState<SettingsMintInput["access"]>("custom"),[picked,setPicked]=useState<string[]>([]),[query,setQuery]=useState("");
  const [saving,setSaving]=useState(false),[error,setError]=useState("");
  const eligible=permissions.filter(p=>kind==="account"||p.serviceSupported);
  const grouped=eligible.filter(p=>(p.key+" "+p.description+" "+p.domain).toLowerCase().includes(query.trim().toLowerCase())).reduce<Record<string,SettingsPermissionOption[]>>((map,p)=>{(map[p.domain]||=[]).push(p);return map;},{});
  const browseSubjects=subjects.filter(s=>s.type===subjectType&&(s.label+" "+s.id).toLowerCase().includes(subjectQuery.trim().toLowerCase()));
  const chosenSubject=subjects.find(s=>s.type===subjectType&&s.id===subjectId);
  const expiry=customDate?Math.floor(new Date(customDate+"T23:59:59").getTime()/1000):NaN;
  const validPurpose=!!name.trim()&&(subjectType==="account"||!!chosenSubject);
  const validPolicy=(mode==="custom"?picked.length>0:mode==="read-only"?eligible.some(p=>!p.mutating):kind==="account")&&(expiration!=="custom"||Number.isFinite(expiry)&&expiry>Date.now()/1000);
  async function submit(event:FormEvent) {
    event.preventDefault();setError("");
    if(step===0&&validPurpose){setStep(1);return;}
    if(step===1&&validPolicy){setStep(2);return;}
    if(step!==2||!validPurpose||!validPolicy||!access.canCreate||!host.mintCredential||saving)return;
    setSaving(true);
    try {
      const result=await host.mintCredential({kind,name:name.trim(),clientType:client,subjectType,subjectId:subjectType==="account"?undefined:subjectId,expiration,expiresAtUnix:expiration==="custom"?expiry:undefined,access:mode,scopes:mode==="custom"?picked:undefined});
      onReceipt(result);
    }catch(cause){setError(safeError(cause));}finally{setSaving(false);}
  }
  return <Dialog title="Create AgentSam credential" description={["Purpose and authority","Permissions and lifetime","Review and issue"][step]} onClose={onClose} busy={saving}>
    <form className="space-y-4" onSubmit={event=>void submit(event)}><div className="grid grid-cols-3 gap-1.5" aria-label={"Step "+(step+1)+" of 3"}>{["Purpose","Permissions","Review"].map((text,i)=><span key={text} className={"rounded-md border px-2 py-2 text-center text-xs font-medium "+(i===step?"border-foreground bg-foreground text-background":"border-border text-muted-foreground")}>{text}</span>)}</div>
    {step===0&&<><fieldset className="grid gap-2 sm:grid-cols-2"><legend className="mb-2 text-sm font-medium">Credential identity</legend>{(["account","service"] as const).map(k=><button key={k} type="button" aria-pressed={kind===k} className={"rounded-lg border p-3 text-left "+(kind===k?"border-foreground bg-muted/40":"border-border")} onClick={()=>{setKind(k);setClient(k==="service"?"integration":"cli");setSubjectType("account");setSubjectId("");setPicked([]);setMode("custom");}}><div className="flex items-center gap-2 text-sm font-semibold">{k==="account"?<KeyRound className="size-4"/>:<Server className="size-4"/>}{human(k)} credential</div><p className={"mt-1 "+tiny}>{k==="account"?"Delegated access to AgentSam clients.":"Purpose-scoped automation and workloads."}</p></button>)}</fieldset>
      <Field label="Name"><input className={inputClass} required maxLength={80} value={name} onChange={e=>setName(e.target.value)} placeholder="e.g. Repository automation" autoComplete="off"/></Field>
      <Field label="Client type"><select className={inputClass} value={client} onChange={e=>setClient(e.target.value as typeof client)}><option value="cli">CLI</option><option value="ci">CI / automation</option><option value="agent">Agent</option><option value="integration">Integration</option></select></Field>
      {kind==="service"?<><Field label="Authorized subject type"><select className={inputClass} value={subjectType} onChange={e=>{setSubjectType(e.target.value as typeof subjectType);setSubjectId("");setSubjectQuery("");}}>{access.subjectTypes.map(type=><option key={type} value={type}>{subjectLabels[type]}</option>)}</select></Field>{subjectType!=="account"?<div className="space-y-2"><SearchBox value={subjectQuery} onChange={setSubjectQuery} label="Search authorized resources"/><Field label="Resource"><select required className={inputClass} value={subjectId} onChange={e=>setSubjectId(e.target.value)}><option value="">Choose a resource</option>{browseSubjects.map(s=><option key={s.id} value={s.id}>{s.label} · {s.id}</option>)}</select></Field>{!browseSubjects.length&&<Notice tone="info">No matching authorized resources were returned. A raw resource ID cannot be used.</Notice>}</div>:<p className={tiny}>This service represents the signed-in account and receives only its explicitly selected grants.</p>}</>:<Notice tone="info">The signed-in account owns this credential. Its subject cannot be changed to another account.</Notice>}</>}
    {step===1&&<><fieldset><legend className="mb-2 text-sm font-medium">Permissions</legend><div className="grid gap-2 sm:grid-cols-2">{(["custom","read-only"] as const).map(m=><button key={m} type="button" aria-pressed={mode===m} className={"rounded-lg border p-3 text-left "+(mode===m?"border-foreground bg-muted/40":"border-border")} onClick={()=>setMode(m)}><b className="text-sm">{m==="custom"?"Restricted / custom":"Read only"}</b><p className={"mt-1 "+tiny}>{m==="custom"?"Explicit capabilities from the live registry.":"Eligible non-mutating capabilities only."}</p></button>)}</div></fieldset>
      {!eligible.length&&<Notice>Permission registry returned no eligible capabilities. Reload settings before issuing a credential.</Notice>}
      {mode==="custom"&&<><SearchBox value={query} onChange={setQuery} label="Search permission registry"/><p className={tiny}>{picked.length} selected</p><div className="max-h-60 space-y-3 overflow-y-auto rounded-lg border border-border p-3">{Object.entries(grouped).map(([domain,options])=><fieldset key={domain}><legend className="mb-2 text-xs font-semibold">{human(domain)}</legend>{options.map(option=><label key={option.key} className="flex items-start gap-2 border-b border-border/50 py-2 last:border-0"><input type="checkbox" checked={picked.includes(option.key)} className="mt-1 size-4 shrink-0 accent-current" onChange={e=>setPicked(current=>e.target.checked?[...current,option.key]:current.filter(key=>key!==option.key))}/><span className="min-w-0 flex-1"><span className="flex flex-wrap items-center gap-2 text-xs font-medium"><code className="break-all">{option.key}</code><Status value={option.mutating?"Mutating":"Read"} tone={option.mutating?"warn":"neutral"}/></span><span className={"block "+tiny}>{option.description}</span></span></label>)}</fieldset>)}{!Object.keys(grouped).length&&<p className={tiny}>No matching permissions.</p>}</div></>}
      <Field label="Expiration"><select className={inputClass} value={expiration} onChange={e=>setExpiration(e.target.value as typeof expiration)}>{["1 day","7 days","30 days","90 days","1 year","custom",...(access.role==="owner"?["never"]:[])].map(value=><option key={value} value={value}>{value==="custom"?"Custom date":value==="never"?"Never (if permitted)":value}</option>)}</select></Field>
      {expiration==="custom"&&<Field label="Expiration date (local)"><input className={inputClass} type="date" required value={customDate} onChange={e=>setCustomDate(e.target.value)}/></Field>}
      <p className={tiny}>Spending remains subject to account and runtime policy. Credential-specific hard limits are not available from this host.</p>
    </>}
    {step===2&&<><dl className="grid grid-cols-2 gap-4 rounded-lg border border-border p-4"><Detail label="Name">{name}</Detail><Detail label="Identity">{human(kind)} credential</Detail><Detail label="Client">{human(client)}</Detail><Detail label="Subject">{subjectType==="account"?"Signed-in account":chosenSubject?.label||"Unavailable"}</Detail><Detail label="Expiration">{expiration==="custom"?dateLabel(expiry):human(expiration)}</Detail><Detail label="Permissions">{mode==="custom"?picked.length+" selected":"Eligible read-only"}</Detail></dl>{mode==="custom"&&<div className="max-h-36 overflow-y-auto rounded-lg border border-border p-3 text-xs">{picked.map(scope=><code className="block break-all" key={scope}>{scope}</code>)}</div>}<Notice tone="info">Issuing creates a real account credential. The backend is authoritative for the final grants and may reject unsupported or unauthorized permissions.</Notice></>}
    {error&&<Notice>{error}</Notice>}<div className="flex flex-wrap justify-between gap-2 border-t border-border pt-4"><button type="button" className={secondary} disabled={saving} onClick={()=>step===0?onClose():setStep(step-1)}>{step===0?"Cancel":"Back"}</button><button type="submit" className={primary} disabled={saving||(step===0?!validPurpose:!validPolicy)}>{saving?"Issuing…":step===2?"Issue credential":"Continue"}{step!==2&&<ChevronRight className="size-4"/>}</button></div></form>
  </Dialog>;
}

function CredentialsView({host,onChanged}:Props) {
  const [items,setItems]=useState<SettingsCredential[]>([]),[permissions,setPermissions]=useState<SettingsPermissionOption[]>([]),[subjects,setSubjects]=useState<SettingsCredentialSubject[]>([]),[access,setAccess]=useState<SettingsCredentialAccess|null>(null);
  const [loading,setLoading]=useState(true),[failed,setFailed]=useState(false),[error,setError]=useState(""),[notice,setNotice]=useState(""),[saving,setSaving]=useState(false);
  const [query,setQuery]=useState(""),[state,setState]=useState("active"),[kind,setKind]=useState("all"),[sort,setSort]=useState("newest"),[page,setPage]=useState(0);
  const [mint,setMint]=useState(false),[receipt,setReceipt]=useState<{result:SettingsMintResult;rotation:boolean}|null>(null),[details,setDetails]=useState<SettingsCredential|null>(null),[showAccess,setShowAccess]=useState(false),[confirm,setConfirm]=useState<{action:"rotate"|"revoke";item:SettingsCredential}|null>(null);
  const generation=useRef(0);
  const refresh=useCallback(async()=>{
    const seq=++generation.current;setLoading(true);setError("");setFailed(false);
    const [list,opts,grants,resources]=await Promise.allSettled([
      host.listCredentials?host.listCredentials():Promise.reject(new Error("credential_inventory_unavailable")),
      host.listPermissionOptions?host.listPermissionOptions():Promise.reject(new Error("credential_permissions_unavailable")),
      host.listCredentialAccess?host.listCredentialAccess():Promise.reject(new Error("credential_access_unavailable")),
      host.listCredentialSubjects?host.listCredentialSubjects():Promise.reject(new Error("credential_subject_inventory_unavailable")),
    ]);
    if(generation.current!==seq)return;
    if(list.status==="fulfilled")setItems(list.value);else{setItems([]);setFailed(true);setError(safeError(list.reason,"Credential inventory could not be loaded."));}
    setPermissions(opts.status==="fulfilled"?opts.value:[]);
    setAccess(grants.status==="fulfilled"?grants.value:null);
    setSubjects(resources.status==="fulfilled"?resources.value:[]);
    setLoading(false);
  },[host]);
  useEffect(()=>{void refresh();return()=>{generation.current++;};},[refresh]);
  const afterChange=async()=>{await refresh();try{await onChanged?.();}catch{setError("Change confirmed. Related settings could not refresh.");}};
  async function confirmAction() {
    if(!confirm||saving)return;const {action,item}=confirm;setSaving(true);setError("");setNotice("");
    try {
      if(action==="rotate"&&access?.canRotate&&host.rotateCredential){const result=await host.rotateCredential(item.id);setReceipt({result,rotation:true});setConfirm(null);await afterChange();}
      else if(action==="revoke"&&access?.canRevoke&&host.revokeCredential){await host.revokeCredential(item.id);setConfirm(null);setNotice("Credential revoked.");await afterChange();}
      else throw new Error("credential_access_denied");
    }catch(cause){setError(safeError(cause));setConfirm(null);}finally{setSaving(false);}
  }
  const filtered=useMemo(()=>items.filter(item=>(state==="all"||state==="historical"&&item.status!=="active"||state==="expiring"&&credentialStatus(item).value==="Expiring"||item.status===state)&&(kind==="all"||item.kind===kind)&&[item.name,item.trackingId,item.prefix,item.clientType,item.subjectType,item.subjectId,item.createdBy].join(" ").toLowerCase().includes(query.trim().toLowerCase())).sort((a,b)=>sort==="name"?a.name.localeCompare(b.name):sort==="expiry"?(a.expiresAtUnix??Infinity)-(b.expiresAtUnix??Infinity):(b.createdAtUnix||0)-(a.createdAtUnix||0)),[items,state,kind,query,sort]);
  return <div className="space-y-4">
    <Header title="AgentSam credentials" description="Manage delegated account and purpose-scoped service credentials. Full values are returned once; inventory contains only safe identifiers." action={<><button type="button" className={secondary} onClick={()=>setShowAccess(true)}><ShieldCheck className="size-4"/>Your access</button><button type="button" aria-label="Refresh credentials" className={secondary+" px-2"} disabled={loading||saving} onClick={()=>void refresh()}><RefreshCw className={"size-4 "+(loading?"animate-spin":"")}/></button><button type="button" className={primary} disabled={!access?.canCreate||!host.mintCredential||loading||saving||!permissions.length} onClick={()=>setMint(true)}><Plus className="size-4"/>Create credential</button></>}/>
    {error&&<Notice>{error}</Notice>}{notice&&<Notice tone="success">{notice}</Notice>}{!loading&&!access&&<Notice tone="info">Administrative access could not be verified. Credential mutations are disabled; refresh to retry.</Notice>}
    <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">{[["Active",items.filter(i=>i.status==="active").length],["Expiring",items.filter(i=>credentialStatus(i).value==="Expiring").length],["Historical",items.filter(i=>i.status!=="active").length],["Usage",access?.canViewUsage?"Attributed only":"Unavailable"]].map(([label,count])=><div className="rounded-lg border border-border px-3 py-2.5" key={label}><p className={tiny}>{label}</p><p className="mt-0.5 text-base font-semibold">{failed||loading?"—":count}</p></div>)}</div>
    <div className="flex flex-wrap gap-2"><SearchBox value={query} onChange={value=>{setQuery(value);setPage(0);}} label="Search credentials"/><select aria-label="Filter credential status" className={inputClass+" w-auto grow sm:grow-0"} value={state} onChange={e=>{setState(e.target.value);setPage(0);}}>{["active","expiring","historical","expired","revoked","all"].map(s=><option key={s} value={s}>{human(s)}</option>)}</select><select aria-label="Filter credential identity" className={inputClass+" w-auto grow sm:grow-0"} value={kind} onChange={e=>{setKind(e.target.value);setPage(0);}}>{["all","account","service"].map(k=><option key={k} value={k}>{k==="all"?"All types":human(k)}</option>)}</select><div className="relative"><ArrowDownUp className="pointer-events-none absolute left-2 top-1/2 size-3.5 -translate-y-1/2 text-muted-foreground"/><select aria-label="Sort credentials" className={inputClass+" w-auto pl-7"} value={sort} onChange={e=>{setSort(e.target.value);setPage(0);}}><option value="newest">Newest</option><option value="name">Name</option><option value="expiry">Expires</option></select></div></div>
    {loading?<Loading label="Loading credential inventory…"/>:failed?<Empty title="Inventory unavailable" description="Refresh to request the current account's credentials."/>:filtered.length?<><div className="overflow-hidden rounded-xl border border-border"><div className="hidden grid-cols-[minmax(0,1.5fr)_minmax(0,1fr)_minmax(0,0.8fr)_minmax(0,0.8fr)_6rem] gap-3 border-b border-border bg-muted/30 px-4 py-2.5 text-xs font-medium text-muted-foreground xl:grid"><span>Name / tracking ID</span><span>Subject / client</span><span>Expires / last use</span><span>Monthly spend</span><span>Actions</span></div>
      <ul className="divide-y divide-border">{getPage(filtered,page).map(item=><li key={item.id} className="grid min-w-0 grid-cols-2 items-center gap-3 p-3 sm:p-4 xl:grid-cols-[minmax(0,1.5fr)_minmax(0,1fr)_minmax(0,0.8fr)_minmax(0,0.8fr)_6rem]"><div className="col-span-2 flex min-w-0 items-start gap-3 xl:col-span-1"><div className="flex size-9 shrink-0 items-center justify-center rounded-lg border border-border bg-muted"><KeyRound className="size-4"/></div><div className="min-w-0"><button type="button" className="block break-words text-left text-sm font-semibold hover:underline" onClick={()=>setDetails(item)}>{item.name}</button><div className="mt-1 flex flex-wrap gap-1.5"><Status {...credentialStatus(item)}/><span className={tiny}>{human(item.kind)}</span></div><code className="mt-1 block truncate text-xs text-muted-foreground" title={item.trackingId}>{item.trackingId}</code></div></div><div className="min-w-0"><span className="block text-xs font-medium xl:hidden">Subject / client</span><p className="truncate text-sm" title={subjectLabel(item,subjects)}>{scopeLabel(item)} · {subjectLabel(item,subjects)}</p><p className={tiny}>{human(item.clientType)} · {item.permissions}</p></div><div><span className="block text-xs font-medium xl:hidden">Expires / last use</span><p className="text-sm">{dateLabel(item.expiresAtUnix||item.expires,"No expiration reported")}</p><p className={tiny}>{dateLabel(item.lastUsedAtUnix||item.lastUsed)}</p></div><div><span className="block text-xs font-medium xl:hidden">Monthly spend</span><p className="text-sm">{access?.canViewUsage?item.monthlySpend||"Unavailable":"Unavailable"}</p></div><div className="flex flex-wrap justify-end gap-1"><button className={secondary+" min-h-8 px-2 text-xs"} onClick={()=>setDetails(item)}>Inspect</button>{item.status==="active"&&access?.canRotate&&host.rotateCredential&&<button type="button" aria-label={"Issue replacement for "+item.name} title="Issue replacement" disabled={saving} className={secondary+" min-h-8 px-2"} onClick={()=>setConfirm({action:"rotate",item})}><RefreshCw className="size-3.5"/></button>}{item.status==="active"&&access?.canRevoke&&host.revokeCredential&&<button type="button" aria-label={"Revoke "+item.name} title="Revoke" disabled={saving} className={danger+" min-h-8 px-2"} onClick={()=>setConfirm({action:"revoke",item})}><Trash2 className="size-3.5"/></button>}</div></li>)}</ul></div><Pages total={filtered.length} page={page} onPage={setPage}/></>:<Empty title="No matching credentials" description="Change filters to see historical credentials, or issue a new credential if your account grants access."/>}
    {mint&&access&&<MintDialog host={host} access={access} permissions={permissions} subjects={subjects} onClose={()=>setMint(false)} onReceipt={result=>{setMint(false);setReceipt({result,rotation:false});void afterChange();}}/>}
    {receipt&&<OneTimeSecret receipt={receipt.result} rotation={receipt.rotation} onClose={()=>setReceipt(null)}/>}
    {details&&<CredentialDetails item={details} subjects={subjects} permissions={permissions} canViewUsage={access?.canViewUsage===true} onClose={()=>setDetails(null)}/>}
    {showAccess&&<AccessDetails access={access} onClose={()=>setShowAccess(false)}/>}
    {confirm&&<Dialog title={confirm.action==="rotate"?"Issue replacement?":"Revoke credential?"} description={confirm.item.name} busy={saving} onClose={()=>setConfirm(null)}><div className="space-y-4"><Notice tone={confirm.action==="revoke"?"error":"info"}>{confirm.action==="rotate"?"The current credential remains available until you explicitly revoke it. Verify the replacement in its intended client first.":"Clients using this credential will lose access."}</Notice><div className="flex justify-end gap-2"><button className={secondary} disabled={saving} onClick={()=>setConfirm(null)}>Cancel</button><button className={confirm.action==="revoke"?danger:primary} disabled={saving} onClick={()=>void confirmAction()}>{saving?"Confirming…":confirm.action==="rotate"?"Issue replacement":"Revoke credential"}</button></div></div></Dialog>}
  </div>;
}

function canonicalService(id:string) {return ({google_ai:"gemini",google:"gemini",grok:"xai",cf:"cloudflare",cloudflare_r2:"cloudflare"} as Record<string,string>)[id]||id;}
function eligibleService(service:SettingsService) {return service.isActive&&service.credentialEligible===true;}
function vaultStatus(item:SettingsSecret) {
  if(item.expiresAt&&item.expiresAt<Date.now()/1000)return {value:"Expired",tone:"neutral" as const};
  if(!item.isActive)return {value:"Inactive",tone:"neutral" as const};
  if(item.validationStatus==="connected")return {value:"Provider verified",tone:"good" as const};
  if(item.validationStatus==="auth_error")return {value:"Authentication failed",tone:"bad" as const};
  if(item.validationStatus==="degraded")return {value:"Check failed",tone:"warn" as const};
  return {value:"Stored · not verified",tone:"neutral" as const};
}
function custodyLabel(item:SettingsSecret) {return item.cryptoFormat==="asrust-v1"?"ASRust format":item.cryptoFormat?human(item.cryptoFormat):"Format unavailable";}
const secretKinds:Record<SettingsSecret["type"],string>={api_key:"Provider API key",token:"Access token",password:"Password",credential:"Credential bundle",certificate:"Certificate",custom:"Other protected value"};

function SecretEditor({host,items,services,initialService,onClose,onSaved}:{host:KeyManagerHost;items:SettingsSecret[];services:SettingsService[];initialService?:string;onClose:()=>void;onSaved:()=>void}) {
  const eligible=services.filter(eligibleService);
  const first=initialService?eligible.find(s=>canonicalService(s.serviceName)===canonicalService(initialService)):eligible[0];
  const [service,setService]=useState(first?.serviceName||""),[name,setName]=useState(""),[value,setValue]=useState(""),[type,setType]=useState<SettingsSecretInput["type"]>(first?.credentialType||"api_key"),[description,setDescription]=useState(""),[saving,setSaving]=useState(false),[error,setError]=useState("");
  const duplicate=items.some(s=>s.isActive&&canonicalService(s.service)===canonicalService(service)&&s.name===name.trim());
  async function save(event:FormEvent) {event.preventDefault();if(saving||duplicate||!host.createSecret||!service||!name.trim()||value.trim().length<8)return;setSaving(true);setError("");try{await host.createSecret({service,name:name.trim(),value,type,description:description.trim()});setValue("");onSaved();}catch(cause){setValue("");setError(safeError(cause,"Vault storage could not be confirmed. Refresh before retrying."));}finally{setSaving(false);}}
  return <Dialog title="Add Vault secret" description="Store a new protected value. Existing active records are never replaced by this form." onClose={()=>{setValue("");onClose();}} busy={saving}><form onSubmit={e=>void save(e)} className="space-y-4">
    {!eligible.length&&<Notice>No credential-eligible services were returned.</Notice>}{initialService&&!first&&<Notice tone="info">The requested service does not currently accept Vault credentials. Choose an explicitly supported service.</Notice>}
    <Field label="Service"><select className={inputClass} required value={service} onChange={e=>{setService(e.target.value);const next=eligible.find(s=>s.serviceName===e.target.value);setType(next?.credentialType||"api_key");}}><option value="">Choose a service</option>{eligible.map(s=><option key={s.serviceName} value={s.serviceName}>{s.label}</option>)}</select></Field>
    <div className="grid gap-3 sm:grid-cols-2"><Field label="Name"><input maxLength={100} required className={inputClass} value={name} onChange={e=>setName(e.target.value)} placeholder="e.g. Development OpenAI"/></Field><Field label="Protected value type"><select className={inputClass} value={type} onChange={e=>setType(e.target.value as typeof type)}>{Object.entries(secretKinds).map(([key,label])=><option key={key} value={key}>{label}</option>)}</select></Field></div>
    {duplicate&&<Notice>This name already belongs to an active secret for this service. Use a distinct replacement name so an existing value is not overwritten.</Notice>}
    <Field label="Secret value" hint="Masked input. It is sent only to the authenticated Vault mutation; never stored by this form."><input className={inputClass+" font-mono"} type="password" minLength={8} required autoComplete="off" autoCapitalize="off" spellCheck={false} value={value} onChange={e=>setValue(e.target.value)} placeholder={type==="credential"?"Paste a compact JSON bundle":"Paste protected value"}/></Field>
    <Field label="Description (optional)"><input className={inputClass} maxLength={500} value={description} onChange={e=>setDescription(e.target.value)} placeholder="Purpose of this secret"/></Field>
    <Notice tone="info">Storage confirmation is not provider verification. Environment grants, protected outbound network injection and managed runtime identities require separate authorization support and cannot be configured here.</Notice>
    {error&&<Notice>{error}</Notice>}<div className="flex justify-end gap-2 border-t border-border pt-4"><button type="button" className={secondary} disabled={saving} onClick={()=>{setValue("");onClose();}}>Cancel</button><button type="submit" className={primary} disabled={saving||duplicate||!host.createSecret||!name.trim()||!service||value.trim().length<8}>{saving?"Saving to Vault…":"Save secret"}</button></div>
  </form></Dialog>;
}
function SecretDetails({item,diagnostic,onClose}:{item:SettingsSecret;diagnostic?:SettingsVaultDiagnostic;onClose:()=>void}) {
  return <Dialog title={item.name} description="Vault record metadata; its protected value cannot be read here." onClose={onClose}><div className="space-y-4"><Status {...vaultStatus(item)}/><dl className="grid grid-cols-2 gap-4"><Detail label="Secret ID"><code>{item.id}</code></Detail><Detail label="Service">{item.service}</Detail><Detail label="Type">{secretKinds[item.type]||human(item.type)}</Detail><Detail label="Custody format">{custodyLabel(item)}</Detail><Detail label="Custody diagnostic">{diagnostic?human(diagnostic.status):"Not checked"}</Detail><Detail label="Provider check">{item.validationStatus?human(item.validationStatus):"Not checked"}</Detail><Detail label="Last provider check">{dateLabel(item.validatedAt)}</Detail><Detail label="Connection">{item.isDefaultConnection?"Selected connection":"Not confirmed as selected"}</Detail><Detail label="Created">{dateLabel(item.createdAt)}</Detail><Detail label="Updated">{dateLabel(item.updatedAt)}</Detail><Detail label="Last observed use">{dateLabel(item.lastUsedAt)}</Detail><Detail label="Reported use count">{item.usageCount??"Unavailable"}</Detail><Detail label="Expires">{dateLabel(item.expiresAt,"No expiration reported")}</Detail><Detail label="Safe hint">{item.last4?"•••• "+item.last4:"Unavailable"}</Detail></dl>{item.description&&<Detail label="Description">{item.description}</Detail>}<p className={tiny}>A format label alone does not verify cryptographic custody. Resource authorization and granted usage scopes are not returned by this host.</p></div></Dialog>;
}
function ResendConnection({host,item,onClose,onSaved}:{host:KeyManagerHost;item:SettingsSecret;onClose:()=>void;onSaved:()=>void}) {
  const [email,setEmail]=useState(""),[inbound,setInbound]=useState(""),[outbound,setOutbound]=useState(""),[busy,setBusy]=useState(false),[error,setError]=useState("");
  function clear(){setInbound("");setOutbound("");}
  async function connect(event:FormEvent){event.preventDefault();if(!host.selectProviderConnection||busy)return;setBusy(true);setError("");try{await host.selectProviderConnection("resend",item.id,{fromEmail:email.trim(),inboundWebhookSecret:inbound.trim()||undefined,outboundWebhookSecret:outbound.trim()||undefined});clear();onSaved();}catch(cause){clear();setError(safeError(cause,"Connection could not be confirmed."));}finally{setBusy(false);}}
  return <Dialog title="Connect Resend" description="Choose the verified sender for this saved credential." onClose={()=>{clear();onClose();}} busy={busy}><form className="space-y-4" onSubmit={e=>void connect(e)}><Field label="Verified sender"><input className={inputClass} type="email" autoComplete="email" required value={email} onChange={e=>setEmail(e.target.value)} placeholder="notifications@your-domain.com"/></Field><Field label="Inbound webhook signing secret (optional)"><input className={inputClass+" font-mono"} type="password" autoComplete="off" value={inbound} onChange={e=>setInbound(e.target.value)}/></Field><Field label="Outbound webhook signing secret (optional)"><input className={inputClass+" font-mono"} type="password" autoComplete="off" value={outbound} onChange={e=>setOutbound(e.target.value)}/></Field>{error&&<Notice>{error}</Notice>}<div className="flex justify-end gap-2"><button type="button" className={secondary} disabled={busy} onClick={()=>{clear();onClose();}}>Cancel</button><button type="submit" className={primary} disabled={busy||!email.trim()}>{busy?"Connecting…":"Select connection"}</button></div></form></Dialog>;
}
function canProbe(item:SettingsSecret) {
  const service=canonicalService(item.service);
  return item.isActive&&item.type!=="credential"&&(service==="completeful"||service==="cloudflare"||service==="resend"&&item.isDefaultConnection);
}
function canSelect(item:SettingsSecret) {
  return item.isActive&&item.type!=="credential"&&["completeful","cloudflare","resend"].includes(canonicalService(item.service))&&item.name!=="CLOUDFLARE_BASIN_SQL_TOKEN"&&!item.isDefaultConnection&&(canonicalService(item.service)==="resend"||item.validationStatus==="connected");
}

function SecretsView({host,onChanged,initialService,startAdd}:Props) {
  const [items,setItems]=useState<SettingsSecret[]>([]),[services,setServices]=useState<SettingsService[]>([]),[checked,setChecked]=useState<SettingsVaultDiagnostic[]>([]);
  const [loading,setLoading]=useState(true),[failed,setFailed]=useState(false),[error,setError]=useState(""),[notice,setNotice]=useState(""),[busy,setBusy]=useState(false);
  const [query,setQuery]=useState(""),[service,setService]=useState(initialService?canonicalService(initialService):"all"),[state,setState]=useState("all"),[type,setType]=useState("all"),[page,setPage]=useState(0);
  const [add,setAdd]=useState(!!startAdd),[inspectId,setInspectId]=useState<string|null>(null),[confirm,setConfirm]=useState<{item:SettingsSecret;action:"revoke"|"select"|"verify"}|null>(null),[resend,setResend]=useState<SettingsSecret|null>(null);
  const generation=useRef(0);
  const refresh=useCallback(async()=>{
    const seq=++generation.current;setLoading(true);setFailed(false);setError("");
    const [secretList,registry]=await Promise.allSettled([host.listSecrets?host.listSecrets():Promise.reject(new Error("vault_inventory_unavailable")),host.listServices?host.listServices():Promise.reject(new Error("service_registry_unavailable"))]);
    if(generation.current!==seq)return;
    if(secretList.status==="fulfilled")setItems(secretList.value);else{setItems([]);setFailed(true);setError(safeError(secretList.reason,"Vault inventory could not be loaded."));}
    if(registry.status==="fulfilled")setServices(registry.value.services);else{setServices([]);if(secretList.status==="fulfilled")setError("Service registry unavailable. Existing metadata is visible; adding credentials is disabled.");}
    setChecked([]);setLoading(false);
  },[host]);
  useEffect(()=>{void refresh();return()=>{generation.current++;};},[refresh]);
  const afterChange=async()=>{await refresh();try{await onChanged?.();}catch{setError("Change confirmed. Related settings could not refresh.");}};
  async function diagnose(){if(!host.listVaultDiagnostics||busy)return;setBusy(true);setError("");setNotice("");try{setChecked(await host.listVaultDiagnostics());setNotice("Custody classifications received. Provider validity is separate.");}catch(cause){setChecked([]);setError(safeError(cause,"Custody diagnostic could not be completed."));}finally{setBusy(false);}}
  async function perform(){if(!confirm||busy)return;const {item,action}=confirm;setBusy(true);setError("");setNotice("");try{if(action==="revoke"&&host.revokeSecret){await host.revokeSecret(item.id);setNotice("Secret deactivated.");}else if(action==="verify"&&host.verifySecret){await host.verifySecret(item.id);setNotice("Provider check returned successfully.");}else if(action==="select"&&host.selectProviderConnection){await host.selectProviderConnection(canonicalService(item.service),item.id);setNotice("Connection selection accepted. Provider verification is separate.");}else throw new Error("action_unavailable");await afterChange();}catch(cause){if(action==="verify")await refresh();setError(safeError(cause,"Vault operation could not be confirmed."));}finally{setConfirm(null);setBusy(false);}}
  const filters=Array.from(new Set([...items.map(s=>canonicalService(s.service)),...services.map(s=>canonicalService(s.serviceName))])).sort();
  const filtered=items.filter(item=>(service==="all"||canonicalService(item.service)===service)&&(type==="all"||item.type===type)&&(state==="all"||state==="verified"&&vaultStatus(item).tone==="good"||state==="unverified"&&vaultStatus(item).tone==="neutral"||state==="attention"&&["bad","warn"].includes(vaultStatus(item).tone))&&[item.name,item.service,item.description].join(" ").toLowerCase().includes(query.trim().toLowerCase()));
  const selected=items.find(item=>item.id===inspectId);
  return <div className="space-y-4">
    <Header title="Vault" description="Account-owned protected values and custody evidence. Saved values, selected connections, and verified provider access are separate states." action={<><button className={secondary} disabled={busy||loading||!host.listVaultDiagnostics} onClick={()=>void diagnose()}><ShieldCheck className="size-4"/>Check custody</button><button className={secondary+" px-2"} aria-label="Refresh Vault" disabled={busy||loading} onClick={()=>void refresh()}><RefreshCw className={"size-4 "+(loading?"animate-spin":"")}/></button><button className={primary} disabled={loading||busy||failed||!host.createSecret||!services.some(eligibleService)} onClick={()=>setAdd(true)}><Plus className="size-4"/>Add secret</button></>}/>
    {error&&<Notice>{error}</Notice>}{notice&&<Notice tone="success">{notice}</Notice>}
    <div className="flex flex-wrap gap-2"><SearchBox label="Search Vault" value={query} onChange={value=>{setQuery(value);setPage(0);}}/><select aria-label="Filter services" className={inputClass+" w-auto grow sm:grow-0"} value={service} onChange={e=>{setService(e.target.value);setPage(0);}}><option value="all">All services</option>{filters.map(id=><option key={id} value={id}>{services.find(s=>s.serviceName===id)?.label||human(id)}</option>)}</select><select aria-label="Filter secret type" className={inputClass+" w-auto grow sm:grow-0"} value={type} onChange={e=>{setType(e.target.value);setPage(0);}}><option value="all">All types</option>{Object.entries(secretKinds).map(([id,label])=><option key={id} value={id}>{label}</option>)}</select><select aria-label="Filter verification status" className={inputClass+" w-auto grow sm:grow-0"} value={state} onChange={e=>{setState(e.target.value);setPage(0);}}><option value="all">Any verification</option><option value="verified">Verified</option><option value="unverified">Unverified</option><option value="attention">Needs attention</option></select></div>
    {loading?<Loading label="Loading Vault…"/>:failed?<Empty title="Vault unavailable" description="Refresh to load the current account's inventory."/>:filtered.length?<><div className="overflow-hidden rounded-xl border border-border"><div className="hidden grid-cols-[minmax(0,1.4fr)_minmax(0,1fr)_minmax(0,1fr)_minmax(0,0.8fr)_6rem] gap-3 border-b border-border bg-muted/30 px-4 py-2.5 text-xs font-medium text-muted-foreground xl:grid"><span>Secret</span><span>Custody</span><span>Provider</span><span>Updated</span><span>Actions</span></div><ul className="divide-y divide-border">{getPage(filtered,page).map(item=>{const diagnostic=checked.find(s=>s.id===item.id);return <li key={item.id} className="grid grid-cols-2 items-start gap-3 p-3 sm:p-4 xl:grid-cols-[minmax(0,1.4fr)_minmax(0,1fr)_minmax(0,1fr)_minmax(0,0.8fr)_6rem]"><div className="col-span-2 flex min-w-0 gap-3 xl:col-span-1"><div className="flex size-9 shrink-0 items-center justify-center rounded-lg border border-border bg-muted"><LockKeyhole className="size-4"/></div><div className="min-w-0"><button className="break-words text-left text-sm font-semibold hover:underline" onClick={()=>setInspectId(item.id)}>{item.name}</button><p className={tiny}>{services.find(s=>s.serviceName===item.service)?.label||item.service} · {secretKinds[item.type]||human(item.type)}</p>{item.last4&&<code className={tiny}>•••• {item.last4}</code>}</div></div><div><span className="block text-xs font-medium xl:hidden">Custody</span><p className="text-sm">{custodyLabel(item)}</p><p className={tiny}>{diagnostic?human(diagnostic.status):"Not checked"}</p></div><div><span className="block text-xs font-medium xl:hidden">Provider</span><Status {...vaultStatus(item)}/>{item.isDefaultConnection&&<p className={"mt-1 "+tiny}>Selected connection</p>}</div><div><span className="block text-xs font-medium xl:hidden">Updated</span><p className="text-sm">{dateLabel(item.updatedAt)}</p><p className={tiny}>Used {dateLabel(item.lastUsedAt)}</p></div><div className="flex flex-wrap justify-end gap-1"><button className={secondary+" min-h-8 px-2 text-xs"} onClick={()=>setInspectId(item.id)}>Inspect</button>{canProbe(item)&&host.verifySecret&&<button className={secondary+" min-h-8 px-2 text-xs"} disabled={busy} onClick={()=>setConfirm({item,action:"verify"})}>Verify</button>}{canSelect(item)&&host.selectProviderConnection&&<button className={secondary+" min-h-8 px-2 text-xs"} disabled={busy} onClick={()=>canonicalService(item.service)==="resend"?setResend(item):setConfirm({item,action:"select"})}>Use</button>}{item.isActive&&host.revokeSecret&&<button className={danger+" min-h-8 px-2"} aria-label={"Deactivate "+item.name} title="Deactivate" disabled={busy} onClick={()=>setConfirm({item,action:"revoke"})}><Trash2 className="size-3.5"/></button>}</div></li>;})}</ul></div><Pages total={filtered.length} page={page} onPage={setPage}/></>:<Empty title="No matching secrets" description="Add a secret from an eligible service or change these filters."/>}
    {add&&!loading&&!failed&&<SecretEditor host={host} items={items} services={services} initialService={service!=="all"?service:initialService} onClose={()=>setAdd(false)} onSaved={()=>{setAdd(false);setNotice("Vault accepted a new protected value. Provider verification is not yet confirmed.");void afterChange();}}/>}
    {selected&&<SecretDetails item={selected} diagnostic={checked.find(s=>s.id===selected.id)} onClose={()=>setInspectId(null)}/>}
    {resend&&<ResendConnection host={host} item={resend} onClose={()=>setResend(null)} onSaved={()=>{setResend(null);setNotice("Connection selection accepted.");void afterChange();}}/>}
    {confirm&&<Dialog title={confirm.action==="revoke"?"Deactivate secret?":confirm.action==="verify"?"Verify provider credential?":"Select connection?"} description={confirm.item.name} busy={busy} onClose={()=>setConfirm(null)}><div className="space-y-4"><Notice tone={confirm.action==="revoke"?"error":"info"}>{confirm.action==="revoke"?"This credential will not be available from the account Vault. Dependent services may stop working.":confirm.action==="verify"?"The host will use this credential in its provider-specific verification path. Cryptographic custody is checked independently.":"This changes the selected account connection for this service. Verify its permissions before relying on it."}</Notice><div className="flex justify-end gap-2"><button className={secondary} disabled={busy} onClick={()=>setConfirm(null)}>Cancel</button><button className={confirm.action==="revoke"?danger:primary} disabled={busy} onClick={()=>void perform()}>{busy?"Working…":confirm.action==="revoke"?"Deactivate":confirm.action==="verify"?"Verify":"Select connection"}</button></div></div></Dialog>}
  </div>;
}

function ServicesView({host,onChanged}:Props) {
  const [services,setServices]=useState<SettingsService[]>([]),[items,setItems]=useState<SettingsSecret[]|null>(null),[loading,setLoading]=useState(true),[failed,setFailed]=useState(false),[error,setError]=useState(""),[query,setQuery]=useState(""),[category,setCategory]=useState("all"),[filter,setFilter]=useState("all"),[page,setPage]=useState(0),[details,setDetails]=useState<SettingsService|null>(null),[vaultService,setVaultService]=useState<string|null>(null),[startAdd,setStartAdd]=useState(false);
  const generation=useRef(0);
  const refresh=useCallback(async()=>{const seq=++generation.current;setLoading(true);setError("");setFailed(false);const [registry,secrets]=await Promise.allSettled([host.listServices?host.listServices():Promise.reject(new Error("service_registry_unavailable")),host.listSecrets?host.listSecrets():Promise.reject(new Error("vault_inventory_unavailable"))]);if(generation.current!==seq)return;if(registry.status==="fulfilled")setServices(registry.value.services);else{setServices([]);setFailed(true);setError("Service registry could not be loaded.");}setItems(secrets.status==="fulfilled"?secrets.value:null);setLoading(false);},[host]);
  useEffect(()=>{void refresh();return()=>{generation.current++;};},[refresh]);
  const linked=(s:SettingsService)=>items?.filter(secret=>canonicalService(secret.service)===canonicalService(s.serviceName)&&secret.isActive)??null;
  const serviceState=(s:SettingsService)=>!s.isActive?{value:"Inactive",tone:"neutral" as const}:!items?{value:"Connection unknown",tone:"neutral" as const}:linked(s)?.length?linked(s)?.some(row=>vaultStatus(row).tone==="good")?{value:"Provider verified",tone:"good" as const}:{value:"Configured · unverified",tone:"warn" as const}:{value:eligibleService(s)?"No Vault credential":"Registered",tone:"neutral" as const};
  const categories=Array.from(new Set(services.map(s=>s.kind))).sort();
  // Aliases refer to the same vault service; select the canonical registry entry when it exists.
  const canonicalRows=services.filter(s=>canonicalService(s.serviceName)===s.serviceName||!services.some(other=>other.serviceName===canonicalService(s.serviceName)));
  const filtered=canonicalRows.filter(s=>(category==="all"||s.kind===category)&&(filter==="all"||filter==="configured"&&!!linked(s)?.length||filter==="verified"&&serviceState(s).tone==="good"||filter==="unconfigured"&&items!==null&&eligibleService(s)&&!linked(s)?.length)&&[s.label,s.serviceName,s.kind,s.description,...s.capabilities].join(" ").toLowerCase().includes(query.trim().toLowerCase()));
  function openVault(s:SettingsService,add:boolean){setDetails(null);setVaultService(canonicalService(s.serviceName));setStartAdd(add);}
  if(vaultService)return <div className="space-y-3"><button type="button" className={secondary} onClick={()=>{setVaultService(null);void refresh();}}><ChevronLeft className="size-4"/>Services</button><SecretsView key={vaultService} view="secrets" host={host} onChanged={onChanged} initialService={vaultService} startAdd={startAdd}/></div>;
  return <div className="space-y-4">
    <Header title="Services" description="Inspect the canonical service catalog and account Vault connections. Registration does not imply permission or runtime availability." action={<button className={secondary} disabled={loading} onClick={()=>void refresh()}><RefreshCw className={"size-4 "+(loading?"animate-spin":"")}/>Refresh</button>}/>
    {error&&<Notice>{error}</Notice>}{!loading&&!failed&&items===null&&<Notice tone="info">Account Vault connections could not be read. Connectivity is unknown.</Notice>}
    <div className="flex flex-wrap gap-2"><SearchBox label="Search service names and capabilities" value={query} onChange={value=>{setQuery(value);setPage(0);}}/><select className={inputClass+" w-auto grow sm:grow-0"} aria-label="Filter service category" value={category} onChange={e=>{setCategory(e.target.value);setPage(0);}}><option value="all">All categories</option>{categories.map(name=><option key={name} value={name}>{human(name)}</option>)}</select><select className={inputClass+" w-auto grow sm:grow-0"} aria-label="Filter connection status" value={filter} onChange={e=>{setFilter(e.target.value);setPage(0);}}><option value="all">All states</option><option value="configured">Configured</option><option value="verified">Provider verified</option><option value="unconfigured">No Vault credential</option></select></div>
    {loading?<Loading label="Loading service registry…"/>:failed?<Empty title="Registry unavailable" description="Refresh to request the canonical catalog."/>:filtered.length?<><div className="overflow-hidden rounded-xl border border-border"><div className="hidden grid-cols-[minmax(0,1.4fr)_minmax(0,1fr)_minmax(0,1fr)_7rem] gap-3 border-b border-border bg-muted/30 px-4 py-2.5 text-xs text-muted-foreground md:grid"><span>Service</span><span>Category / method</span><span>Account state</span><span>Action</span></div><ul className="divide-y divide-border">{getPage(filtered,page).map(s=><li key={s.serviceName} className="grid grid-cols-2 items-center gap-3 p-3 sm:p-4 md:grid-cols-[minmax(0,1.4fr)_minmax(0,1fr)_minmax(0,1fr)_7rem]"><div className="col-span-2 flex min-w-0 gap-3 md:col-span-1"><div className="flex size-9 shrink-0 items-center justify-center rounded-lg border border-border bg-muted"><Server className="size-4"/></div><div className="min-w-0"><button className="break-words text-left text-sm font-semibold hover:underline" onClick={()=>setDetails(s)}>{s.label}</button><p className={tiny}>{s.serviceName}</p></div></div><div><p className="text-sm">{human(s.kind)}</p><p className={tiny}>{eligibleService(s)?secretKinds[s.credentialType]||"Vault credential":"No Vault credential form"}</p></div><div><Status {...serviceState(s)}/>{!!linked(s)?.length&&<p className={"mt-1 "+tiny}>{linked(s)?.length} stored · {linked(s)?.filter(row=>row.isDefaultConnection).length||0} selected</p>}</div><div className="col-span-2 flex flex-wrap justify-end gap-2 md:col-span-1"><button className={secondary+" min-h-8 px-2 text-xs"} onClick={()=>setDetails(s)}>Inspect</button>{eligibleService(s)&&items!==null&&host.createSecret&&<button className={primary+" min-h-8 px-2 text-xs"} onClick={()=>openVault(s,!linked(s)?.length)}>{linked(s)?.length?"Manage":"Connect"}</button>}</div></li>)}</ul></div><Pages total={filtered.length} page={page} onPage={setPage}/></>:<Empty title="No matching services" description="Change search or connection filters to find a registered service."/>}
    {details&&<Dialog title={details.label} description={details.description||details.serviceName} onClose={()=>setDetails(null)}><div className="space-y-4"><Status {...serviceState(details)}/><dl className="grid grid-cols-2 gap-4"><Detail label="Registry ID">{details.serviceName}</Detail><Detail label="Category">{human(details.kind)}</Detail><Detail label="Authentication">{eligibleService(details)?secretKinds[details.credentialType]:"No Vault credential form"}</Detail><Detail label="Registry status">{details.isActive?"Registered":"Inactive"}</Detail></dl><section className="space-y-2 border-t border-border pt-4"><h4 className="text-sm font-semibold">Account Vault references</h4>{linked(details)===null?<p className={tiny}>Unavailable</p>:linked(details)?.length?linked(details)?.map(row=><div key={row.id} className="rounded-lg border border-border p-3"><p className="text-sm font-medium">{row.name}</p><div className="mt-1 flex flex-wrap items-center gap-2"><Status {...vaultStatus(row)}/><p className={tiny}>Checked {dateLabel(row.validatedAt)}</p></div></div>):<p className={tiny}>No saved Vault credentials found for this service.</p>}</section><section className="space-y-2 border-t border-border pt-4"><h4 className="text-sm font-semibold">Registered capabilities</h4>{details.capabilities.length?<div className="flex flex-wrap gap-1.5">{details.capabilities.map(cap=><code key={cap} className="break-all rounded-md border border-border px-2 py-1 text-xs">{cap}</code>)}</div>:<p className={tiny}>The registry did not return a capability inventory.</p>}<p className={tiny}>Effective grants, runtime readiness and account identities are verified by their respective connection and runtime systems.</p></section>{eligibleService(details)&&items!==null&&host.createSecret&&<div className="flex justify-end"><button className={primary} onClick={()=>openVault(details,!linked(details)?.length)}>{linked(details)?.length?"Manage in Vault":"Add Vault credential"}</button></div>}</div></Dialog>}
  </div>;
}
export function SettingsKeysPage(props:Props) {
  if(props.view==="secrets")return <SecretsView {...props}/>;
  if(props.view==="services")return <ServicesView {...props}/>;
  return <CredentialsView {...props}/>;
}
