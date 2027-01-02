import { useEffect, useState } from 'react';
import { ChevronDown, ChevronRight, CircleCheck, GitBranch, LoaderCircle, MessageSquare, X, Clock } from 'lucide-react';
import { Dialog, DialogContent, DialogTitle, DialogDescription } from '@/components/ui/dialog';
import { IconAction } from '@/components/ui/icon-action';
import { ConversationAttachmentCard } from '@/components/workbench/thread';
import type { Chat, ChatMessage } from '@inneranimalmedia/agentsam-local-shared';
import type { ChatAttachmentReference } from '@/lib/content/chat-images';

type Turn = { request: ChatMessage; responses: ChatMessage[] };
type Run = { id: string; conversationId?: string; parentRunId?: string; status: string; modelKey?: string; createdAt?: number; startedAt?: number; completedAt?: number; toolCallCount?: number };
type RunEvent = { id: string; seq: number; eventType: string; label: string; phase?: string; createdAt?: number; source?: { name?: string; kind?: string } };
type Selection = { kind: 'turn' | 'run'; id: string };

export function threadTurns(messages: ChatMessage[]): Turn[] {
  const turns: Turn[] = [];
  for (const message of messages) {
    if (message.id === 'welcome-msg') continue;
    if (message.role === 'user') turns.push({ request: message, responses: [] });
    else if (turns.length) turns[turns.length - 1].responses.push(message);
  }
  return turns.reverse();
}

const time = (value?: number) => value ? new Date(value).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' }) : '';
const dateLabel = (value?: number) => {
  if (!value) return 'Earlier';
  const date = new Date(value);
  const now = new Date();
  const yesterday = new Date(now);
  yesterday.setDate(now.getDate() - 1);
  return date.toDateString() === now.toDateString() ? 'Today' : date.toDateString() === yesterday.toDateString() ? 'Yesterday' : date.toLocaleDateString([], { month: 'short', day: 'numeric', year: date.getFullYear() === now.getFullYear() ? undefined : 'numeric' });
};
const summary = (value: string, limit = 150) => value.replace(/\s+/g, ' ').trim().slice(0, limit);
const statusLabel = (status: string) => status.replaceAll('_', ' ').replace(/^./, c => c.toUpperCase());
const api = '/api/agent-control/v1/runs';

async function read<T>(url: string, signal: AbortSignal): Promise<T> {
  const response = await fetch(url, { credentials: 'same-origin', cache: 'no-store', signal });
  if (!response.ok) throw new Error('Execution history unavailable (' + response.status + ')');
  return response.json() as Promise<T>;
}

