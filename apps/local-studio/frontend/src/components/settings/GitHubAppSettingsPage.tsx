import { useCallback, useEffect, useState } from 'react';
import {
  Activity, AlertCircle, CheckCircle2, ExternalLink, Github,
  RefreshCw, RotateCw, ShieldCheck, Webhook,
} from 'lucide-react';

type PermissionLevel = 'read' | 'write' | 'none' | string;
type GitHubInstallation = {
  id: number;
  appId: number;
  accountId: number;
  accountLogin: string;
  accountType: string;
  repositorySelection: string;
  status: string;
  suspendedAt: string | null;
  permissions: Record<string, PermissionLevel>;
  permissionsStatus: string;
  repositoryCount: number | null;
  repositoriesComplete: boolean;
  repositoriesSyncStatus: string;
  repositoriesErrorCode: string | null;
  lastSyncedAt: number | null;
  lastEventAt: number | null;
};
type GitHubDelivery = {
  id: string;
  deliveryId: string;
  eventType: string;
  action: string | null;
  repository: string | null;
  installationId: number | null;
  status: string;
  accountMapped: boolean;
  signatureValid: boolean;
  attemptCount: number;
  errorCode: string | null;
  errorMessage: string | null;
  recoveredFromUnassigned: boolean;
  receivedAt: number | null;
  processedAt: number | null;
  redeliverable: boolean;
};
type GitHubAppSnapshot = {
  ok: boolean;
  app: null | {
    id: number;
    name: string;
    slug: string;
    htmlUrl: string;
    owner: string;
    permissions: Record<string, PermissionLevel>;
    events: string[];
    webhook: { active: boolean | null; url: string | null; events: string[] };
  };
  appError: string | null;
  connection: null | {
    pluginInstallationId: string;
    setupStatus: string;
    healthStatus: string;
    lastHealthAt: number | null;
    lastHealthyAt: number | null;
    lastErrorCode: string | null;
    lastErrorMessage: string | null;
  };
  connectionError?: string | null;
  installations: GitHubInstallation[];
  webhook: null | {
    id: string;
    hookId: string;
    appId: string;
    endpointUrl: string;
    status: string;
    events: string[];
    lastVerifiedAt: number | null;
    lastEventAt: number | null;
    lastErrorCode: string | null;
    lastErrorMessage: string | null;
    verification: string | null;
    secretConfigured: boolean;
  };
  webhookRegistrationError: string | null;
  deliveriesError?: string | null;
  deliveries: {
    windowDays: number;
    accountMapped: { total: number; received: number; processed: number; failed: number; ignored: number };
    unassigned: { total: number; received: number; processed: number; failed: number; ignored: number };
    recent: GitHubDelivery[];
  } | null;
  sync?: {
    ok: boolean;
    healthStatus: string;
    installationCount: number;
    activeInstallationCount: number;
    installationStatus: 'not_installed' | 'unavailable' | 'verified' | 'repository_scope_incomplete';
    repositorySyncComplete: boolean;
    repositoryErrors: { installationId: number; code: string }[];
  };
};

const API = '/api/settings/github-app';
function dateTime(value: number | null | undefined) {
  return value ? new Date(value * 1000).toLocaleString() : 'Not recorded';
}
function accessLabel(value: string) {
  return value === 'write' ? 'Write' : value === 'read' ? 'Read' : value || 'Not granted';
}
function statusTone(value: string) {
  if (['active', 'healthy', 'processed', 'connected'].includes(value)) return 'border-emerald-500/30 bg-emerald-500/10 text-emerald-500';
  if (['failed', 'degraded', 'suspended'].includes(value)) return 'border-rose-500/30 bg-rose-500/10 text-rose-400';
  if (['ignored', 'not_visible', 'pending', 'received', 'observed'].includes(value)) return 'border-amber-500/30 bg-amber-500/10 text-amber-500';
  return 'border-border bg-muted/30 text-muted-foreground';
}
function StatusPill({ value, label }: { value: string; label?: string }) {
  return <span className={`inline-flex items-center rounded-full border px-2.5 py-1 text-[10px] font-medium capitalize ${statusTone(value)}`}>{label || value.replaceAll('_', ' ')}</span>;
}
async function request<T>(path: string, method: 'GET' | 'POST' = 'GET', body: Record<string, unknown> = {}): Promise<T> {
  const response = await fetch(path, {
    method,
    credentials: 'same-origin',
    cache: 'no-store',
    headers: method === 'POST' ? { 'content-type': 'application/json' } : undefined,
    body: method === 'POST' ? JSON.stringify(body) : undefined,
  });
  const payload = await response.json().catch(() => ({}));
  if (!response.ok || payload?.ok !== true) throw new Error(String(payload?.error || `Request failed (${response.status})`));
  return payload as T;
}

