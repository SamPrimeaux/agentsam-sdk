import { useCallback, useEffect, useRef, useState } from 'react';
import type { WorkflowGraph } from '@inneranimalmedia/agentsam-workbench/workflows';
import { ShieldCheck } from 'lucide-react';

type PendingApproval = { id:string; nodeKey:string; title:string; actionSummary:string; targetNodeKey?:string|null; toolId?:string|null; toolKey?:string|null; capabilityKey?:string|null; authorizedOperation?:string|null; resourceType?:string|null; resourceId?:string|null; resourceRevision?:string|null; riskLevel?:string|null; revision?:number|null; createdAt:number; expiresAt:number };
type RunStep = { id:string; nodeKey:string; kind:string; stepType?:string|null; status:string; attempt:number; toolName?:string|null; toolKey?:string|null; capabilityKey?:string|null; workflowRevision?:number|null; authorizedOperation?:string|null; resourceType?:string|null; resourceId?:string|null; resourceRevision?:string|null; approvalId?:string|null; startedAt?:number|null; completedAt?:number|null; durationMs?:number|null; input?:object; output?:object; error?:object; metadata?:object; edgeTaken?:string|null };
type Run = { id: string; status: string; executionStatus?: string; scheduledAt?: string; output?: object; error?: string; pendingApproval?:PendingApproval|null; steps?:RunStep[] };
type ProjectAccess = { ready:boolean; trusted:boolean; canRun:boolean; canGrant:boolean; canManage:boolean; blockedReason?:string; projects:{id:string;name:string}[] };
async function projectAccess(accountId:string, trusted?:boolean):Promise<ProjectAccess> {
  const response=await fetch('/api/work/workflows/project-access',{cache:'no-store',
    headers:{'x-agentsam-account':accountId,...(trusted===undefined?{}:{'content-type':'application/json'})},
    ...(trusted===undefined?{}:{method:'PUT',body:JSON.stringify({trusted})})});
  const data=await response.json();
  if(!response.ok)throw new Error(data.error||'Project access is unavailable.');
  return data;
}
type Report = { runnable: boolean; errors: string[]; history: { total: number; byStatus: Record<string, number>; averageCompletedSeconds: number | null } };
const terminal = new Set(['completed', 'failed', 'cancelled', 'timed_out']);

export async function workflowCommand<T>(id: string, path: string, body?: object, key?: string, accountId?: string): Promise<T> {
  const response = await fetch('/api/work/workflows/' + encodeURIComponent(id) + '/' + path, {
    ...(body !== undefined ? { method: 'POST', body: JSON.stringify(body) } : {}),
    headers:{ ...(accountId?{'x-agentsam-account':accountId}:{}),
      ...(body!==undefined?{'content-type':'application/json'}:{}), ...(key?{'idempotency-key':key}:{}) },
    cache: 'no-store',
  });
  const value = await response.json().catch(() => null);
  if (!response.ok || !value?.ok) throw new Error([value?.error || 'The workflow runtime is unavailable.', ...(value?.errors || [])].join(' '));
  return value as T;
}

