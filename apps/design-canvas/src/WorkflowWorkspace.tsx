import { useEffect, useId, useState, type ReactNode } from 'react';
import { ArrowLeft, ChevronDown, Copy, Download, GitBranch, MessageSquare, Pencil, Plus, Palette, ShieldCheck, Sparkles, Workflow, X } from 'lucide-react';
import { WorkflowStudio, type WorkflowGraph, type WorkflowNodeKind } from '@inneranimalmedia/agentsam-workbench/workflows';
import '@inneranimalmedia/agentsam-workbench/workflows/workflow-studio.css';
import './workflow-workspace.css';
import { WorkflowCover } from './WorkflowCover';
import { brandAssetDeliverables, brandAssetFields, brandAssetPrompt, brandAssetSteps, brandAssetTemplateId } from './brand-asset-workflow';

export const workflowTemplates: { id:string; title:string; description:string; category?:string; icon:typeof Workflow; steps:Array<[WorkflowNodeKind,string,string]> }[] = [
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
];

function templateSteps(template: typeof workflowTemplates[number]) {
  return template.steps.map(([kind, title, description], index) => ({
    nodeKey: 'step-' + (index + 1), kind, title, description,
  }));
}
function linearEdges(nodes: {nodeKey: string}[]): WorkflowGraph['edges'] {
  return nodes.slice(1).map((node, index) => ({
    fromNodeKey: nodes[index].nodeKey, toNodeKey: node.nodeKey, conditionType: 'always',
  }));
}
const templatePreviews = workflowTemplates.map(template => {
  const nodes = templateSteps(template);
  return { template, graph: { nodes, edges: linearEdges(nodes), entryNodeKey: nodes[0]?.nodeKey } };
});

type Note = { id:string; text:string };
type Discussion = { title:string; notes:Note[] };
const endpoint = import.meta.env.DEV ? '/api/local/workflow-canvas' : '/api/work/workflows';

async function request<T>(graph?:WorkflowGraph):Promise<T> {
  const response=await fetch(endpoint, graph?{method:'PUT',headers:{'Content-Type':'application/json'},body:JSON.stringify(graph)}:undefined);
  const data=await response.json().catch(()=>null);
  if(!response.ok || !data) throw new Error(data?.error || 'Workflow storage is unavailable.');
  return data as T;
}
function createGraph(template?:typeof workflowTemplates[number]):WorkflowGraph {
  const id='wf_'+crypto.randomUUID();
  const steps=template ? templateSteps(template).map((node,index)=>({
    ...node, config:node.kind==='approval'?{action_summary:node.description}:{},
    ui:{position:{x:40,y:35+index*148}},
  })) : [];
  const isBrandAssetTemplate=template?.id===brandAssetTemplateId;
  const nodes=isBrandAssetTemplate?brandAssetSteps.map((node,index)=>({...node,ui:{position:{x:40,y:35+index*148}}})):steps;
  return { id, workflowKey:id, scopeType:'platform', lifecycle:'draft', revision:0, displayName:template?.title||'Untitled workflow',
    description:template?.description, ...(template?{metadata:{templateId:template.id,templateVersion:1}}:{}), entryNodeKey:nodes[0]?.nodeKey, nodes,
    edges:linearEdges(nodes),
  };
}

export async function createWorkflowFromTemplate(templateId: string): Promise<WorkflowGraph> {
  const template = workflowTemplates.find(item => item.id === templateId);
  if (!template) throw new Error('This workflow template is unavailable.');
  return request<WorkflowGraph>(createGraph(template));
}