export function GitHubAppSettingsPage({ embedded = false, connectionId, onUpdated }: { embedded?: boolean; connectionId?: string | null; onUpdated?: () => Promise<void> } = {}) {
  const [snapshot, setSnapshot] = useState<GitHubAppSnapshot | null>(null);
  const [loading, setLoading] = useState(true);
  const [syncing, setSyncing] = useState(false);
  const [installing, setInstalling] = useState(false);
  const [redelivering, setRedelivering] = useState<string | null>(null);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');

  const load = useCallback(async () => {
    setLoading(true);
    setError('');
    try {
      const result = await request<GitHubAppSnapshot>(API);
      setSnapshot(result);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'github_app_settings_unavailable');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => { void load(); }, [load]);

  const install = useCallback(async () => {
    setInstalling(true);
    setError('');
    try {
      const result = await request<{ok: true; authorize_url: string}>('/api/work/connect/github/start', 'POST', {
        github_app_install: true,
        connection_id: connectionId || undefined,
        return_to: '/admin/settings/customize?view=plugins&plugin=github',
      });
      const target = new URL(result.authorize_url);
      if (target.origin !== 'https://github.com' || !/^\/apps\/[a-z0-9-]+\/installations\/new$/.test(target.pathname)
        || !target.searchParams.get('state')) throw new Error('github_app_installation_authorization_invalid');
      window.location.assign(target.href);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'github_app_installation_start_unavailable');
      setInstalling(false);
    }
  }, [connectionId]);

  const sync = useCallback(async () => {
    setSyncing(true);
    setError('');
    setNotice('');
    try {
      const result = await request<GitHubAppSnapshot>(`${API}/sync`, 'POST');
      setSnapshot(result);
      await onUpdated?.().catch(() => undefined);
      if (result.sync?.installationStatus === 'verified' && result.sync.activeInstallationCount > 0) {
        setNotice(`Synchronized ${result.sync.activeInstallationCount} active installation(s) and their repository grants.`);
      } else if (result.sync?.installationStatus === 'not_installed') {
        setError('No installation of this GitHub App is visible to the connected GitHub account. Install the App or check its access in GitHub, then sync again.');
      } else if (result.sync?.installationStatus === 'unavailable') {
        setError('No active GitHub App installation is visible. Check the installation status in GitHub, then sync again.');
      } else {
        setError('The GitHub App repository grants could not be fully verified. Review the installation details below.');
      }
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'github_app_sync_failed');
    } finally {
      setSyncing(false);
    }
  }, [onUpdated]);

  const redeliver = useCallback(async (delivery: GitHubDelivery) => {
    if (!delivery.deliveryId) return;
    setRedelivering(delivery.deliveryId);
    setError('');
    setNotice('');
    try {
      await request(`${API}/deliveries/${encodeURIComponent(delivery.deliveryId)}/redeliver`, 'POST');
      setNotice(`GitHub accepted a redelivery request for ${delivery.deliveryId}. Refresh shortly to inspect the receiver's new attempt.`);
      await load();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'github_webhook_redelivery_failed');
    } finally {
      setRedelivering(null);
    }
  }, [load]);

  const installations = snapshot?.installations || [];
  const activeInstallations = installations.filter(item => item.status === 'active');
  const slug = snapshot?.app?.slug;
  const canInstall = Boolean(slug && /^[a-z0-9-]+$/.test(slug));
  const deliveries = snapshot?.deliveries;
  const mapped = deliveries?.accountMapped;
  const unassigned = deliveries?.unassigned;
  const totals = {
    received: (mapped?.total || 0) + (unassigned?.total || 0),
    processed: (mapped?.processed || 0) + (unassigned?.processed || 0),
    ignored: (mapped?.ignored || 0) + (unassigned?.ignored || 0),
    failed: (mapped?.failed || 0) + (unassigned?.failed || 0),
  };

  return (
    <section aria-label="GitHub App installation" className={embedded ? "flex w-full min-w-0 flex-col gap-4 border-t border-border/70 pt-5" : "mx-auto flex w-full max-w-[1120px] min-w-0 flex-col gap-5 px-4 py-5 sm:px-6"}>
      <header className="flex flex-wrap items-start justify-between gap-3">
        <div className="flex min-w-0 items-start gap-3">
          <span className="grid size-10 shrink-0 place-items-center rounded-xl border border-border bg-muted/30"><Github className="size-5" /></span>
          <div className="min-w-0">
            <h2 className="text-[16px] font-semibold tracking-tight">GitHub App installation</h2>
            <p className="mt-1 max-w-[680px] text-[12px] leading-relaxed text-muted-foreground">
              GitHub App installation, accepted repository permissions and signed webhook delivery health. Separate from GitHub sign-in: a saved GitHub provider identity discovers the installation, while repository access uses this App's installation tokens.
            </p>
          </div>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {canInstall && !activeInstallations.length ? (
            <button type="button" onClick={() => void install()} disabled={installing || loading || syncing}
              className="inline-flex h-9 items-center gap-2 rounded-lg border border-border px-3 text-[11px] font-medium hover:bg-muted/40 disabled:opacity-50">
              {installing ? 'Opening GitHub…' : 'Install App on GitHub'} <ExternalLink className="size-3.5" />
            </button>
          ) : null}
          <button type="button" onClick={() => void load()} disabled={loading || syncing || installing}
            className="inline-flex h-9 items-center gap-2 rounded-lg border border-border px-3 text-[11px] font-medium hover:bg-muted/40 disabled:opacity-50">
            <RefreshCw className={`size-3.5 ${loading ? 'animate-spin' : ''}`} /> Refresh
          </button>
          <button type="button" onClick={() => void sync()} disabled={syncing || loading || installing || !snapshot?.connection}
            className="inline-flex h-9 items-center gap-2 rounded-lg bg-foreground px-3 text-[11px] font-semibold text-background hover:opacity-90 disabled:opacity-40">
            <RotateCw className={`size-3.5 ${syncing ? 'animate-spin' : ''}`} /> {syncing ? 'Syncing…' : 'Sync with GitHub'}
          </button>
        </div>
      </header>

      {error ? <div role="alert" className="flex items-start gap-2 rounded-xl border border-rose-500/30 bg-rose-500/10 p-3 text-[12px] text-rose-400"><AlertCircle className="mt-0.5 size-4 shrink-0" /><span>{error}</span></div> : null}
      {notice ? <div role="status" className="flex items-start gap-2 rounded-xl border border-emerald-500/30 bg-emerald-500/10 p-3 text-[12px] text-emerald-500"><CheckCircle2 className="mt-0.5 size-4 shrink-0" /><span>{notice}</span></div> : null}
      {snapshot?.connectionError ? <p role="alert" className="rounded-xl border border-amber-500/30 p-3 text-[11px] text-amber-500">Account-owned GitHub connection evidence unavailable: {snapshot.connectionError}. Retry after the connection service recovers.</p> : null}
      {snapshot?.appError ? <div className="rounded-xl border border-amber-500/30 bg-amber-500/10 p-3 text-[11px] text-amber-500">Live GitHub App metadata is unavailable: {snapshot.appError}. The last synchronized account-owned records remain visible below.</div> : null}
      {loading && !snapshot ? <div role="status" className="rounded-xl border border-border p-8 text-center text-[12px] text-muted-foreground">Loading GitHub App state…</div> : null}

      {snapshot ? <>
        <section className="grid gap-3 md:grid-cols-3">
          <div className="rounded-xl border border-border bg-card p-4">
            <p className="text-[10px] font-medium uppercase tracking-wider text-muted-foreground">App identity</p>
            <p className="mt-2 truncate text-[14px] font-semibold">{snapshot.app?.name || 'AgentSam Local Studio'}</p>
            <p className="mt-1 text-[11px] text-muted-foreground">App ID {snapshot.app?.id || snapshot.webhook?.appId || 'Not verified'} · {snapshot.app?.slug || 'agentsam-local-studio'}</p>
            {snapshot.app?.htmlUrl ? <a className="mt-2 inline-flex items-center gap-1 text-[11px] text-muted-foreground underline underline-offset-4 hover:text-foreground" href={snapshot.app.htmlUrl} target="_blank" rel="noreferrer">Open GitHub App <ExternalLink className="size-3" /></a> : null}
          </div>
          <div className="rounded-xl border border-border bg-card p-4">
            <p className="text-[10px] font-medium uppercase tracking-wider text-muted-foreground">GitHub identity link</p>
            <div className="mt-2 flex items-center gap-2"><StatusPill value={snapshot.connectionError ? 'unknown' : snapshot.connection?.setupStatus || 'not_connected'} />{snapshot.connection?.healthStatus ? <StatusPill value={snapshot.connection.healthStatus} /> : null}</div>
            <p className="mt-2 text-[11px] text-muted-foreground">{snapshot.connection?.lastErrorCode || (snapshot.connection?.setupStatus === 'disabled' ? 'GitHub tools remain disabled. This saved identity is used only when you explicitly synchronize App installations.' : snapshot.connection ? `Last health check ${dateTime(snapshot.connection.lastHealthAt)}` : 'Connect the GitHub provider identity before synchronizing App installations.')}</p>
          </div>
          <div className="rounded-xl border border-border bg-card p-4">
            <p className="text-[10px] font-medium uppercase tracking-wider text-muted-foreground">Installations</p>
            {snapshot.connectionError ? <p className="mt-2 text-[12px] text-muted-foreground">Unavailable</p> : <>
              <p className="mt-2 text-[24px] font-semibold tabular-nums">{activeInstallations.length}<span className="ml-1 text-[12px] font-normal text-muted-foreground">active / {installations.length} known</span></p>
              <p className="mt-1 text-[11px] text-muted-foreground">{installations.some(item => item.repositoryCount == null) ? 'Repository count not fully synchronized' : `${installations.reduce((sum, item) => sum + (item.repositoryCount || 0), 0)} repositories in synchronized scopes`}</p>
            </>}
          </div>
        </section>

        <section className="rounded-xl border border-border bg-card">
          <div className="flex flex-wrap items-start justify-between gap-3 border-b border-border px-4 py-3.5">
            <div className="flex items-start gap-2.5"><ShieldCheck className="mt-0.5 size-4 text-muted-foreground" /><div><h2 className="text-[13px] font-semibold">Installed App permissions</h2><p className="mt-1 text-[11px] text-muted-foreground">The actual permissions granted to this App installation by GitHub, not AgentSam's internal tool categories.</p></div></div>
            {installations[0] ? <StatusPill value={installations[0].permissionsStatus} label={installations[0].permissionsStatus === 'accepted' ? 'Accepted by GitHub' : 'Observed from GitHub'} /> : null}
          </div>
          {snapshot.connectionError ? <p className="px-4 py-6 text-[11px] text-muted-foreground">Installation permissions are unavailable. Retry to retrieve the account-owned snapshot.</p> : installations.length ? <div className="divide-y divide-border">
            {installations.map(installation => <div key={installation.id} className="grid gap-3 px-4 py-4 lg:grid-cols-[minmax(0,1fr)_minmax(0,1.5fr)]">
              <div className="min-w-0">
                <div className="flex flex-wrap items-center gap-2"><p className="text-[12px] font-semibold">{installation.accountLogin || `Installation ${installation.id}`}</p><StatusPill value={installation.status} /></div>
                <p className="mt-1 text-[10px] text-muted-foreground">Installation {installation.id} · {installation.accountType || 'Account'} · {installation.repositorySelection === 'all' ? 'All repositories' : 'Selected repositories'}</p>
                <p className="mt-1 text-[10px] text-muted-foreground">{installation.repositoryCount == null ? 'Repository count not synchronized' : `${installation.repositoryCount} repositories`} · {installation.repositoriesComplete ? 'Complete scope' : `Scope ${installation.repositoriesSyncStatus}`}</p>
                <p className="mt-1 text-[10px] text-muted-foreground">Last synchronized {dateTime(installation.lastSyncedAt)}</p>
                {installation.repositoriesErrorCode ? <p className="mt-2 text-[10px] text-rose-400">{installation.repositoriesErrorCode}</p> : null}
              </div>
              <div className="grid grid-cols-1 gap-1.5 sm:grid-cols-2 xl:grid-cols-3">
                {Object.entries(installation.permissions).sort(([a], [b]) => a.localeCompare(b)).map(([name, level]) => <div key={`${installation.id}:${name}`} className="flex min-w-0 items-center justify-between gap-2 rounded-lg border border-border/70 bg-muted/15 px-2.5 py-2">
                  <span className="truncate text-[10px] text-muted-foreground">{name.replaceAll('_', ' ')}</span>
                  <span className={`shrink-0 text-[10px] font-semibold ${level === 'write' ? 'text-amber-500' : 'text-foreground'}`}>{accessLabel(level)}</span>
                </div>)}
              </div>
            </div>)}
          </div> : <div className="px-4 py-8 text-center"><p className="text-[12px] font-medium">No installation snapshot yet</p><p className="mt-1 text-[11px] text-muted-foreground">Sync with GitHub to discover the installation and its actual permission grant.</p></div>}
        </section>

        <section className="rounded-xl border border-border bg-card">
          <div className="flex flex-wrap items-start justify-between gap-3 border-b border-border px-4 py-3.5">
            <div className="flex items-start gap-2.5"><Webhook className="mt-0.5 size-4 text-muted-foreground" /><div><h2 className="text-[13px] font-semibold">Webhook receiver</h2><p className="mt-1 text-[11px] text-muted-foreground">GitHub's App webhook subscription and AgentSam's inbound delivery registration.</p></div></div>
            <StatusPill value={snapshot.webhookRegistrationError ? 'unknown' : snapshot.webhook?.status || 'not_registered'} />
          </div>
          {snapshot.webhook ? <div className="grid gap-4 p-4 md:grid-cols-2">
            <div className="space-y-3">
              <div><p className="text-[10px] text-muted-foreground">Receiver endpoint</p><p className="mt-1 break-all font-mono text-[11px]">{snapshot.webhook.endpointUrl}</p></div>
              <div className="grid grid-cols-2 gap-3"><div><p className="text-[10px] text-muted-foreground">GitHub hook ID</p><p className="mt-1 text-[11px] font-medium tabular-nums">{snapshot.webhook.hookId || 'Not recorded'}</p></div><div><p className="text-[10px] text-muted-foreground">App ID</p><p className="mt-1 text-[11px] font-medium tabular-nums">{snapshot.webhook.appId}</p></div></div>
              <div><p className="text-[10px] text-muted-foreground">Last signed delivery</p><p className="mt-1 text-[11px]">{dateTime(snapshot.webhook.lastEventAt)}</p></div>
              <div><p className="text-[10px] text-muted-foreground">Last verification</p><p className="mt-1 text-[11px]">{dateTime(snapshot.webhook.lastVerifiedAt)}</p></div>
              <div><p className="text-[10px] text-muted-foreground">Worker signing secret</p><div className="mt-1"><StatusPill value={snapshot.webhook.secretConfigured ? 'healthy' : 'failed'} label={snapshot.webhook.secretConfigured ? 'Configured' : 'Missing'} /></div></div>
            </div>
            <div>
              <div className="flex flex-wrap items-center gap-2"><span className="text-[10px] text-muted-foreground">GitHub subscription</span><StatusPill value={snapshot.app?.webhook.active === true ? 'active' : snapshot.app?.webhook.active === false ? 'disabled' : 'unknown'} label={snapshot.app?.webhook.active === true ? 'Active in GitHub' : snapshot.app?.webhook.active === false ? 'Disabled in GitHub' : 'Not verified live'} /></div>
              {snapshot.app?.webhook.url ? <p className="mt-2 break-all font-mono text-[10px] text-muted-foreground">{snapshot.app.webhook.url}</p> : null}
              <p className="mt-3 text-[10px] font-medium uppercase tracking-wider text-muted-foreground">Subscribed events · {snapshot.webhook.events.length}</p>
              <div className="mt-2 flex flex-wrap gap-1.5">{snapshot.webhook.events.map(event => <span key={event} className="rounded-md border border-border bg-muted/20 px-2 py-1 font-mono text-[9px] text-muted-foreground">{event}</span>)}</div>
              {snapshot.webhook.lastErrorCode ? <p className="mt-3 text-[10px] text-rose-400">{snapshot.webhook.lastErrorCode}: {snapshot.webhook.lastErrorMessage}</p> : null}
            </div>
          </div> : <p className="px-4 py-6 text-[11px] text-muted-foreground">{snapshot.webhookRegistrationError ? `Webhook registration unavailable: ${snapshot.webhookRegistrationError}` : 'No account-owned GitHub App webhook registration was found for this App ID.'}</p>}
        </section>

        <section className="rounded-xl border border-border bg-card">
          <div className="flex flex-wrap items-start justify-between gap-3 border-b border-border px-4 py-3.5">
            <div className="flex items-start gap-2.5"><Activity className="mt-0.5 size-4 text-muted-foreground" /><div><h2 className="text-[13px] font-semibold">Webhook deliveries</h2><p className="mt-1 text-[11px] text-muted-foreground">Account-mapped and unassigned deliveries from the last 30 days. Stored payloads are not exposed here.</p></div></div>
            <div className="text-right"><p className="text-[19px] font-semibold tabular-nums">{deliveries ? totals.received : "—"}</p><p className="text-[10px] text-muted-foreground">total received</p></div>
          </div>
          {!deliveries ? <p role="status" className="px-4 py-6 text-[11px] text-muted-foreground">Delivery evidence unavailable: {snapshot.deliveriesError || "unknown"}. Retry after the receiver is registered and available.</p> : <>
          <div className="grid grid-cols-2 gap-2 p-3 sm:grid-cols-3 2xl:grid-cols-5">
            {[
              ['Received', totals.received], ['Processed', totals.processed], ['Ignored', totals.ignored], ['Failed', totals.failed], ['Unassigned', unassigned?.total || 0],
            ].map(([label, value]) => <div key={String(label)} className="rounded-lg border border-border/70 bg-muted/15 px-3 py-2.5"><p className="text-[10px] text-muted-foreground">{label}</p><p className="mt-1 text-[18px] font-semibold tabular-nums">{value}</p></div>)}
          </div>
          <div className="flex flex-wrap gap-4 px-4 pb-3 text-[10px] text-muted-foreground"><span>Account-mapped: {mapped?.total || 0}</span><span>Unassigned: {unassigned?.total || 0}</span><span>Processed: {mapped?.processed || 0}</span><span>Failed: {mapped?.failed || 0}</span></div>
          <div className="divide-y divide-border">
            {(deliveries?.recent || []).length ? deliveries!.recent.map(delivery => <div key={delivery.id} className="flex flex-wrap items-center gap-3 px-4 py-3">
              <div className="min-w-0 flex-1">
                <div className="flex flex-wrap items-center gap-2"><span className="text-[11px] font-semibold">{delivery.eventType}{delivery.action ? ` · ${delivery.action}` : ''}</span><StatusPill value={delivery.status} />{delivery.recoveredFromUnassigned ? <StatusPill value="recovered" label="Recovered" /> : null}{!delivery.accountMapped ? <StatusPill value="unassigned" /> : null}</div>
                <p className="mt-1 truncate font-mono text-[9px] text-muted-foreground">{delivery.deliveryId}{delivery.repository ? ` · ${delivery.repository}` : ''}</p>
                <p className="mt-1 text-[10px] text-muted-foreground">{dateTime(delivery.receivedAt)} · attempt {delivery.attemptCount} · {delivery.signatureValid ? 'signature valid' : 'signature not verified'}</p>
                {delivery.errorCode ? <p className="mt-1 text-[10px] text-amber-500">{delivery.errorCode}{delivery.errorMessage ? ` · ${delivery.errorMessage}` : ''}</p> : null}
              </div>
              {delivery.redeliverable ? <button type="button" onClick={() => void redeliver(delivery)} disabled={redelivering === delivery.deliveryId}
                className="inline-flex h-8 shrink-0 items-center gap-1.5 rounded-lg border border-border px-2.5 text-[10px] font-medium hover:bg-muted/40 disabled:opacity-50">
                <RotateCw className={`size-3 ${redelivering === delivery.deliveryId ? 'animate-spin' : ''}`} /> {redelivering === delivery.deliveryId ? 'Requesting…' : 'Redeliver'}
              </button> : null}
            </div>) : <div className="px-4 py-8 text-center text-[11px] text-muted-foreground">No GitHub App deliveries recorded in the last 30 days.</div>}
          </div>
          </>}
        </section>
      </> : null}
    </section>
  );
}
