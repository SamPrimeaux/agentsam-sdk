import type { AgentSamWidgetProviderData } from '@inneranimalmedia/agentsam-contracts/widgets';

type Row = Record<string, unknown>;
const text = (value: unknown) => (typeof value === 'string' ? value : '');
const rows = (value: unknown): Row[] => (Array.isArray(value) ? value.filter((row): row is Row => !!row && typeof row === 'object' && !Array.isArray(row)) : []);

export function safeProviderWidgetUrl(value: unknown, widgetId: string) {
  try {
    const url = new URL(text(value));
    const allowed = widgetId === 'github-activity' ? url.hostname === 'github.com'
      : widgetId === 'google-drive-recent' ? ['drive.google.com', 'docs.google.com'].includes(url.hostname)
      : false;
    return url.protocol === 'https:' && allowed && !url.username && !url.password && !url.port
      ? url.toString()
      : undefined;
  } catch { return undefined; }
}

const when = (value: unknown) => {
  const time = Date.parse(text(value));
  return Number.isFinite(time) ? new Date(time).toLocaleDateString() : 'Date unavailable';
};

function Notice({ data }: { data: AgentSamWidgetProviderData }) {
  const message = data.status === 'loading' ? 'Loading…'
    : data.message || (data.status === 'not_connected' ? 'Connect this account in Settings to see data here.' : 'Data is unavailable right now.');
  return <p role="status" className="text-xs text-muted-foreground">{message}</p>;
}

function Link({ href, children }: { href?: string; children: string }) {
  return href
    ? <a href={href} target="_blank" rel="noopener noreferrer" className="min-w-0 truncate text-xs font-medium text-foreground underline-offset-2 hover:underline">{children}</a>
    : <span className="min-w-0 truncate text-xs font-medium">{children}</span>;
}

function countLabel(family: Row) {
  if (['needs_scope', 'error', 'unavailable', 'not_connected', 'account_required'].includes(text(family.status))) return '—';
  const value = Number(family.count);
  return Number.isFinite(value) ? String(value) : '—';
}

/** Read-only renderers for provider-backed widgets. The host owns authorization and data. */
export function ProviderWidget({ widgetId, data, compact = false }: { widgetId: string; data: AgentSamWidgetProviderData; compact?: boolean }) {
  if (data.status !== 'ready') return <Notice data={data} />;
  const payload = data.data || {};
  if (widgetId === 'github-activity') {
    const repositories = rows(payload.repositories).slice(0, compact ? 3 : 8);
    if (!repositories.length) return <div className="space-y-2">
      <p className="text-xs text-muted-foreground">No repositories found.</p>
      <p className="text-[9px] text-muted-foreground">{data.accountLabel || 'GitHub account'}</p>
    </div>;
    return <div className="space-y-2">
      <ul className="flex flex-col gap-2" aria-label="Recent repositories">{repositories.map(repository =>
        <li key={text(repository.id) || text(repository.fullName)} className="flex items-center justify-between gap-2">
          <Link href={safeProviderWidgetUrl(repository.htmlUrl, widgetId)}>{text(repository.fullName)}</Link>
          <span className="shrink-0 text-[10px] text-muted-foreground">{repository.private === true ? 'Private · ' : ''}{when(repository.updatedAt)}</span>
        </li>)}</ul>
      <p className="text-[9px] text-muted-foreground">{data.accountLabel || 'GitHub account'} · {Number(payload.totalCount ?? repositories.length)} repositories{payload.hasMore === true ? ' · first 100' : ''}</p>
    </div>;
  }
  if (widgetId === 'google-drive-recent') {
    const files = rows(payload.files).slice(0, compact ? 3 : 8);
    if (!files.length) return <div className="space-y-2">
      <p className="text-xs text-muted-foreground">No recent files.</p>
      <p className="text-[9px] text-muted-foreground">{data.accountLabel || 'Google Drive'} · read-only</p>
    </div>;
    return <div className="space-y-2">
      <ul className="flex flex-col gap-2" aria-label="Recent files">{files.map(file =>
        <li key={text(file.id) || text(file.name)} className="flex items-center justify-between gap-2">
          <Link href={safeProviderWidgetUrl(file.webViewUrl, widgetId)}>{text(file.name)}</Link>
          <span className="shrink-0 text-[10px] text-muted-foreground">{when(file.updatedAt)}</span>
        </li>)}</ul>
      <p className="text-[9px] text-muted-foreground">{data.accountLabel || 'Google Drive'} · read-only · {files.length} shown</p>
    </div>;
  }
  if (widgetId === 'cloudflare-resources') {
    const r2 = payload.r2 && typeof payload.r2 === 'object' ? payload.r2 as Row : {};
    const images = payload.images && typeof payload.images === 'object' ? payload.images as Row : {};
    const stream = payload.stream && typeof payload.stream === 'object' ? payload.stream as Row : {};
    const buckets = rows(r2.buckets).slice(0, compact ? 2 : 5);
    const sections = [['R2 buckets', countLabel(r2)], ['Images', countLabel(images)], ['Stream', countLabel(stream)]];
    return <div className="space-y-3" aria-label="Cloudflare resources">
      <div className="grid grid-cols-3 gap-2">{sections.map(([name, count]) =>
        <div key={name}><div className="font-mono text-xl font-semibold">{count}</div>
          <div className="text-[10px] uppercase text-muted-foreground">{name}</div></div>)}</div>
      {buckets.length ? <ul className="space-y-1">{buckets.map((bucket, index) =>
        <li key={text(bucket.name) || String(index)} className="flex items-center justify-between gap-2 text-xs">
          <span className="min-w-0 truncate font-medium">{text(bucket.name) || 'Unnamed bucket'}</span>
          <span className="shrink-0 text-[10px] text-muted-foreground">{text(bucket.location || bucket.jurisdiction) || 'R2'}</span>
        </li>)}</ul> : <p className="text-xs text-muted-foreground">No R2 buckets were returned for this account.</p>}
      {data.message ? <p className="text-[10px] text-muted-foreground">{data.message}</p> : null}
      <p className="text-[9px] text-muted-foreground">{data.accountLabel || 'Cloudflare account'} · live inventory</p>
    </div>;
  }
  return <Notice data={{ ...data, status: 'unsupported', message: 'No renderer for this widget.' }} />;
}
