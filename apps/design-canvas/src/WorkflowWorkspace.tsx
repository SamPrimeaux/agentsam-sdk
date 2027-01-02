import { useEffect, useRef, useState, type ReactNode } from 'react';
import { ArrowLeft, ArrowRight, ChevronDown, Copy, Download, GitBranch, History, MessageSquare, Pencil, Plus, Palette, ShieldCheck, Workflow, X, Zap } from 'lucide-react';
import { WorkflowStudio, type WorkflowGraph, type WorkflowNodeKind, type WorkflowToolOption, type WorkflowCapabilityOption } from '@inneranimalmedia/agentsam-workbench/workflows';
import '@inneranimalmedia/agentsam-workbench/workflows/workflow-studio.css';
import './workflow-workspace.css';
import { WorkflowCover } from './WorkflowCover';
import { WorkflowRunPanel, workflowCommand } from './WorkflowRunPanel';
import { WorkflowTriggersPanel } from './WorkflowTriggersPanel';
import { paymentWorkflowTemplates } from './payment-workflows';
import { brandAssetDeliverables, brandAssetFields, brandAssetPrompt, brandAssetSteps, brandAssetTemplateId } from './brand-asset-workflow';
function Tooltip({label,children}:{label:string;children:ReactNode}){return <span className="pt-wf-tip" data-tip={label}>{children}</span>;}

export const workflowTemplates: { id:string; title:string; description:string; category?:string; triggerEvent?:string; icon:typeof Workflow; steps:Array<[WorkflowNodeKind,string,string]> }[] = [
  { id:'project-catch-up', title:'Catch me up on this project', category:'Project management',
    description:'Read a selected account project and linked tickets, then return a cited status brief.',icon:Workflow,
    steps:[['agent','Write the project brief','Report verified changes and one next action.'],['output','Return the brief','Show the cited result and what was not checked.']] },
  { id:'customer-follow-up', title:'Customer follow-up', description:'Review a thank-you message before sharing a draft with your team.', icon:MessageSquare, steps:[
    ['approval','Review the order and recipient','Verify the order is fulfilled and the customer can receive a follow-up.'],
    ['approval','Approve the thank-you draft','Check the greeting, delivery details, and tone.'],
    ['output','Return the approved draft','Hand the reviewed message to the account owner.'],
  ]},
  { id:'team-onboarding', title:'Team onboarding', category:'People & operations', description:'Prepare a new teammate’s first week, with owner review before granting access.', icon:GitBranch, steps:[
    ['approval','Confirm role and start date','Confirm the manager, role, start date and required access with the coordinator.'],
    ['approval','Review first-week checklist','Prepare introductions, training, equipment and access requests. The owner reviews the checklist; no accounts are provisioned automatically.'],
    ['output','Return onboarding checklist','Deliver the approved checklist with owners and due dates.'],
  ]},
  { id:'weekly-project-digest', title:'Weekly project digest', category:'Project management', description:'Turn project updates into a reviewed weekly summary of progress, risks and next steps.', icon:Workflow, steps:[
    ['approval','Gather project updates','Supply current milestones, completed tasks, blockers and owner updates. Verify sources and reporting period.'],
    ['approval','Review the weekly digest','Check facts, risks, decisions and next-week priorities. Confirm the intended audience.'],
    ['output','Return the approved digest','Return a share-ready summary. Sending or scheduling requires a connected action and explicit approval.'],
  ]},
  { id:'client-intake', title:'Client intake', description:'Check an inbound brief and hand off only the work your team accepts.', icon:GitBranch, steps:[
    ['approval','Check the intake brief','Verify the project goal, contact, deadline, and supplied files.'],
    ['approval','Confirm scope and owner','Have the coordinator accept scope and assign an owner.'],
    ['output','Return the kickoff brief','Capture the agreed scope, owner, and next milestone.'],
  ]},
  { id:'release-readiness', title:'Release readiness', description:'Collect a go or no-go decision before a release leaves review.', icon:ShieldCheck, steps:[
    ['approval','Review release evidence','Check tests, preview links, and the rollback owner.'],
    ['approval','Record the go or no-go decision','Have the release owner review the evidence and record their decision.'],
    ['output','Return the release checklist','Include the decision, unresolved issues, and next action.'],
  ]},
  { id:brandAssetTemplateId, title:'Brand Asset Organization', category:'Branding & Marketing',
    description:'Audit, organize and govern your brand assets in one searchable library.', icon:Palette,
    steps:brandAssetSteps.map(node=>[node.kind,node.title,node.description || '']) },
  ...paymentWorkflowTemplates,
];

