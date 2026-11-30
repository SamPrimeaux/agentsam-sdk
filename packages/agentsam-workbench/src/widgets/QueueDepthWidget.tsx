import { useEffect, useState } from 'react';
import type { AgentSamWidgetProviderData } from '@inneranimalmedia/agentsam-contracts/widgets';

type Queue = {
  queue_id: string;
  queue_name: string;
  environment: string | null;
  owner_app: string | null;
  delivery_status: string;
  producers_total_count: number | null;
  consumers_total_count: number | null;
  metrics: {
    state: string;
    backlog_count: number | null;
    backlog_bytes: number | null;
    oldest_message_timestamp_ms: number | null;
  };
};
type HistoryPoint = { at: string | null; backlog_count: number | null };
type Snapshot = {
  ok: boolean; collected_at: string; queues: Queue[];
  history?: { state: string; points: HistoryPoint[] };
};

function ageOf(timestamp: number | null | undefined) {
  if (!timestamp || timestamp < 0) return 'Unknown';
  const age = Math.max(0, Date.now() - timestamp);
  return age < 60_000 ? '<1m' : age < 3_600_000
    ? `${Math.floor(age / 60_000)}m` : `${Math.floor(age / 3_600_000)}h`;
}
function errorMessage(code: string | null) {
  switch (code) {
    case 'cloudflare_oauth_required': return 'Connect Cloudflare in Settings → Integrations to view your queues.';
    case 'cloudflare_reconnect_required': return 'Reconnect Cloudflare in Settings → Integrations.';
    case 'cloudflare_account_selection_required': return 'Choose a Cloudflare account in Settings → Integrations.';
    case 'cloudflare_permission_denied': return 'Your Cloudflare connection needs permission to read Queues.';
    case 'cloudflare_queue_capability_unavailable': return 'Queue access is not enabled for this Cloudflare connection.';
    default: return 'Cloudflare queue data is temporarily unavailable.';
  }
}

