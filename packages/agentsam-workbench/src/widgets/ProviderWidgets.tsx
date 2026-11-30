import type { AgentSamWidgetProviderData } from '@inneranimalmedia/agentsam-contracts/widgets';

type Row = Record<string, unknown>;
const text = (value: unknown) => (typeof value === 'string' ? value : '');
const rows = (value: unknown): Row[] => (Array.isArray(value) ? value.filter((row): row is Row => !!row && typeof row === 'object') : []);
const safeUrl = (value: unknown) => {
  try { const url = new URL(text(value)); return url.protocol === 'https:' ? url.toString() : undefined; } catch { return undefined; }
};
const when = (value: unknown) => {
  const time = Date.parse(text(value));
  return Number.isFinite(time) ? new Date(time).toLocaleDateString() : '';
};

function Notice({ data }: { data: AgentSamWidgetProviderData }) {
  const message = data.status === 'loading' ? 'Loading…'
    : data.status === 'not_connected' ? 'Connect this account in Settings to see data here.'
    : data.message || 'Data is unavailable right now.';
  return <p role="status" className="text-xs text-muted-foreground">{message}</p>;
}

function Link({ href, children }: { href?: string; children: string }) {
  return href
    ? <a href={href} target="_blank" rel="noreferrer" className="min-w-0 truncate text-xs font-medium text-foreground underline-offset-2 hover:underline">{children}</a>
    : <span className="min-w-0 truncate text-xs font-medium">{children}</span>;
}

/** Read-only renderers for provider-backed widgets. The host owns authorization and data. */
export function ProviderWidget({ widgetId, data, compact = false }: { widgetId: string; data: AgentSamWidgetProviderData; compact?: boolean }) {
  if (data.status !== 'ready') return <Notice data={data} />;
  const payload = data.data || {};
  if (widgetId === 'github-activity') {
    const repositories = rows(payload.repositories).slice(0, compact ? 3 : 8);
    if (!repositories.length) return <p className="text-xs text-muted-foreground">No repositories found.</p>;
    return <ul className="flex flex-col gap-2" aria-label="Recent repositories">{repositories.map(repository =>
      <li key={text(repository.id) || text(repository.fullName)} className="flex items-center justify-between gap-2">
        <Link href={safeUrl(repository.htmlUrl)}>{text(repository.fullName)}</Link>
        <span className="shrink-0 text-[10px] text-muted-foreground">{repository.private === true ? 'Private · ' : ''}{when(repository.updatedAt)}</span>
      </li>)}</ul>;
  }
  if (widgetId === 'google-drive-recent') {
    const files = rows(payload.files).slice(0, compact ? 3 : 8);
    if (!files.length) return <p className="text-xs text-muted-foreground">No recent files.</p>;
    return <ul className="flex flex-col gap-2" aria-label="Recent files">{files.map(file =>
      <li key={text(file.id) || text(file.name)} className="flex items-center justify-between gap-2">
        <Link href={safeUrl(file.webViewUrl)}>{text(file.name)}</Link>
        <span className="shrink-0 text-[10px] text-muted-foreground">{when(file.updatedAt)}</span>
      </li>)}</ul>;
  }
  if (widgetId === 'cloudflare-resources') {
    const sections = Object.entries(payload).filter(([, value]) => value && typeof value === 'object' && typeof (value as Row).count === 'number');
    if (!sections.length) return <p className="text-xs text-muted-foreground">No resources found.</p>;
    return <div className="grid grid-cols-2 gap-2" aria-label="Cloudflare resources">{sections.map(([name, value]) =>
      <div key={name}><div className="font-mono text-xl font-semibold">{String((value as Row).count)}</div>
        <div className="text-[10px] uppercase text-muted-foreground">{name.replace(/_/g, ' ')}</div></div>)}</div>;
  }
  return <Notice data={{ ...data, status: 'unsupported', message: 'No renderer for this widget.' }} />;
}
