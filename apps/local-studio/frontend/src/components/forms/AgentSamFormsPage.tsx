import { useCallback, useEffect, useState, type CSSProperties } from "react";
import { IconAction } from "@/components/ui/icon-action";
import { ArrowLeft, Check, ClipboardCopy, Code2, Eye, FileText, Loader2, Mail, MessageCircle, Plus, RotateCcw, Save, Send, ShieldCheck, Trash2, X } from "lucide-react";
import "./AgentSamFormsPage.css";

type FormField = { key:string; label:string; type:"text"|"email"|"tel"|"textarea"|"select"|"checkbox"; required:boolean; placeholder:string; options:string[] };
type FormChat = { enabled:boolean; title:string; greeting:string; questions:{question:string;answer:string}[] };
type FormDocument = {
  version:number; title:string; description:string; mode:"inline"|"popup"; fields:FormField[];
  appearance:{ background:string; text:string; accent:string; button:string; radius:number; font:string };
  behavior:{ trigger:string; device:string; pages:string };
  success:{ title:string; message:string };
  chat?:FormChat;
};
type FormSummary = { id:string;site_id:string;key:string;title:string;description:string;status:"draft"|"published";version:number;updated_at:number;submission_count:number };
type FormDetail = FormSummary & { document:FormDocument };
type Submission = { id:string;values:Record<string,string|boolean>;is_test:boolean;created_at:number };
type Storefront = { id:string;name:string;status:string;primary_domain?:string|null };
type ApiResult = {ok:boolean;error?:string;installed?:boolean;enabled?:boolean;site_id?:string|null;sites?:Storefront[];forms?:FormSummary[];form?:FormDetail;submissions?:Submission[]};

const API = "/api/forms";
const INSTALL_KEY = "agentsamforms";
const defaultChat = {enabled:false,title:"Help center",greeting:"Hi! Choose a common question below or type your own.",questions:[]} satisfies FormChat;
const chatErrors:Record<string,string> = {
  chat_invalid: "Check the help chat text lengths and question count.",
  chat_question_required: "Add at least one question and answer to enable the help chat.",
  chat_question_invalid: "Give each help chat question a unique title and an answer.",
};
const escapeAttribute = (value:string) => value.replace(/[&<>"']/g, c => ({
  "&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;",
}[c] || c));
const inputs:Record<FormField["type"],string> = {
  text:"Short text",email:"Email",tel:"Phone",textarea:"Long answer",select:"Dropdown",checkbox:"Consent checkbox",
};
const colors = ["#238552","#3f6fd1","#7144ce","#e05b83","#262626"];
const formatTime = (value:number) => new Date(value * 1000).toLocaleString();
async function request(path:string,method="GET",body?:unknown):Promise<ApiResult> {
  const response = await fetch(path,{method,credentials:"same-origin",headers:body!==undefined?{"content-type":"application/json"}:{},
    body:body!==undefined?JSON.stringify(body):undefined,cache:"no-store"});
  const data:ApiResult = await response.json().catch(() => ({ok:false,error:"Invalid server response"}));
  if (!response.ok || !data.ok) throw Error(chatErrors[data.error || ""] || data.error || "Request failed");
  return data;
}
function FieldPreview({field,value,setValue}:{field:FormField;value:string|boolean|undefined;setValue:(value:string|boolean)=>void}) {
  const common = {id:"preview-"+field.key,required:field.required,name:field.key};
  if(field.type==="checkbox") return <label className="as-forms-check"><input type="checkbox" {...common} checked={value===true} onChange={e=>setValue(e.target.checked)}/><span>{field.label}</span></label>;
  return <label className="as-forms-field"><span>{field.label}{field.required&&" *"}</span>
    {field.type==="textarea" ? <textarea {...common} value={String(value||"")} placeholder={field.placeholder} onChange={e=>setValue(e.target.value)}/> :
     field.type==="select" ? <select {...common} value={String(value||"")} onChange={e=>setValue(e.target.value)}>
      <option value="">Choose an option</option>{field.options.map(o=><option key={o} value={o}>{o}</option>)}</select> :
     <input {...common} type={field.type} placeholder={field.placeholder} value={String(value||"")} onChange={e=>setValue(e.target.value)}/>}
  </label>;
}
function PanelHeader({title,sub}:{title:string;sub:string}){return <div className="as-forms-panel-header"><strong>{title}</strong><span>{sub}</span></div>;}
function EmptyState({title,detail}:{title:string;detail:string}){return <div className="as-forms-empty"><FileText size={30}/><strong>{title}</strong><span>{detail}</span></div>;}