type WorkflowAccount = { id:string; label:string; role:string; canEdit:boolean; canRun:boolean; canManageGrants:boolean };
type WorkflowContext = { accounts:WorkflowAccount[]; accountId:string|null; actionCatalog?:{available:boolean;tools:WorkflowToolOption[];capabilities:WorkflowCapabilityOption[];error?:string} };
const hostedEndpoint = '/api/work/workflows';
type Note = { id:string; text:string };
type Discussion = { title:string; notes:Note[] };
const endpoint = hostedEndpoint;

async function request<T>(graph?:WorkflowGraph, accountId?:string, path = endpoint):Promise<T> {
  const response=await fetch(path, {cache:'no-store', headers:{...(accountId?{'x-agentsam-account':accountId}:{}),...(graph?{'Content-Type':'application/json'}:{})},
    ...(graph?{method:'PUT',body:JSON.stringify(graph)}:{})});
  const data=await response.json().catch(()=>null);
  if(!response.ok || !data) throw new Error(data?.error || 'Workflow storage is unavailable.');
  return data as T;
}
function createGraph(template?:typeof workflowTemplates[number]):WorkflowGraph {
  const id='wf_'+crypto.randomUUID();
  const steps=template?.steps.map(([kind,title,description],index)=>({
    nodeKey:'step-'+(index+1),kind,title,description,
    config:kind==='approval'?{action_summary:description}:{},
    ui:{position:{x:40+index*352,y:35}},
  })) || [];
  const isBrandAssetTemplate=template?.id===brandAssetTemplateId;
  let nodes=isBrandAssetTemplate?brandAssetSteps.map((node,index)=>({...node,ui:{position:{x:40+index*352,y:35}}})):steps;
  const catchUp=template?.id==='project-catch-up';
  if(catchUp)nodes=nodes.map(node=>node.kind==='agent'?{...node,config:{system_prompt:
    'Return JSON with project_id, status (changes_found or insufficient_evidence), summary, changes, open_items, next_action, coverage_gaps. Changes and open items contain {text,sources:[{evidence_id,url}]}; next_action is that object or null. Cite exact supplied evidence IDs and URLs. If there is no since timestamp, describe a baseline and do not claim recent changes. If since is present, include only verified newer changes. Mention external sources that were not checked. Never infer missing facts.'}}:node);
  return { id, workflowKey:id,
    ...(catchUp?{inputSchema:{type:'object',required:['project_id','evidence'],properties:{project_id:{type:'string'},evidence:{type:'array',maxItems:30,items:{type:'object',required:['id','url'],properties:{id:{type:'string'},url:{type:'string'}}}}}},
      outputSchema:{type:'object',required:['project_id','status','summary','changes','open_items','next_action','coverage_gaps'],properties:{project_id:{type:'string'},status:{enum:['changes_found','insufficient_evidence']},summary:{type:'string'},changes:{type:'array',maxItems:5},open_items:{type:'array',maxItems:5},coverage_gaps:{type:'array',items:{type:'string'}}}}}:{}), scopeType:'account', lifecycle:'draft', revision:0, displayName:template?.title||'Untitled workflow',
    description:template?.description, ...(template?{metadata:{templateId:template.id,templateVersion:1,...(template.triggerEvent?{triggerEvent:template.triggerEvent}:{})}}:{}), entryNodeKey:nodes[0]?.nodeKey, nodes,
    edges:nodes.slice(1).map((node,index)=>({fromNodeKey:nodes[index].nodeKey,toNodeKey:node.nodeKey,conditionType:'always'})),
  };
}