export function QueueDepthWidget({ compact = false, interactive = true, data, onLoadHistory }: {
  compact?: boolean; interactive?: boolean;
  /** Host-resolved data; when set the widget does not fetch. */
  data?: AgentSamWidgetProviderData;
  onLoadHistory?: (queueId: string) => Promise<AgentSamWidgetProviderData>;
}) {
  const [snapshot, setSnapshot] = useState<Snapshot | null>(null);
  const [selectedId, setSelectedId] = useState('');
  const [state, setState] = useState<'loading' | 'ready' | 'unavailable'>('loading');
  const [errorCode,setErrorCode] = useState<string | null>(null);
  const [showHistory, setShowHistory] = useState(false);
  const [history, setHistory] = useState<Snapshot['history']>(undefined);

  useEffect(() => {
    if (data) return;
    const controller = new AbortController();
    const load = async () => {
      try {
        const response = await fetch('/api/queues/observability', {
          credentials: 'same-origin', cache: 'no-store', signal: controller.signal,
        });
        const payload = await response.json().catch(() => null);
        if (!response.ok) throw new Error(typeof payload?.error === 'string' ? payload.error : 'inventory_unavailable');
        const next: Snapshot = payload;
        if (!next.ok || !Array.isArray(next.queues)) throw new Error('invalid_inventory');
        setSnapshot(next);
        setErrorCode(null);
        setSelectedId(previous => next.queues.some(queue => queue.queue_id === previous)
          ? previous : next.queues[0]?.queue_id || '');
        setState('ready');
      } catch (cause) {
        if (!controller.signal.aborted) {
          setErrorCode(cause instanceof Error ? cause.message : 'inventory_unavailable');
          setState('unavailable');
        }
      }
    };
    void load();
    const polling = setInterval(() => void load(), 30_000);
    return () => { controller.abort(); clearInterval(polling); };
  }, [data]);

  useEffect(() => {
    if (!data) return;
    if (data.status !== 'ready' || !Array.isArray((data.data as { queues?: unknown })?.queues)) {
      setErrorCode(data.status === 'not_connected' ? 'cloudflare_oauth_required' : null);
      setSnapshot(null); setState(data.status === 'loading' ? 'loading' : 'unavailable'); return;
    }
    const next = { ok: true, collected_at: String((data.data as { collected_at?: unknown }).collected_at || data.updatedAt || new Date().toISOString()),
      queues: (data.data as { queues: Queue[] }).queues } as Snapshot;
    setSnapshot(next); setErrorCode(null);
    setSelectedId(previous => next.queues.some(queue => queue.queue_id === previous) ? previous : next.queues[0]?.queue_id || '');
    setState('ready');
  }, [data]);

  useEffect(() => {
    if (!showHistory || !selectedId) { setHistory(undefined); return; }
    const controller = new AbortController();
    setHistory(undefined);
    if (data) {
      if (!onLoadHistory) { setHistory({ state: 'unavailable', points: [] }); return; }
      void onLoadHistory(selectedId).then(result => {
        if (!controller.signal.aborted) setHistory((result.data as { history?: Snapshot['history'] } | undefined)?.history || { state: 'unavailable', points: [] });
      }).catch(() => { if (!controller.signal.aborted) setHistory({ state: 'unavailable', points: [] }); });
      return () => controller.abort();
    }
    void (async () => {
      try {
        const response = await fetch(
          `/api/queues/observability?history=24h&queue_id=${encodeURIComponent(selectedId)}`,
          { credentials: 'same-origin', cache: 'no-store', signal: controller.signal },
        );
        if (!response.ok) throw new Error('history_unavailable');
        const next: Snapshot = await response.json();
        if (!controller.signal.aborted) setHistory(next.history || { state: 'unavailable', points: [] });
      } catch {
        if (!controller.signal.aborted) setHistory({ state: 'unavailable', points: [] });
      }
    })();
    return () => controller.abort();
  }, [showHistory, selectedId, data, onLoadHistory]);

  if (state === 'loading') return <p role="status" className="text-xs text-muted-foreground">Loading Cloudflare Queues…</p>;
  if (state === 'unavailable' || !snapshot)
    return <p role="status" className="text-xs text-muted-foreground">{errorMessage(errorCode)}</p>;
  if (snapshot.queues.length === 0)
    return <p role="status" className="text-xs text-muted-foreground">No queues found for this Cloudflare account.</p>;

  const selected = snapshot.queues.find(queue => queue.queue_id === selectedId) || snapshot.queues[0];
  const metrics = selected.metrics;
  const count = metrics.state === 'ready' ? metrics.backlog_count : null;
  const points = history?.points || [];
  const max = Math.max(1, ...points.map(p => p.backlog_count ?? 0));
  return <section className="flex min-w-0 flex-col gap-3 text-foreground" aria-label="Cloudflare queue depth">
    <div className="flex items-center justify-between gap-2">
      {interactive ? <select aria-label="Physical queue" className="min-w-0 max-w-full rounded-md border border-border bg-background px-2 py-1 text-xs"
        value={selected.queue_id} onChange={event => { setSelectedId(event.target.value); setShowHistory(false); }}>
        {snapshot.queues.map(queue => <option key={queue.queue_id} value={queue.queue_id}>{queue.queue_name}</option>)}
      </select> : <span className="min-w-0 truncate text-xs font-medium">{selected.queue_name}</span>}
      <span className="shrink-0 text-[10px] text-muted-foreground">Cloudflare · live</span>
    </div>
    <div className="grid grid-cols-3 gap-2">
      <div><div className="font-mono text-xl font-semibold">{count ?? '—'}</div><div className="text-[10px] text-muted-foreground">Backlog</div></div>
      <div><div className="font-mono text-xl font-semibold">{metrics.state === 'ready' ? ageOf(metrics.oldest_message_timestamp_ms) : '—'}</div><div className="text-[10px] text-muted-foreground">Oldest age</div></div>
      <div><div className="font-mono text-xl font-semibold">{metrics.state === 'ready' && metrics.backlog_bytes != null ? metrics.backlog_bytes.toLocaleString() : '—'}</div><div className="text-[10px] text-muted-foreground">Bytes</div></div>
    </div>
    <div className="flex flex-wrap items-center justify-between gap-2 text-[10px] text-muted-foreground">
      <span>{selected.delivery_status} · {selected.producers_total_count ?? '—'} producers · {selected.consumers_total_count ?? '—'} consumers</span>
      {interactive && <button type="button" className="rounded border border-border px-2 py-1 text-foreground" onClick={() => setShowHistory(previous => !previous)}
        aria-expanded={showHistory}>{showHistory ? 'Hide history' : '24h history'}</button>}
    </div>
    {showHistory && <div className="space-y-1" aria-label="Backlog over the last 24 hours">
      {history?.state === 'unavailable' ? <p className="text-xs text-muted-foreground">Historical analytics unavailable.</p>
        : history?.state === 'ready' ? points.length ? <div className="flex h-12 items-end gap-px" role="img" aria-label="Hourly average backlog">
          {points.map((point, index) => <div key={point.at || index} className="min-w-0 flex-1 rounded-t-sm bg-primary/75 h-[var(--queue-height)]"
            title={`${point.at || 'Unknown'}: ${point.backlog_count ?? 'unavailable'} messages`}
            style={{ '--queue-height': `${Math.max(2, ((point.backlog_count ?? 0) / max) * 100)}%` } as import('react').CSSProperties}/>)}
        </div> : <p className="text-xs text-muted-foreground">No historical samples for this period.</p>
        : <p className="text-xs text-muted-foreground">Loading history…</p>}
    </div>}
    {!compact && <p className="text-[10px] text-muted-foreground">Last checked {new Date(snapshot.collected_at).toLocaleTimeString()}. Cloudflare backlog is not AgentSam job status.</p>}
    {metrics.state !== 'ready' && <p className="text-xs text-muted-foreground">Current backlog metrics unavailable.</p>}
  </section>;
}