export function WorkflowWorkspace({onClose,onAsk,canvasTools,initialDraft=null}:{
  onClose:()=>void;
  canvasTools?: ReactNode;
  onAsk?:(title:string,text:string,intent?:'create'|'preview'|'discuss')=>void;
  initialDraft?:WorkflowGraph|null;
}) {
  const libraryId=useId();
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
  const isBrandAssetTemplate=graph?.metadata?.templateId===brandAssetTemplateId;
  async function load(){
    setLoading(true);setError('');
    try{setDrafts(await request<WorkflowGraph[]>());}
    catch(cause){setError((cause as Error).message);}
    finally{setLoading(false);}
  }
  useEffect(()=>{void load();},[]);
  async function save(next:WorkflowGraph){
    const saved=await request<WorkflowGraph>(next);
    setDrafts(current=>[saved,...current.filter(item=>item.id!==saved.id)]);
    return saved;
  }
  function open(next:WorkflowGraph){
    setGraph(next);setSetupOpen(false);setRenameWorkflow(false);setNote('');setRename(false);setChatMenu(false);setActions(false);setError('');
  }
  async function create(next:WorkflowGraph){
    if(busy)return;
    setBusy(true);setError('');
    try{open(await save(next));}
    catch(cause){setError((cause as Error).message);}
    finally{setBusy(false);}
  }
  const discussion=(graph?.ui?.discussion as Discussion|undefined) || {title:'Workflow discussion',notes:[]};
  async function commitDiscussion(next:Discussion){
    if(!graph||busy)return false;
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
    {graph ? <header className="pt-wf-bar">
      <button className="pt-wf-icon" title="Workflow library" aria-label="Workflow library" onClick={()=>{if(JSON.stringify(graph)!==JSON.stringify(drafts.find(item=>item.id===graph.id))&&!window.confirm('Leave this workflow and discard unsaved changes?'))return;setGraph(null);setActions(false);}}><ArrowLeft size={18}/></button>
      <div className="pt-wf-menu-wrap">
        {renameWorkflow?<form onSubmit={event=>{event.preventDefault();const title=String(new FormData(event.currentTarget).get('title')||'').trim();if(title){const next={...graph,displayName:title};setGraph(next);void save(next).then(setGraph).catch(cause=>setError((cause as Error).message));}setRenameWorkflow(false);}}><input name="title" aria-label="Workflow title" maxLength={160} required autoFocus defaultValue={graph.displayName} onFocus={event=>event.currentTarget.select()} onKeyDown={event=>{if(event.key==='Escape')setRenameWorkflow(false);}}/><button type="submit">Done</button></form>:<button className="pt-wf-bar-title" aria-label="Workflow actions" aria-expanded={actions} onClick={()=>setActions(!actions)}><Workflow size={17}/><span>{graph.displayName}</span><ChevronDown size={14}/></button>}
        {actions&&<div className="pt-wf-popover"><button onClick={()=>{setActions(false);setRenameWorkflow(true);}}><Pencil size={15}/> Rename workflow</button><button disabled={busy} onClick={()=>{const id='wf_'+crypto.randomUUID();void create({...graph,id,workflowKey:id,revision:0,lifecycle:'draft',displayName:graph.displayName+' copy'});}}><Copy size={15}/> Duplicate draft</button><button onClick={exportDraft}><Download size={15}/> Export workflow JSON</button>{onAsk&&<button onClick={()=>{setActions(false);onAsk(graph.displayName,graph.description||'','discuss');}}><MessageSquare size={15}/> Open AgentSam chat</button>}</div>}
      </div>
      {isBrandAssetTemplate&&<button type="button" className="pt-wf-icon" aria-label="Configure brand workflow" aria-pressed={setupOpen} title="Configure brand workflow" onClick={()=>{setSetupOpen(!setupOpen);setChat(false);}}><Palette size={18}/></button>}
      <div className="pt-wf-mode" aria-label="Workspace view">
        <button aria-label="Workflow canvas" aria-pressed={!chat} onClick={()=>setChat(false)}><Workflow size={15}/><span>Canvas</span></button>
        <button aria-label="Workflow discussion" aria-pressed={chat} onClick={()=>{setChat(true);setSetupOpen(false);}}><MessageSquare size={15}/><span>Discussion</span></button>
      </div>
      {canvasTools}
    </header> : <header className="pt-wf-bar">
      <button className="pt-wf-icon" aria-label="Back to PrimeTech" onClick={onClose}><ArrowLeft size={18}/></button>
      <strong>PrimeTech <span>/</span> Workflows</strong>
      <button className="pt-wf-primary" disabled={loading||busy} onClick={()=>void create(createGraph())}><Plus size={16}/> New draft</button>
      {canvasTools}
    </header>}
    {error&&<div className="pt-wf-error" role="alert">{error}<button onClick={()=>void load()}>Retry</button></div>}
    {graph ? <div className="pt-wf-workspace" data-discussion={chat}>
      <WorkflowStudio hideIdentity workflow={graph} host={{saveDraft:save}} onChange={setGraph}/>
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
            if(preview)onAsk?.(saved.displayName,brandAssetPrompt(setup,saved.nodes),'preview');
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
          {rename?<form onSubmit={event=>{event.preventDefault();const title=String(new FormData(event.currentTarget).get('title')||'').trim();if(title)void commitDiscussion({...discussion,title}).then(ok=>{if(ok)setRename(false);});}}><input autoFocus name="title" aria-label="Discussion title" required maxLength={120} defaultValue={discussion.title} onFocus={event=>event.currentTarget.select()} onKeyDown={event=>{if(event.key==='Escape')setRename(false);}}/><button disabled={busy}>Save</button></form>:<div className="pt-wf-menu-wrap">
            <button className="pt-wf-bar-title" aria-label="Discussion actions" aria-expanded={chatMenu} onClick={()=>setChatMenu(!chatMenu)}><span>{discussion.title}</span><ChevronDown size={14}/></button>
            {chatMenu&&<div className="pt-wf-popover"><button onClick={()=>{setChatMenu(false);setRename(true);}}><Pencil size={15}/> Rename discussion</button></div>}
          </div>}
          <button className="pt-wf-icon" aria-label="Close discussion" onClick={()=>setChat(false)}><X size={17}/></button>
        </header>
        <div className="pt-wf-notes">{discussion.notes.length?discussion.notes.map(item=><p key={item.id}>{item.text}</p>):<p>Add a note to keep a decision with this draft.</p>}</div>
        <form className="pt-wf-compose" onSubmit={event=>{event.preventDefault();const text=note.trim();if(text)void commitDiscussion({...discussion,notes:[...discussion.notes,{id:crypto.randomUUID(),text}]}).then(ok=>{if(ok)setNote('');});}}>
          <textarea aria-label="Discussion note" placeholder="Add a local note…" value={note} maxLength={6000} onChange={event=>setNote(event.target.value)}/>
          <button className="pt-wf-primary" disabled={!note.trim()||busy}>Add note</button>
          {onAsk&&<button type="button" disabled={!note.trim()} onClick={()=>onAsk(graph.displayName,note.trim(),'discuss')}>Draft with AgentSam</button>}
        </form>
      </aside>}
    </div> : <main className="pt-wf-library">
      <div className="pt-wf-library-heading">
        <div><h1>Workflows</h1><p className="pt-wf-library-intro">Pick up where you left off or start from a template.</p></div>
        {onAsk && <button type="button" className="pt-wf-ask" onClick={() => onAsk('Workflow Creator', 'Help me create a workflow', 'create')}><Sparkles size={15} aria-hidden="true"/>Create with AgentSam</button>}
      </div>
      <section className="pt-wf-collection" aria-labelledby={libraryId + "-saved"} aria-busy={loading}>
        <h2 id={libraryId + "-saved"}>Saved workflows</h2>
        {loading ? <p className="pt-wf-library-note" role="status">Loading saved workflows…</p> :
          drafts.length ? <div className="pt-wf-gallery">
            {drafts.map(item => <button type="button" className="pt-wf-card" key={item.id} onClick={() => open(item)}>
              <WorkflowCover graph={item}/>
              <span className="pt-wf-card-title">{item.displayName}</span>
              <span className="pt-wf-card-meta">{item.nodes.length === 1 ? '1 step' : item.nodes.length + ' steps'}</span>
            </button>)}
          </div> : !error && <div className="pt-wf-empty">
            <Workflow size={20} aria-hidden="true"/>
            <div><strong>No saved workflows yet</strong><p>Your saved workflow drafts will appear here.</p></div>
            <button type="button" onClick={() => void create(createGraph())} disabled={busy}>New draft</button>
          </div>}
      </section>
      <section className="pt-wf-collection" aria-labelledby={libraryId + "-templates"}>
        <h2 id={libraryId + "-templates"}>Start from a template</h2>
        <div className="pt-wf-gallery">
          {templatePreviews.map(({ template, graph: preview }) => <button type="button" className="pt-wf-card" key={template.id} disabled={loading || busy} onClick={() => void create(createGraph(template))}>
            <WorkflowCover graph={preview}/>
            <span className="pt-wf-card-title">{template.title}</span>
            <span className="pt-wf-card-meta pt-wf-card-description">{template.description}</span>
          </button>)}
        </div>
      </section>
    </main>}
  </div>;
}