export function AgentSamFormsPage(){
  const [loading,setLoading]=useState(true);
  const [busy,setBusy]=useState(false);
  const [installed,setInstalled]=useState(false);
  const [sites,setSites]=useState<Storefront[]>([]);
  const [siteId,setSiteId]=useState<string|null>(null);
  const [forms,setForms]=useState<FormSummary[]>([]);
  const [active,setActive]=useState<FormDetail|null>(null);
  const [doc,setDoc]=useState<FormDocument|null>(null);
  const [selected,setSelected]=useState(0);
  const [answers,setAnswers]=useState<Record<string,string|boolean>>({});
  const [submissions,setSubmissions]=useState<Submission[]|null>(null);
  const [dirty,setDirty]=useState(false);
  const [error,setError]=useState("");
  const [notice,setNotice]=useState("");
  const load = useCallback(async()=>{
    const r=await request(API+(siteId?"?site="+encodeURIComponent(siteId):""));
    setInstalled(Boolean(r.installed));setSites(r.sites||[]);setForms(r.forms||[]);
    if (r.site_id) setSiteId(r.site_id);
  },[siteId]);
  useEffect(()=>{let active=true;request(API).then(r=>{if(active){
      setInstalled(Boolean(r.installed));setSites(r.sites||[]);
      setSiteId(r.site_id||null);setForms(r.forms||[]);
    }}).catch(e=>{if(active)setError(String(e.message));})
    .finally(()=>{if(active)setLoading(false);});
    return ()=>{active=false};},[]);
  const changeSite=async(next:string)=>{
    if (busy || dirty) {setError("Save the draft before switching storefronts.");return;}
    setBusy(true);setError("");setNotice("");
    try{
      const r=await request(API+"?site="+encodeURIComponent(next));
      setSiteId(r.site_id||null);setForms(r.forms||[]);
      setActive(null);setDoc(null);setAnswers({});setSubmissions(null);
    }catch(e){setError(e instanceof Error?e.message:"Unable to load storefront forms");}
    finally{setBusy(false);}
  };
  const run=async(operation:()=>Promise<void>)=>{
    setBusy(true);setError("");setNotice("");
    try{await operation();}catch(e){setError(e instanceof Error?e.message:"Operation failed");}
    finally{setBusy(false);}
  };
  const selectForm=async(id:string)=>{
    await run(async()=>{
      const r=await request(API+"/"+encodeURIComponent(id));
      setActive(r.form!);setDoc(structuredClone(r.form!.document));setDirty(false);setAnswers({});setSubmissions(null);setSelected(0);
    });
  };
  const install=()=>run(async()=>{
    if(!siteId) throw Error("Choose a storefront before installing AgentSamForms.");
    const response=await request("/api/apps/install","POST",{key:INSTALL_KEY});
    if(response.enabled===false) throw Error("This app is disabled. Re-enable AgentSamForms in Apps first.");
    const seeded=await request(API+"/bootstrap?site="+encodeURIComponent(siteId),"POST");
    setInstalled(true);setForms(seeded.forms||[]);
    setNotice("Five editable draft forms are ready for this storefront.");
  });
  const changeDoc=(update:(current:FormDocument)=>FormDocument)=>{
    setDoc(current=>current?update(current):null);setDirty(true);
  };
  const updateChat=(update:(chat:FormChat)=>FormChat)=>changeDoc(current=>({
    ...current,chat:update(current.chat || defaultChat),
  }));
  const changeField=(index:number,patch:Partial<FormField>)=>changeDoc(current=>({
    ...current,fields:current.fields.map((field,i)=>i===index?{...field,...patch}:field),
  }));
  const addField=(type:FormField["type"])=>{
    if(!doc || doc.fields.length>=20)return;
    const ids=new Set(doc.fields.map(f=>f.key));let key="field_"+(doc.fields.length+1);
    while(ids.has(key))key+="_new";
    const next:FormField={key,label:inputs[type],type,required:false,placeholder:"",options:type==="select"?["Option 1","Option 2"]:[]};
    changeDoc(current=>({...current,fields:[...current.fields,next]}));
    setSelected(doc.fields.length);
  };
  const save=()=>run(async()=>{
    if(!active||!doc)return;
    const r=await request(API+"/"+active.id,"PUT",{version:active.version,document:doc});
    setActive(r.form!);setDoc(structuredClone(r.form!.document));setDirty(false);await load();setNotice("Draft saved.");
  });
  const togglePublish=()=>run(async()=>{
    if(!active||!doc)return;
    if(dirty)throw Error("Save your changes before changing publication status.");
    const operation=active.status==="published"?"unpublish":"publish";
    const r=await request(API+"/"+active.id+"/"+operation,"POST");
    setActive(r.form!);await load();
    setNotice(operation==="publish"?"Form published. Public embed is ready.":"Form returned to draft.");
  });
  const testSubmission=()=>run(async()=>{
    if(!active || dirty)throw Error("Save the draft before testing.");
    await request(API+"/"+active.id+"/test","POST",answers);
    setNotice("Test submission saved to this account.");setAnswers({});await load();
    if(submissions){const r=await request(API+"/"+active.id+"/submissions");setSubmissions(r.submissions||[]);}
  });
  const openSubmissions=()=>run(async()=>{
    if(!active)return;
    if(submissions){setSubmissions(null);return;}
    const r=await request(API+"/"+active.id+"/submissions");setSubmissions(r.submissions||[]);
  });
  const copyEmbed=async(view:"form"|"chat")=>{
    if(!active || active.status!=="published" || (view==="chat" && !active.document.chat?.enabled))return;
    const url=new URL("/forms/embed/"+active.id,window.location.origin);
    if(view==="chat")url.searchParams.set("view","chat");
    const title=view==="chat"?active.document.chat!.title:active.title;
    const size=view==="chat"?"480px":"650px";
    const sandbox=view==="chat"?"allow-scripts allow-forms allow-same-origin":"allow-forms allow-same-origin";
    const code='<iframe src="'+escapeAttribute(url.toString())+'" title="'+escapeAttribute(title)+'" style="width:100%;min-height:'+size+';border:0" loading="lazy" referrerpolicy="no-referrer" sandbox="'+sandbox+'"></iframe>';
    try { await navigator.clipboard.writeText(code);setNotice(view==="chat"?"Help chat embed copied.":"Form embed copied."); }
    catch {setError("Clipboard access unavailable. Open the public page to copy its URL.");}
  };
   return <main className="as-forms-root">
    <header className="as-forms-header">
      <div className="as-forms-heading"><div className="as-forms-icon"><FileText size={19}/></div><div>
        <h1>AgentSamForms</h1><p>Forms, inquiries and signups owned by your account</p>
      </div></div>
      {sites.length>0&&<label className="as-forms-storefront">Storefront
        <select aria-label="Storefront for these forms" value={siteId||""} disabled={busy||dirty} onChange={e=>void changeSite(e.target.value)}>
          {sites.map(site=><option key={site.id} value={site.id}>{site.name}{site.status!=="active"?" (draft)":""}</option>)}
        </select>
      </label>}
      {active&&<div className="as-forms-toolbar">
        <button onClick={()=>{setActive(null);setDoc(null);setSubmissions(null);}}><ArrowLeft size={15}/> All forms</button>
        <span className={"as-forms-status "+active.status}>{active.status==="published"?"Published":"Draft"}</span>
        {active.status==="published"&&<>
          <a href={"/forms/embed/"+active.id} target="_blank" rel="noopener noreferrer"><Eye size={15}/> Open</a>
          <button onClick={()=>void copyEmbed("form")}><Code2 size={15}/> Copy form embed</button>
          {active.document.chat?.enabled&&<>
            <a href={"/forms/embed/"+active.id+"?view=chat"} target="_blank" rel="noopener noreferrer"><MessageCircle size={15}/> Preview assistant</a>
            <button onClick={()=>void copyEmbed("chat")}><Code2 size={15}/> Copy assistant embed</button>
          </>}
        </>}
        <button disabled={busy||dirty} onClick={togglePublish}>{active.status==="published"?"Unpublish":"Publish"}</button>
        {active.status==="draft"&&<button className="as-forms-primary" disabled={!dirty||busy} onClick={save}><Save size={15}/> Save</button>}
      </div>}
    </header>
    {error&&<div className="as-forms-alert error" role="alert"><span>{error}</span><IconAction label="Dismiss error" hint="Close error message" onClick={()=>setError("")}><X size={16}/></IconAction></div>}
    {notice&&<div className="as-forms-alert success" role="status"><Check size={15}/><span>{notice}</span><IconAction label="Dismiss message" hint="Close confirmation" onClick={()=>setNotice("")}><X size={16}/></IconAction></div>}
    {loading ? <div className="as-forms-loading"><Loader2 className="animate-spin"/> Loading forms…</div> :
    !installed ? <section className="as-forms-install">
      <div className="as-forms-icon"><ShieldCheck size={28}/></div><h2>Install AgentSamForms</h2>
      <p>Install Forms for your account, then configure five ready-to-edit drafts on the selected storefront. No form publishes automatically.</p>
      {sites.length===0&&<p>No storefront found. <a href="/admin/store">Create a storefront</a> before installing Forms.</p>}
      <button className="as-forms-primary" disabled={busy||!siteId} onClick={install}>{busy?<Loader2 className="animate-spin" size={16}/>:<Plus size={16}/>} Install and create five forms</button>
      <span>Published forms can be embedded on your active storefront using Copy embed.</span>
    </section> :
    !active ? <section className="as-forms-library">
      <div className="as-forms-library-header"><div><h2>Storefront forms</h2><p>Five ready-to-edit starters for the selected site, stored as drafts until published.</p></div>
        <button disabled={busy||!siteId} onClick={()=>run(async()=>{if(!siteId)return;const r=await request(API+"/bootstrap?site="+encodeURIComponent(siteId),"POST");setForms(r.forms||[]);setNotice("Starter forms verified.");})}><RotateCcw size={15}/> Restore missing starters</button></div>
      <div className="as-forms-grid">
        {forms.map((f,i)=><button key={f.id} className="as-forms-card" onClick={()=>selectForm(f.id)} disabled={busy}>
          <div className="as-forms-card-top"><span className="as-forms-card-number">{String(i+1).padStart(2,"0")}</span><span className={"as-forms-status "+f.status}>{f.status}</span></div>
          <div className="as-forms-card-symbol">{i===2?<Mail size={24}/>:<FileText size={24}/>}</div>
          <h3>{f.title}</h3><p>{f.description}</p>
          <div className="as-forms-card-foot"><span>{f.submission_count} submissions</span><span>Edit form →</span></div>
        </button>)}
      </div>
      {forms.length===0&&<EmptyState title="No forms yet" detail="Use Restore missing starters to create your five forms."/>}
    </section> :
    doc&&<div className="as-forms-workspace">
      <aside className="as-forms-sidebar">
        <PanelHeader title="Form fields" sub={String(doc.fields.length)+" fields · click to edit"}/>
        <div className="as-forms-fieldlist">{doc.fields.map((field,i)=><button key={field.key} onClick={()=>setSelected(i)} className={selected===i?"selected":""}>
          <span className="as-forms-fieldindex">{i+1}</span><span>{field.label}</span>{field.required&&<span className="as-forms-req">Required</span>}
        </button>)}</div>
        <div className="as-forms-addfield"><strong>Add field</strong><div>
          {(Object.keys(inputs) as FormField["type"][]).map(type=><button disabled={doc.fields.length>=20||active.status==="published"} key={type} onClick={()=>addField(type)}><Plus size={13}/>{inputs[type]}</button>)}
        </div></div>
      </aside>
      <section className="as-forms-preview-column">
        <div className="as-forms-previewbar"><div><strong>Live preview</strong><span>Test submissions are saved; visitors cannot see drafts.</span></div><span>{doc.mode==="popup"?"Popup-style":"Inline form"}</span></div>
        <form className="as-forms-preview" style={{
          "--form-bg":doc.appearance.background,"--form-fg":doc.appearance.text,
          "--form-accent":doc.appearance.accent,"--form-button":doc.appearance.button,
          "--form-radius":doc.appearance.radius+"px",
        } as CSSProperties} onSubmit={e=>{e.preventDefault();void testSubmission();}}>
          <div className="as-forms-preview-inner">
            <h2>{doc.title}</h2><p>{doc.description}</p>
            {doc.fields.map((field,i)=><div key={field.key} className={"as-forms-preview-selectable "+(i===selected?"is-selected":"")}>
              <FieldPreview field={field} value={answers[field.key]} setValue={value=>setAnswers(a=>({...a,[field.key]:value}))}/>
            </div>)}
            <button type="submit" className="as-forms-preview-submit" disabled={busy||dirty}><Send size={15}/> Submit test response</button>
            {dirty&&<small>Save your draft before sending a test submission.</small>}
          </div>
        </form>
        <div className="as-forms-preview-footer">
          <button onClick={openSubmissions} disabled={busy}><Eye size={15}/>{submissions?"Hide submissions":"View submissions"}</button>
          <span>{active.status==="published"?"Public form enabled":"Draft — not publicly accessible"}</span>
        </div>
        {submissions&&<section className="as-forms-submissions">
          <PanelHeader title="Stored responses" sub={submissions.length+" most recent submissions"}/>
          {submissions.length===0&&<EmptyState title="No responses yet" detail="Complete the preview form to save a test submission."/>}
          {submissions.map(row=><details key={row.id}><summary>{row.is_test?"Test submission":"Visitor submission"} · {formatTime(row.created_at)}</summary>
            <dl>{Object.entries(row.values).map(([key,value])=><div key={key}><dt>{key}</dt><dd>{String(value)}</dd></div>)}</dl>
          </details>)}
        </section>}
      </section>
      <aside className="as-forms-inspector">
        <PanelHeader title="Form settings" sub={active.status==="published"?"Unpublish to edit":"Changes are saved to your drafts"}/>
        <fieldset disabled={active.status==="published"||busy}>
          <label className="as-forms-setting">Form title<input value={doc.title} maxLength={120} onChange={e=>changeDoc(d=>({...d,title:e.target.value}))}/></label>
          <label className="as-forms-setting">Description<textarea value={doc.description} maxLength={500} onChange={e=>changeDoc(d=>({...d,description:e.target.value}))}/></label>
          <label className="as-forms-setting">Presentation<select value={doc.mode} onChange={e=>changeDoc(d=>({...d,mode:e.target.value as FormDocument["mode"]}))}>
            <option value="inline">Inline form</option><option value="popup">Popup-style embed</option>
          </select></label>
          <div className="as-forms-section-title">Selected field</div>
          {doc.fields[selected]&&<>
            <label className="as-forms-setting">Label<input value={doc.fields[selected].label} maxLength={100} onChange={e=>changeField(selected,{label:e.target.value})}/></label>
            {doc.fields[selected].type!=="checkbox"&&<label className="as-forms-setting">Placeholder<input value={doc.fields[selected].placeholder} maxLength={150} onChange={e=>changeField(selected,{placeholder:e.target.value})}/></label>}
            {doc.fields[selected].type==="select"&&<label className="as-forms-setting">Dropdown options (one per line)<textarea value={doc.fields[selected].options.join("\n")} onChange={e=>changeField(selected,{options:e.target.value.split("\n").filter(Boolean)})}/></label>}
            <label className="as-forms-toggle"><input type="checkbox" checked={doc.fields[selected].required} onChange={e=>changeField(selected,{required:e.target.checked})}/> Required</label>
            <button className="as-forms-danger" disabled={doc.fields.length===1} onClick={()=>{changeDoc(d=>({...d,fields:d.fields.filter((_,i)=>i!==selected)}));setSelected(0);}}><Trash2 size={14}/> Remove selected field</button>
          </>}
          <div className="as-forms-section-title">Appearance</div>
          <div className="as-forms-swatches">{colors.map(c=><IconAction key={c} label={"Use "+c+" accent"} hint={"Use "+c+" accent color"} className="as-forms-swatch" style={{"--form-swatch":c} as CSSProperties} onClick={()=>changeDoc(d=>({...d,appearance:{...d.appearance,accent:c,button:c}}))}><span className="sr-only">Use {c} accent</span></IconAction>)}</div>
          <label className="as-forms-setting">Background<input type="color" value={doc.appearance.background} onChange={e=>changeDoc(d=>({...d,appearance:{...d.appearance,background:e.target.value}}))}/></label>
          <div className="as-forms-section-title">Website assistant</div>
          <label className="as-forms-toggle"><input type="checkbox" checked={doc.chat?.enabled===true} onChange={e=>updateChat(c=>({...c,enabled:e.target.checked}))}/> Show a website assistant</label>
          <p className="as-forms-chat-note">Give visitors quick answers using information your team approves. When they need more help, they can open your published contact form. Only published answers appear on your site.</p>
          {doc.chat?.enabled&&<>
            <label className="as-forms-setting">Assistant name<input value={doc.chat.title} maxLength={70} onChange={e=>updateChat(c=>({...c,title:e.target.value}))}/></label>
            <label className="as-forms-setting">Welcome message<textarea value={doc.chat.greeting} maxLength={300} onChange={e=>updateChat(c=>({...c,greeting:e.target.value}))}/></label>
            <div className="as-forms-chat-questions">
              {doc.chat.questions.map((item,i)=><div className="as-forms-chat-question" key={i}>
                <label className="as-forms-setting">Visitor question {i+1}<input value={item.question} maxLength={160} onChange={e=>updateChat(c=>({...c,questions:c.questions.map((q,j)=>j===i?{...q,question:e.target.value}:q)}))}/></label>
                <label className="as-forms-setting">Approved answer<textarea value={item.answer} maxLength={1000} onChange={e=>updateChat(c=>({...c,questions:c.questions.map((q,j)=>j===i?{...q,answer:e.target.value}:q)}))}/></label>
                <button type="button" className="as-forms-danger" onClick={()=>updateChat(c=>({...c,questions:c.questions.filter((_,j)=>j!==i)}))}><Trash2 size={14}/> Remove question</button>
              </div>)}
            </div>
            <button className="as-forms-chat-add" type="button" disabled={doc.chat.questions.length>=12} onClick={()=>updateChat(c=>({...c,questions:[...c.questions,{question:"",answer:""}]}))}><Plus size={14}/> Add question</button>
          </>}
          <div className="as-forms-section-title">Success message</div>
          <label className="as-forms-setting">Title<input value={doc.success.title} onChange={e=>changeDoc(d=>({...d,success:{...d.success,title:e.target.value}}))}/></label>
          <label className="as-forms-setting">Message<textarea value={doc.success.message} onChange={e=>changeDoc(d=>({...d,success:{...d.success,message:e.target.value}}))}/></label>
        </fieldset>
        <div className="as-forms-inspector-note"><ShieldCheck size={15}/><span>Submissions are stored under this account. Publishing is explicit; no email or order is sent automatically.</span></div>
      </aside>
    </div>}
  </main>;
}