export async function createWorkflowFromTemplate(templateId: string): Promise<WorkflowGraph> {
  const template = workflowTemplates.find(item => item.id === templateId);
  if (!template) throw new Error('This workflow template is unavailable.');
  return request<WorkflowGraph>(createGraph(template));
}

export function WorkflowWorkspace({onClose,onAsk,canvasTools,initialDraft=null,previewMode=false,previewEmpty=false,openWorkflowId,onOpenWorkflowIdChange}:{
  /** Omitted when the host shows workflows as its own page, which has nowhere to go back to. */
  onClose?:()=>void;
  /** Host-owned deep link to one saved workflow. */
  openWorkflowId?:string;
  onOpenWorkflowIdChange?:(id:string|undefined)=>void;
  canvasTools?: ReactNode;
  onAsk?:(title:string,text:string)=>void;
  initialDraft?:WorkflowGraph|null;
  previewMode?:boolean;
  previewEmpty?:boolean;
}) {
  const [drafts,setDrafts]=useState<WorkflowGraph[]>(initialDraft ? [initialDraft] : []);
  const [graph,setGraph]=useState<WorkflowGraph|null>(initialDraft);
  const [chat,setChat]=useState(false);
  const [chatMenu,setChatMenu]=useState(false);
  const [rename,setRename]=useState(false);
  const [actions,setActions]=useState(false);
  const [renameWorkflow,setRenameWorkflow]=useState(false);
  const [note,setNote]=useState('');
  const [loading,setLoading]=useState(true);
  const [busy,setBusy]=useState(false);
  const [error,setError]=useState('');
  const [setupOpen,setSetupOpen]=useState(false);
  const [runsOpen,setRunsOpen]=useState(false);
  const [triggersOpen,setTriggersOpen]=useState(false);
  const [accounts,setAccounts]=useState<WorkflowAccount[]>([]);
  const [actionTools,setActionTools]=useState<WorkflowToolOption[]>([]);
  const [actionCapabilities,setActionCapabilities]=useState<WorkflowCapabilityOption[]>([]);
  const [selected,setSelected]=useState<string>(initialDraft?.accountId || '');
  const membership=accounts.find(account=>account.id===selected);
  const canEdit=membership?.canEdit===true;
  const published=graph?.lifecycle==='active';
  const localPreview=Boolean(previewMode&&import.meta.env.DEV);
  const isBrandAssetTemplate=graph?.metadata?.templateId===brandAssetTemplateId;
  async function load(accountId?:string){
    setLoading(true);setError('');
    try{
      const context=await request<WorkflowContext>(undefined,accountId,hostedEndpoint+'/context');
      setAccounts(context.accounts);
      setActionTools(context.actionCatalog?.tools || []);
      setActionCapabilities(context.actionCatalog?.capabilities || []);
      setSelected(context.accountId || '');
      setDrafts(context.accountId ? await request<WorkflowGraph[]>(undefined,context.accountId,hostedEndpoint+'?lifecycle=all') : []);
    }
    catch(cause){setError((cause as Error).message);}
    finally{setLoading(false);}
  }
  useEffect(()=>{
    if(localPreview){
      const template=workflowTemplates.find(item=>item.id===brandAssetTemplateId);
      const base=initialDraft || createGraph(previewEmpty?undefined:template);
      const sample:WorkflowGraph={...base,id:'wf_local_preview',workflowKey:'workflow.local.preview',accountId:'local-preview',scopeType:'account',lifecycle:'draft',revision:1,displayName:previewEmpty?'New workflow':'Brand Asset Organization',metadata:{...base.metadata,localPreview:true}};
      setAccounts([{id:'local-preview',label:'Local preview account',role:'owner',canEdit:true,canRun:false,canManageGrants:false}]);
      setSelected('local-preview');setActionTools([]);setActionCapabilities([]);setDrafts([sample]);setGraph(sample);setLoading(false);setError('');
      return;
    }
    void load(initialDraft?.accountId || undefined);
  },[localPreview,previewEmpty]);
  async function save(next:WorkflowGraph){
    if(localPreview){
      const saved:WorkflowGraph={...next,accountId:'local-preview',scopeType:'account',revision:next.revision||1};
      setDrafts(current=>[saved,...current.filter(item=>item.id!==saved.id)]);
      return saved;
    }
    const payload:WorkflowGraph={...next,scopeType:'account',accountId:next.accountId||selected||undefined};
    const saved=await request<WorkflowGraph>(payload,payload.accountId || selected || undefined);
    setDrafts(current=>[saved,...current.filter(item=>item.id!==saved.id)]);
    return saved;
  }
  function open(next:WorkflowGraph){
    setGraph(next);setRunsOpen(false);setTriggersOpen(false);setSetupOpen(false);setRenameWorkflow(false);setNote('');setRename(false);setChatMenu(false);setActions(false);setError('');
  }
  async function create(next:WorkflowGraph){
    if(busy)return;
    setBusy(true);setError('');
    try{open(await save(next));}
    catch(cause){setError((cause as Error).message);}
    finally{setBusy(false);}
  }
  const requestedWorkflow=useRef(openWorkflowId);
  useEffect(()=>{requestedWorkflow.current=openWorkflowId;},[openWorkflowId]);
  useEffect(()=>{
    const wanted=requestedWorkflow.current;
    if(loading||!wanted||graph?.id===wanted)return;
    const match=drafts.find(item=>item.id===wanted);
    if(!match)return;
    requestedWorkflow.current=undefined;
    open(match);
  },[loading,drafts,openWorkflowId]);
  const reportedWorkflow=useRef<string|undefined>(undefined);
  useEffect(()=>{
    if(reportedWorkflow.current===graph?.id)return;
    reportedWorkflow.current=graph?.id;
    onOpenWorkflowIdChange?.(graph?.id);
  },[graph?.id,onOpenWorkflowIdChange]);
  const discussion=(graph?.ui?.discussion as Discussion|undefined) || {title:'Workflow discussion',notes:[]};
  async function commitDiscussion(next:Discussion){
    if(!graph||published||busy||!canEdit)return false;
    setBusy(true);setError('');
    try{setGraph(await save({...graph,ui:{...graph.ui,discussion:next}}));return true;}
    catch(cause){setError((cause as Error).message);return false;}
    finally{setBusy(false);}
  }
  function exportDraft(){
    if(!graph)return;
    const url=URL.createObjectURL(new Blob([JSON.stringify(graph,null,2)],{type:'application/json'}));
    const link=document.createElement('a');link.href=url;link.download=graph.workflowKey+'.json';link.click();
    setTimeout(()=>URL.revokeObjectURL(url),1000);setActions(false);
  }

  return <div className="pt-workflows" data-specialty-canvas="workflow" onKeyDown={event=>{if(event.key==='Escape'){setActions(false);setChatMenu(false);}}}>
    {localPreview&&<div className="pt-wf-preview-banner"><strong>LOCAL PREVIEW</strong><span>Sample workflow · edits stay in this tab. Publishing, live runs and trigger changes are disabled.</span></div>}
    {graph ? <header className="pt-wf-bar">
      <button className="pt-wf-icon" title="Workflow library" aria-label="Workflow library" onClick={()=>{if(JSON.stringify(graph)!==JSON.stringify(drafts.find(item=>item.id===graph.id))&&!window.confirm('Leave this workflow and discard unsaved changes?'))return;setGraph(null);setActions(false);}}><ArrowLeft size={18}/></button>
      <div className="pt-wf-menu-wrap">
        {renameWorkflow?<form onSubmit={event=>{event.preventDefault();const title=String(new FormData(event.currentTarget).get('title')||'').trim();if(title){const next={...graph,displayName:title};setGraph(next);void save(next).then(setGraph).catch(cause=>setError((cause as Error).message));}setRenameWorkflow(false);}}><input name="title" aria-label="Workflow title" maxLength={160} required autoFocus defaultValue={graph.displayName} onFocus={event=>event.currentTarget.select()} onKeyDown={event=>{if(event.key==='Escape')setRenameWorkflow(false);}}/><button type="submit">Done</button></form>:<button className="pt-wf-bar-title" aria-label="Workflow actions" aria-expanded={actions} onClick={()=>setActions(!actions)}><Workflow size={17}/><span>{graph.displayName}</span><ChevronDown size={14}/></button>}
        {actions&&<div className="pt-wf-popover">{!published&&canEdit&&<button onClick={()=>{setActions(false);setRenameWorkflow(true);}}><Pencil size={15}/> Rename workflow</button>}<button disabled={busy||!canEdit} onClick={()=>{const id='wf_'+crypto.randomUUID();void create({...graph,id,workflowKey:id,revision:0,lifecycle:'draft',metadata:graph.workflowKey==='project.catch_up'?{...graph.metadata,templateId:'project-catch-up'}:graph.metadata,displayName:graph.displayName+' copy'});}}><Copy size={15}/> Duplicate draft</button><button onClick={exportDraft}><Download size={15}/> Export workflow JSON</button>{onAsk&&<button onClick={()=>{setActions(false);onAsk(graph.displayName,graph.description||'');}}><MessageSquare size={15}/> Open AgentSam chat</button>}</div>}
      </div>
      {isBrandAssetTemplate&&!published&&canEdit&&<button type="button" className="pt-wf-icon" aria-label="Configure brand workflow" aria-pressed={setupOpen} title="Configure brand workflow" onClick={()=>{setSetupOpen(!setupOpen);setChat(false);}}><Palette size={18}/></button>}
      <div className="pt-wf-mode" aria-label="Workspace view">
        <button aria-label="Workflow canvas" aria-pressed={!chat&&!runsOpen&&!triggersOpen} onClick={()=>{setChat(false);setRunsOpen(false);setTriggersOpen(false);}}><Workflow size={15}/><span>Canvas</span></button>
        <button aria-label="Workflow triggers" aria-pressed={triggersOpen} onClick={()=>{setTriggersOpen(!triggersOpen);setChat(false);setRunsOpen(false);setSetupOpen(false);}}><Zap size={15}/><span>Triggers</span></button>
        <button aria-label="Workflow discussion" aria-pressed={chat} onClick={()=>{setChat(true);setRunsOpen(false);setTriggersOpen(false);setSetupOpen(false);}}><MessageSquare size={15}/><span>Discussion</span></button>
        <button aria-label="Workflow runs" aria-pressed={runsOpen} onClick={()=>{setRunsOpen(!runsOpen);setChat(false);setTriggersOpen(false);setSetupOpen(false);}}><History size={15}/><span>Runs</span></button>
      </div>
      {canvasTools}
    </header> : <header className="pt-wf-bar">
      {onClose?<><Tooltip label="Back to PrimeTech"><button className="pt-wf-icon" aria-label="Back to PrimeTech" onClick={onClose}><ArrowLeft size={18}/></button></Tooltip>
      <strong>PrimeTech <span>/</span> Workflows</strong></>:<strong>Workflows</strong>}
      <button className="pt-wf-primary" disabled={loading||busy||!canEdit} onClick={()=>void create(createGraph())}><Plus size={16}/> New draft</button>
      {!import.meta.env.DEV&&accounts.length>0&&<label>Account <select aria-label="Workflow account" disabled={loading||busy} value={selected} onChange={event=>{
        const id=event.target.value;setSelected(id);setDrafts([]);setGraph(null);if(id)void load(id);
      }}><option value="" disabled>Select an account</option>{accounts.map(account=><option key={account.id} value={account.id}>{account.label}</option>)}</select></label>}
      {canvasTools}
    </header>}
    {error&&<div className="pt-wf-error" role="alert">{error}<button onClick={()=>void load(selected||undefined)}>Retry</button></div>}
    {graph ? <div className="pt-wf-workspace" data-discussion={chat||runsOpen||triggersOpen}>
      <WorkflowStudio
        hideIdentity
        workflow={graph}
        readOnly={published||!canEdit}
        tools={actionTools}
        capabilities={actionCapabilities}
        host={{
          saveDraft: save,
          ...(!localPreview ? {
            validationUsesSavedDraft: true,
            validate: async (saved) => {
              const result = await workflowCommand<{ runnable: boolean; errors: string[] }>(
                saved.id, 'analyze', {}, undefined, saved.accountId || selected,
              );
              return {
                ok: result.runnable,
                issues: (result.errors || []).map((message, index) => ({
                  severity: 'error' as const,
                  code: 'workflow_runtime_' + index,
                  message,
                })),
              };
            },
            activate: async (next: WorkflowGraph) => {
              const saved = await save(next);
              const result = await workflowCommand<{ graph: WorkflowGraph }>(
                saved.id, 'publish', { revision: saved.revision }, undefined, saved.accountId || selected,
              );
              setDrafts(current => [result.graph, ...current.filter(item => item.id !== result.graph.id)]);
              return result.graph;
            },
          } : {}),
        }}
        onChange={setGraph}
        onOpenTriggers={()=>{setTriggersOpen(true);setChat(false);setRunsOpen(false);}}
        onOpenRuns={()=>{setRunsOpen(true);setChat(false);setTriggersOpen(false);}}
      />
      {triggersOpen&&<WorkflowTriggersPanel key={graph.id} graph={graph} previewMode={localPreview} onClose={()=>setTriggersOpen(false)} onOpenRuns={()=>{setTriggersOpen(false);setRunsOpen(true);}}/>}
      {runsOpen&&<WorkflowRunPanel key={graph.id} previewMode={localPreview} graph={graph} accountId={graph.accountId||selected} canEdit={canEdit} canRun={membership?.canRun===true} canApprove={membership?.canManageGrants===true} save={save} onPublished={next=>{setGraph(next);setDrafts(current=>[next,...current.filter(item=>item.id!==next.id)]);}} onClose={()=>setRunsOpen(false)}/>}
      {isBrandAssetTemplate&&setupOpen&&<aside className="pt-wf-discussion pt-wf-setup" aria-label="Brand workflow setup">
        <header><strong>Configure brand workflow</strong><button type="button" className="pt-wf-icon" aria-label="Close setup" onClick={()=>setSetupOpen(false)}><X size={17}/></button></header>
        <form key={graph.id} onSubmit={event=>{
          event.preventDefault();
          const form=new FormData(event.currentTarget);
          const setup=Object.fromEntries(Object.keys(brandAssetFields).map(key=>[key,String(form.get(key)||'').trim()]));
          if(Object.values(setup).some(value=>!value)) {setError('Complete all five setup fields.');return;}
          const preview=(event.nativeEvent as SubmitEvent).submitter?.getAttribute('value')==='preview';
          setBusy(true);setError('');
          void save({...graph,metadata:{...graph.metadata,setup}}).then(saved=>{
            setGraph(saved);
            if(preview)onAsk?.(saved.displayName,brandAssetPrompt(setup,saved.nodes));
            setSetupOpen(false);
          }).catch(cause=>setError((cause as Error).message)).finally(()=>setBusy(false));
        }}>
          <p>Use your own asset locations and owners. Check access and review the plan in AgentSam before making changes.</p>
          {Object.entries(brandAssetFields).map(([key,label])=><label key={key}>{label}<input name={key} required maxLength={1000} defaultValue={(graph.metadata?.setup as Record<string,string>|undefined)?.[key]||''}/></label>)}
          <details><summary>Deliverables</summary><ul>{brandAssetDeliverables.map(item=><li key={item}>{item}</li>)}</ul></details>
          <button className="pt-wf-primary" disabled={busy}>Save setup</button>
          {onAsk&&<button value="preview" disabled={busy}>Prepare AgentSam preview</button>}
        </form>
      </aside>}
      {chat&&<aside className="pt-wf-discussion" aria-label="Workflow discussion">
        <header>
          {rename&&!published?<form onSubmit={event=>{event.preventDefault();const title=String(new FormData(event.currentTarget).get('title')||'').trim();if(title)void commitDiscussion({...discussion,title}).then(ok=>{if(ok)setRename(false);});}}><input autoFocus name="title" aria-label="Discussion title" required maxLength={120} defaultValue={discussion.title} onFocus={event=>event.currentTarget.select()} onKeyDown={event=>{if(event.key==='Escape')setRename(false);}}/><button disabled={busy}>Save</button></form>:<div className="pt-wf-menu-wrap">
            <button className="pt-wf-bar-title" aria-label="Discussion actions" aria-expanded={chatMenu} onClick={()=>setChatMenu(!chatMenu)}><span>{discussion.title}</span><ChevronDown size={14}/></button>
            {chatMenu&&!published&&<div className="pt-wf-popover"><button onClick={()=>{setChatMenu(false);setRename(true);}}><Pencil size={15}/> Rename discussion</button></div>}
          </div>}
          <button className="pt-wf-icon" aria-label="Close discussion" onClick={()=>setChat(false)}><X size={17}/></button>
        </header>
        <div className="pt-wf-notes">{discussion.notes.length?discussion.notes.map(item=><p key={item.id}>{item.text}</p>):<p>Add a note to keep a decision with this draft.</p>}</div>
        {!published&&canEdit&&<form className="pt-wf-compose" onSubmit={event=>{event.preventDefault();const text=note.trim();if(text)void commitDiscussion({...discussion,notes:[...discussion.notes,{id:crypto.randomUUID(),text}]}).then(ok=>{if(ok)setNote('');});}}>
          <textarea aria-label="Discussion note" placeholder="Add a local note…" value={note} maxLength={6000} onChange={event=>setNote(event.target.value)}/>
          <button className="pt-wf-primary" disabled={!note.trim()||busy}>Add note</button>
          {onAsk&&<button type="button" disabled={!note.trim()} onClick={()=>onAsk(graph.displayName,note.trim())}>Draft with AgentSam</button>}
        </form>}
      </aside>}
    </div> : <main className="pt-wf-library">
      <div className="pt-wf-library-heading">
        <div>
          <h1>Workflows</h1>
          <p className="pt-wf-library-intro">Build a reusable process, connect the steps and review it before turning it on.</p>
        </div>
      </div>
      <section className="pt-wf-collection" aria-labelledby="pt-wf-templates-heading">
        <h2 id="pt-wf-templates-heading">Start with a template</h2>
        <div className="pt-wf-gallery">
          {[...workflowTemplates].sort((a,b)=>{const order=["project-catch-up","customer-follow-up","team-onboarding","weekly-project-digest"];const rank=(id:string)=>order.includes(id)?order.indexOf(id):99;return rank(a.id)-rank(b.id)}).map(template=>{
            const preview=createGraph(template);
            return <button className="pt-wf-card" disabled={loading||busy} key={template.id} onClick={()=>void create(createGraph(template))}>
              <WorkflowCover graph={preview}/>
              <span className="pt-wf-card-title">{template.title}</span>
              <span className="pt-wf-card-meta">{template.category||'Starter workflow'} · {template.steps.length} steps</span>
              <span className="pt-wf-card-description pt-wf-library-intro">{template.description}</span>
            </button>;
          })}
        </div>
      </section>
      <section className="pt-wf-collection" aria-labelledby="pt-wf-saved-heading">
        <h2 id="pt-wf-saved-heading">Your workflows</h2>
        {loading ? <div className="pt-wf-empty"><Workflow size={19}/><div><strong>Loading workflows…</strong><p>Getting your saved drafts and published workflows.</p></div></div> :
          drafts.length ? <div className="pt-wf-gallery">{drafts.map(item=><button className="pt-wf-card" key={item.id} onClick={()=>open(item)}>
            <WorkflowCover graph={item}/>
            <span className="pt-wf-card-title">{item.displayName}</span>
            <span className="pt-wf-card-meta">{item.lifecycle==='active'?'Published':item.lifecycle==='disabled'?'Paused':item.lifecycle==='retired'?'Archived':'Draft'} · {item.nodes.length} {item.nodes.length===1?'step':'steps'}</span>
            <span className="pt-wf-card-description pt-wf-library-intro">{item.description||'Open this workflow to review its steps and settings.'}</span>
          </button>)}</div> :
          <div className="pt-wf-empty"><Workflow size={19}/><div><strong>No saved workflows yet</strong><p>Start from a template above or create a blank draft.</p></div><button type="button" disabled={busy||loading||!canEdit} onClick={()=>void create(createGraph())}>Create a draft</button></div>}
      </section>
    </main>}
  </div>;
}