export function WorkflowRunPanel({ graph, accountId, canEdit, canRun, canApprove, save, onPublished, onClose, previewMode=false }: {
  graph: WorkflowGraph; accountId:string; canEdit:boolean; canRun:boolean; canApprove:boolean; save: (graph: WorkflowGraph) => Promise<WorkflowGraph>;
  onPublished: (graph: WorkflowGraph) => void; onClose: () => void; previewMode?:boolean;
}) {
  const [runs, setRuns] = useState<Run[]>([]);
  const [report, setReport] = useState<Report>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [input, setInput] = useState('{}');
  const [at, setAt] = useState('');
  const pending = useRef<{ signature: string; key: string } | null>(null);
  const active = graph.lifecycle === 'active';
  const isCatchUp=graph.workflowKey==='project.catch_up'||graph.metadata?.templateId==='project-catch-up';
  const [access,setAccess]=useState<ProjectAccess>();
  const [projectId,setProjectId]=useState('');
  useEffect(()=>{
    if(previewMode||!isCatchUp||!accountId)return;
    let mounted=true;
    void projectAccess(accountId).then(value=>{if(mounted)setAccess(value);}).catch((cause:Error)=>{if(mounted)setError(cause.message);});
    return()=>{mounted=false;};
  },[isCatchUp,accountId,previewMode]);
  const refresh = useCallback(async () => {
    const data = await workflowCommand<{ runs: Run[] }>(graph.id, 'runs', undefined, undefined, accountId);
    setRuns(data.runs);
  }, [graph.id, accountId]);

  const inProgress = runs.some(run => !terminal.has(run.status) && run.status !== 'paused');
  useEffect(() => {
    if (previewMode || !active) return;
    let present = true;
    const read = () => refresh().catch((cause: Error) => { if (present) setError(cause.message); });
    void read();
    const timer = inProgress ? window.setInterval(() => void read(), 4000) : undefined;
    return () => { present = false; window.clearInterval(timer); };
  }, [active, inProgress, refresh, previewMode]);

  async function action(fn: () => Promise<void>) {
    if (busy) return;
    setBusy(true); setError('');
    try { await fn(); } catch (cause) { setError((cause as Error).message); } finally { setBusy(false); }
  }
  async function decideApproval(run:Run, decision:'approved'|'rejected') {
    const pending=run.pendingApproval;
    if(!pending)return;
    await workflowCommand(graph.id,'runs/'+run.id+'/approvals/'+pending.id,{decision},undefined,accountId);
    await refresh();
  }
  async function submit(verb: 'start' | 'schedule') {
    const value: unknown = JSON.parse(input);
    if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('Inputs must be a JSON object.');
    const date = new Date(at);
    if (verb === 'schedule' && !Number.isFinite(date.getTime())) throw new Error('Choose a date and time.');
    const runInput=isCatchUp?{...value,project_id:projectId}:value;
    const body = verb === 'schedule' ? { input: runInput, at: date.toISOString() } : { input: runInput };
    const signature = JSON.stringify([verb, body]);
    const key = pending.current?.signature === signature ? pending.current.key : crypto.randomUUID();
    pending.current = { signature, key };
    await workflowCommand(graph.id, verb, body, key, accountId);
    pending.current = null;
    await refresh();
  }

  if(previewMode) return <aside className="pt-wf-discussion pt-wf-run-panel" aria-label="Workflow execution preview">
    <header><strong>Runs</strong><button type="button" onClick={onClose}>Close</button></header>
    <div className="pt-wf-run-preview"><ShieldCheck size={20}/><div><strong>Live execution is disabled in this preview</strong><p>You can review the editor, add steps, connect paths and adjust settings. Publishing, scheduling, approvals and runtime controls remain disconnected so this preview cannot write to your account or production database.</p></div></div>
  </aside>;

  return <aside className="pt-wf-discussion pt-wf-run-panel" aria-label="Workflow execution">
    <header><strong>{active ? 'Published workflow' : 'Workflow operations'}</strong><button type="button" onClick={onClose}>Close</button></header>
    {error && <p role="alert">{error}</p>}
    <div className="pt-wf-run-actions">
      <button disabled={busy} onClick={() => void action(async () => {
        setReport(undefined);
        setReport(await workflowCommand<Report>(graph.id, 'analyze', {}, undefined, accountId));
      })} title="Check the saved workflow without running it">Analyze</button>
      {!active && canEdit && <button className="pt-wf-primary" disabled={busy} onClick={() => void action(async () => {
        const saved = await save(graph);
        onPublished(saved);
        const result = await workflowCommand<{ graph: WorkflowGraph }>(graph.id, 'publish', { revision: saved.revision }, undefined, accountId);
        onPublished(result.graph);
      })}>Publish</button>}
    </div>
    {report && <div role="status">{report.runnable ? <p>Graph and runtime binding are ready. No steps were executed.</p> :
      <ul>{report.errors.map(message => <li key={message}>{message}</li>)}</ul>}
      <p>{report.history.total} recorded runs · {report.history.byStatus.completed ?? 0} completed · {report.history.byStatus.failed ?? 0} failed</p>
      {report.history.averageCompletedSeconds !== null && <p>Average completed run: {Math.round(report.history.averageCompletedSeconds)} s</p>}
    </div>}
    {isCatchUp && <section className="pt-wf-run-record">
      <strong>Account project access</strong>
      <p>Read the selected project and linked ticket statuses for the brief. No changes or external app access.</p>
      {access?.blockedReason && <p>{access.blockedReason}</p>}
      {access?.canManage&&(access.canGrant||access.trusted)&&<button disabled={busy} onClick={()=>void action(async()=>{
        if(!access.trusted&&!window.confirm('Allow this account’s workflows to read a selected Work project and its linked ticket statuses when an authorized member starts a run?'))return;
        setAccess(await projectAccess(accountId,!access.trusted));
      })}>{access.trusted?'Revoke account access':'Allow project reads'}</button>}
      {access?.canRun&&<label>Work project<select value={projectId} onChange={event=>setProjectId(event.target.value)}>
        <option value="">Select a project</option>{access.projects.map(project=><option key={project.id} value={project.id}>{project.name}</option>)}
      </select></label>}
      {access?.canRun&&!access.projects.length&&<p>No Work projects have verified ownership under this account.</p>}
    </section>}
    {active && <>
      <label>Run inputs (JSON)<textarea spellCheck={false} value={input} onChange={event => setInput(event.target.value)} /></label>
      {Boolean(graph.inputSchema?.properties) && <details><summary>Input schema</summary><pre>{JSON.stringify(graph.inputSchema, null, 2)}</pre></details>}
      <div className="pt-wf-run-actions">
        <button className="pt-wf-primary" disabled={busy||!canRun||(isCatchUp&&(!access?.canRun||!projectId))} onClick={() => void action(() => submit('start'))}>Start</button>
        <label>Run once at your local time<input type="datetime-local" value={at} onChange={event => setAt(event.target.value)} /></label>
        <button disabled={busy||!at||!canRun||(isCatchUp&&(!access?.canRun||!projectId))} onClick={() => void action(() => submit('schedule'))}>Schedule</button>
      </div>
      <div className="pt-wf-run-actions"><strong>Recent runs</strong><button disabled={busy} onClick={() => void action(refresh)}>Refresh</button></div>
      {runs.length === 0 && <p>No runs recorded.</p>}
      {runs.map(run => <section key={run.id} className="pt-wf-run-record">
        <strong>{run.status}</strong>{run.scheduledAt && <time dateTime={run.scheduledAt}>{new Date(run.scheduledAt).toLocaleString()}</time>}
        {run.pendingApproval && <div className="pt-wf-approval">
          <strong>Approval needed · {run.pendingApproval.title}</strong>
          <p>{run.pendingApproval.actionSummary}</p>
          {run.pendingApproval.toolKey && <small>Tool: {run.pendingApproval.toolKey} · Capability: {run.pendingApproval.capabilityKey}{run.pendingApproval.authorizedOperation ? ' · Operation: '+run.pendingApproval.authorizedOperation : ''}</small>}
          {run.pendingApproval.resourceType && <small>Resource: {run.pendingApproval.resourceType}/{run.pendingApproval.resourceId}{run.pendingApproval.resourceRevision ? ' · revision '+run.pendingApproval.resourceRevision : ''}</small>}
          {run.pendingApproval.targetNodeKey && <small>Related action: {run.pendingApproval.targetNodeKey} · {run.pendingApproval.riskLevel||'review'} risk · workflow revision {run.pendingApproval.revision}</small>}
          <small>Expires {new Date(run.pendingApproval.expiresAt).toLocaleString()}</small>
          {canApprove ? <div className="pt-wf-run-actions">
            <button className="pt-wf-primary" disabled={busy} onClick={()=>void action(()=>decideApproval(run,'approved'))}>Approve</button>
            <button disabled={busy} onClick={()=>void action(()=>decideApproval(run,'rejected'))}>Reject</button>
          </div> : <p>Waiting for an account owner or admin to review this request.</p>}
        </div>}
        {run.error && <p>{run.error}</p>}
        {run.steps?.length ? <details className="pt-wf-run-steps"><summary>Execution steps · {run.steps.length}</summary>
          {run.steps.map(step=><article key={step.id} className="pt-wf-run-step">
            <div><strong>{step.nodeKey}</strong><span>{step.kind} · {step.status}</span></div>
            {(step.toolName || step.toolKey || step.capabilityKey || step.authorizedOperation) &&
              <small>{step.toolName || step.toolKey}{step.capabilityKey ? ' · '+step.capabilityKey : ''}{step.authorizedOperation ? ' · '+step.authorizedOperation : ''}</small>}
            {step.resourceType && <small>{step.resourceType}/{step.resourceId}{step.resourceRevision ? ' · revision '+step.resourceRevision : ''}</small>}
            {step.workflowRevision!=null && <small>Workflow revision {step.workflowRevision}</small>}
            {step.durationMs!=null && <small>{(step.durationMs/1000).toFixed(2)}s · attempt {step.attempt}</small>}
            {step.edgeTaken && <small>Continued to {step.edgeTaken}</small>}
            {step.approvalId && <small>Approval {step.approvalId}</small>}
            {step.output && Object.keys(step.output).length>0 && <details><summary>Redacted output</summary><pre>{JSON.stringify(step.output,null,2)}</pre></details>}
            {step.error && Object.keys(step.error).length>0 && <pre>{JSON.stringify(step.error,null,2)}</pre>}
          </article>)}
        </details> : null}
        {run.output && <details><summary>Output</summary><pre>{JSON.stringify(run.output, null, 2)}</pre></details>}
        {canRun && !terminal.has(run.status) && <div className="pt-wf-run-actions">
          {run.status !== 'pausing' && <button disabled={busy || !run.executionStatus} onClick={() => void action(async () => {
            await workflowCommand(graph.id, 'runs/' + run.id + '/' + (run.status === 'paused' ? 'resume' : 'pause'), {}, undefined, accountId);
            await refresh();
          })}>{run.status === 'paused' ? 'Resume' : 'Pause'}</button>}
          <button disabled={busy || !run.executionStatus} onClick={() => void action(async () => {
            await workflowCommand(graph.id, 'runs/' + run.id + '/stop', {}, undefined, accountId);
            await refresh();
          })}>Stop</button>
        </div>}
      </section>)}
    </>}
  </aside>;
}