export function CompanionActivity({ chat, working }: { chat: Chat; working: boolean }) {
  const turns = threadTurns(chat.messages);
  const [selection, setSelection] = useState<Selection | null>(null);
  const [runs, setRuns] = useState<Run[] | null>(null);
  const [runsError, setRunsError] = useState(false);
  const [revision, setRevision] = useState(0);
  const [events, setEvents] = useState<RunEvent[] | null>(null);
  const [eventError, setEventError] = useState(false);
  const [eventRevision, setEventRevision] = useState(0);

  // The existing bounded account history endpoint has no context-only query.
  // Never display another thread's runs; no timestamp/name-based associations.
  useEffect(() => {
    const abort = new AbortController();
    setRunsError(false);
    read<{ runs: Run[] }>(api + '?view=recent&limit=100', abort.signal)
      .then(body => {
        if (!Array.isArray(body.runs)) throw new Error('Invalid run history');
        if (!abort.signal.aborted) setRuns(body.runs.filter(run => run.conversationId === chat.id));
      }).catch(() => { if (!abort.signal.aborted) setRunsError(true); });
    return () => abort.abort();
  }, [chat.id, working, revision]);

  const turn = selection?.kind === 'turn' ? turns.find(item => item.request.id === selection.id) : undefined;
  const run = selection?.kind === 'run' ? runs?.find(item => item.id === selection.id && item.conversationId === chat.id) : undefined;
  const runId = run?.id;
  useEffect(() => {
    const abort = new AbortController();
    setEvents(null);
    setEventError(false);
    if (!runId) return;
    read<RunEvent[]>(api + '/' + encodeURIComponent(runId) + '/events?limit=200', abort.signal)
      .then(body => {
        if (!Array.isArray(body)) throw new Error('Invalid event history');
        if (!abort.signal.aborted) setEvents(body);
      }).catch(() => { if (!abort.signal.aborted) setEventError(true); });
    return () => abort.abort();
  }, [runId, eventRevision]);

  const groups = new Map<string, Array<{ kind: 'turn'; turn: Turn; at: number } | { kind: 'run'; run: Run; at: number }>>();
  const entries = [
    ...turns.map(turn => ({ kind: 'turn' as const, turn, at: turn.request.createdAt })),
    ...(runs || []).map(run => ({ kind: 'run' as const, run, at: run.createdAt || run.startedAt || 0 })),
  ].sort((a, b) => b.at - a.at);
  for (const entry of entries) {
    const day = dateLabel(entry.at);
    groups.set(day, [...(groups.get(day) || []), entry]);
  }
  const turnTitle = (item: Turn) => summary(item.request.content, 90) || 'Attachment request';
  const attachmentList = (item: Turn) => {
    const attachments = new Map<string, ChatAttachmentReference>();
    for (const message of [item.request, ...item.responses]) {
      if (Array.isArray(message.metadata?.attachments)) {
        for (const file of message.metadata.attachments as ChatAttachmentReference[]) if (file?.id) attachments.set(file.id, file);
      }
    }
    return [...attachments.values()];
  };
  return <section className="companion-log companion-activity" aria-label="Conversation activity">
    <div className="companion-panel-heading"><h3>Activity</h3><IconAction type="button" variant="ghost" size="icon-sm" onClick={() => setRevision(n => n + 1)} label="Refresh run history"><Clock size={15}/></IconAction></div>
    {!entries.length && <p>No activity in this conversation yet.</p>}
    {runs === null && !runsError && <p role="status">Loading recent runs…</p>}
    {runsError && <p role="status">Run history unavailable. Conversation messages are still available. <button onClick={() => setRevision(n => n + 1)} className="underline">Retry</button></p>}
    {Array.from(groups, ([day, items]) => <details key={day} className="companion-activity-day" open>
      <summary>{day}<ChevronDown size={15} aria-hidden="true"/></summary>
      {items.map(item => {
        const isTurn = item.kind === 'turn';
        const title = isTurn ? turnTitle(item.turn) : 'Agent run' + (item.run.modelKey ? ' · ' + item.run.modelKey : '');
        const response = isTurn ? [...item.turn.responses].reverse().find(message => message.role === 'assistant' && message.content.trim()) : undefined;
        const isWorking = isTurn && working && item.turn.request.id === turns[0]?.request.id;
        const state = isTurn ? isWorking ? 'Working' : response ? 'Response recorded' : 'Request recorded' : statusLabel(item.run.status);
        const id = isTurn ? item.turn.request.id : item.run.id;
        const Icon = isWorking ? LoaderCircle : isTurn && response || !isTurn && item.run.status === 'completed' ? CircleCheck : isTurn ? MessageSquare : GitBranch;
        return <button type="button" className="companion-activity-row" key={item.kind + ':' + id} onClick={() => setSelection({ kind: item.kind, id })}>
          <span className="companion-activity-icon"><Icon size={17} className={isWorking ? 'motion-safe:animate-spin' : undefined}/></span>
          <span className="companion-activity-text"><strong>{title}</strong>{response && <span>{summary(response.content)}</span>}<small>{state}{item.at ? ' · ' + time(item.at) : ''}</small></span>
          <ChevronRight size={15} className="companion-activity-chevron" aria-hidden="true"/>
        </button>;
      })}
    </details>)}
    {runs !== null && !runsError && !runs.length && entries.length > 0 && <p className="companion-activity-note">No matching execution records in recent run history.</p>}
    <Dialog open={Boolean(turn || run)} onOpenChange={open => { if (!open) setSelection(null); }}>
      {(turn || run) && <DialogContent className="companion-inspector">
        <div className="companion-mail-dialog-head"><div><DialogTitle>{turn ? turnTitle(turn) : 'Agent run'}</DialogTitle><DialogDescription>{turn ? 'Conversation record' : statusLabel(run!.status) + (run!.modelKey ? ' · ' + run!.modelKey : '')}</DialogDescription></div><IconAction type="button" variant="ghost" size="icon-sm" className="companion-mail-close" label="Close activity" onClick={() => setSelection(null)}><X size={18}/></IconAction></div>
        {turn && <div className="companion-inspector-layout">
          <aside className="companion-timeline" aria-label="Recorded conversation steps">
            <div><span className="companion-activity-icon"><MessageSquare size={15}/></span><span>Request received<small>{time(turn.request.createdAt)}</small></span></div>
            {turn.responses.map(message => <div key={message.id}><span className="companion-activity-icon"><MessageSquare size={15}/></span><span>{message.role === 'assistant' ? 'Agent response' : 'Conversation update'}<small>{time(message.createdAt)}</small></span></div>)}
          </aside>
          <div className="companion-inspector-body">
            <h3>Request</h3><p>{turn.request.content || 'Attachment request'}</p>
            {turn.responses.filter(message => message.content.trim()).map(message => <article key={message.id}><h3>{message.role === 'assistant' ? 'Agent response' : 'Conversation update'}</h3><p>{message.content}</p></article>)}
            {attachmentList(turn).length > 0 && <><h3>Attachments</h3>{attachmentList(turn).map(file => <ConversationAttachmentCard key={file.id} refInfo={file} chatId={chat.id}/>)}</>}
            <small>Detailed execution steps appear in linked agent run records when available.</small>
          </div>
        </div>}
        {run && <div className="companion-inspector-layout">
          <aside className="companion-timeline" aria-label="Recorded execution steps">
            {events?.map(event => <div key={event.id || event.seq}><span className="companion-activity-icon"><Clock size={15}/></span><span>{event.label || statusLabel(event.eventType)}<small>{event.source?.name || event.phase || event.eventType} · {time(event.createdAt)}</small></span></div>)}
            {events === null && !eventError && <p role="status">Loading run steps…</p>}
            {eventError && <p role="alert">Could not load steps. <button className="underline" onClick={() => setEventRevision(n => n + 1)}>Retry</button></p>}
            {events?.length === 0 && <p>No execution steps recorded.</p>}
            {events && events.length >= 200 && <small>Showing first 200 recorded events.</small>}
          </aside>
          <div className="companion-inspector-body"><h3>Run details</h3><dl className="companion-inspector-fields"><dt>Status</dt><dd>{statusLabel(run.status)}</dd>{run.modelKey && <><dt>Model</dt><dd>{run.modelKey}</dd></>}{run.startedAt && <><dt>Started</dt><dd>{new Date(run.startedAt).toLocaleString()}</dd></>}{run.completedAt && <><dt>Finished</dt><dd>{new Date(run.completedAt).toLocaleString()}</dd></>}{run.toolCallCount !== undefined && <><dt>Tool calls</dt><dd>{run.toolCallCount}</dd></>}<dt>Run</dt><dd>{run.id}</dd></dl><button type="button" onClick={() => { setEventRevision(n => n + 1); setRevision(n => n + 1); }} className="companion-settings-link">Refresh run</button></div>
        </div>}
      </DialogContent>}
    </Dialog>
  </section>;
}
