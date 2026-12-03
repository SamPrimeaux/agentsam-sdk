import { useCallback, useEffect, useRef, useState } from 'react';
import type { WorkflowGraph } from '@inneranimalmedia/agentsam-workbench/workflows';

type Run = { id: string; status: string; executionStatus?: string; scheduledAt?: string; output?: object; error?: string };
type Report = { runnable: boolean; errors: string[]; history: { total: number; byStatus: Record<string, number>; averageCompletedSeconds: number | null } };
const terminal = new Set(['completed', 'failed', 'cancelled', 'timed_out']);

export async function workflowCommand<T>(id: string, path: string, body?: object, key?: string): Promise<T> {
  const response = await fetch('/api/work/workflows/' + encodeURIComponent(id) + '/' + path, {
    ...(body !== undefined ? { method: 'POST', body: JSON.stringify(body), headers: {
      'content-type': 'application/json', ...(key ? { 'idempotency-key': key } : {}),
    } } : {}),
    cache: 'no-store',
  });
  const value = await response.json().catch(() => null);
  if (!response.ok || !value?.ok) throw new Error([value?.error || 'The workflow runtime is unavailable.', ...(value?.errors || [])].join(' '));
  return value as T;
}

export function WorkflowRunPanel({ graph, save, onPublished, onClose }: {
  graph: WorkflowGraph; save: (graph: WorkflowGraph) => Promise<WorkflowGraph>;
  onPublished: (graph: WorkflowGraph) => void; onClose: () => void;
}) {
  const [runs, setRuns] = useState<Run[]>([]);
  const [report, setReport] = useState<Report>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [input, setInput] = useState('{}');
  const [at, setAt] = useState('');
  const pending = useRef<{ signature: string; key: string } | null>(null);
  const active = graph.lifecycle === 'active';
  const refresh = useCallback(async () => {
    const data = await workflowCommand<{ runs: Run[] }>(graph.id, 'runs');
    setRuns(data.runs);
  }, [graph.id]);

  const inProgress = runs.some(run => !terminal.has(run.status) && run.status !== 'paused');
  useEffect(() => {
    if (!active) return;
    let present = true;
    const read = () => refresh().catch((cause: Error) => { if (present) setError(cause.message); });
    void read();
    const timer = inProgress ? window.setInterval(() => void read(), 4000) : undefined;
    return () => { present = false; window.clearInterval(timer); };
  }, [active, inProgress, refresh]);

  async function action(fn: () => Promise<void>) {
    if (busy) return;
    setBusy(true); setError('');
    try { await fn(); } catch (cause) { setError((cause as Error).message); } finally { setBusy(false); }
  }
  async function submit(verb: 'start' | 'schedule') {
    const value: unknown = JSON.parse(input);
    if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('Inputs must be a JSON object.');
    const date = new Date(at);
    if (verb === 'schedule' && !Number.isFinite(date.getTime())) throw new Error('Choose a date and time.');
    const body = verb === 'schedule' ? { input: value, at: date.toISOString() } : { input: value };
    const signature = JSON.stringify([verb, body]);
    const key = pending.current?.signature === signature ? pending.current.key : crypto.randomUUID();
    pending.current = { signature, key };
    await workflowCommand(graph.id, verb, body, key);
    pending.current = null;
    await refresh();
  }

  return <aside className="pt-wf-discussion pt-wf-run-panel" aria-label="Workflow execution">
    <header><strong>{active ? 'Published workflow' : 'Workflow operations'}</strong><button type="button" onClick={onClose}>Close</button></header>
    {error && <p role="alert">{error}</p>}
    <div className="pt-wf-run-actions">
      <button disabled={busy} onClick={() => void action(async () => {
        setReport(undefined);
        setReport(await workflowCommand<Report>(graph.id, 'analyze', {}));
      })} title="Check the saved workflow without running it">Analyze</button>
      {!active && <button className="pt-wf-primary" disabled={busy} onClick={() => void action(async () => {
        const saved = await save(graph);
        onPublished(saved);
        const result = await workflowCommand<{ graph: WorkflowGraph }>(graph.id, 'publish', { revision: saved.revision });
        onPublished(result.graph);
      })}>Publish</button>}
    </div>
    {report && <div role="status">{report.runnable ? <p>Graph and runtime binding are ready. No steps were executed.</p> :
      <ul>{report.errors.map(message => <li key={message}>{message}</li>)}</ul>}
      <p>{report.history.total} recorded runs · {report.history.byStatus.completed ?? 0} completed · {report.history.byStatus.failed ?? 0} failed</p>
      {report.history.averageCompletedSeconds !== null && <p>Average completed run: {Math.round(report.history.averageCompletedSeconds)} s</p>}
    </div>}
    {active && <>
      <label>Run inputs (JSON)<textarea spellCheck={false} value={input} onChange={event => setInput(event.target.value)} /></label>
      {Boolean(graph.inputSchema?.properties) && <details><summary>Input schema</summary><pre>{JSON.stringify(graph.inputSchema, null, 2)}</pre></details>}
      <div className="pt-wf-run-actions">
        <button className="pt-wf-primary" disabled={busy} onClick={() => void action(() => submit('start'))}>Start</button>
        <label>Run once at your local time<input type="datetime-local" value={at} onChange={event => setAt(event.target.value)} /></label>
        <button disabled={busy || !at} onClick={() => void action(() => submit('schedule'))}>Schedule</button>
      </div>
      <div className="pt-wf-run-actions"><strong>Recent runs</strong><button disabled={busy} onClick={() => void action(refresh)}>Refresh</button></div>
      {runs.length === 0 && <p>No runs recorded.</p>}
      {runs.map(run => <section key={run.id} className="pt-wf-run-record">
        <strong>{run.status}</strong>{run.scheduledAt && <time dateTime={run.scheduledAt}>{new Date(run.scheduledAt).toLocaleString()}</time>}
        {run.error && <p>{run.error}</p>}
        {run.output && <details><summary>Output</summary><pre>{JSON.stringify(run.output, null, 2)}</pre></details>}
        {!terminal.has(run.status) && <div className="pt-wf-run-actions">
          {run.status !== 'pausing' && <button disabled={busy || !run.executionStatus} onClick={() => void action(async () => {
            await workflowCommand(graph.id, 'runs/' + run.id + '/' + (run.status === 'paused' ? 'resume' : 'pause'), {});
            await refresh();
          })}>{run.status === 'paused' ? 'Resume' : 'Pause'}</button>}
          <button disabled={busy || !run.executionStatus} onClick={() => void action(async () => {
            await workflowCommand(graph.id, 'runs/' + run.id + '/stop', {});
            await refresh();
          })}>Stop</button>
        </div>}
      </section>)}
    </>}
  </aside>;
}
