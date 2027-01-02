import { useEffect, useState } from 'react';
import { Link } from '@tanstack/react-router';
import { ArrowUpRight, Bot, KeyRound, Monitor, BarChart3, CreditCard, Store } from 'lucide-react';
import { useCurrentUser } from '@/lib/auth/use-current-user';

type Metric = { state: 'loading' } | { state: 'ready'; value: string } | { state: 'unavailable' };
const loading: Metric = { state: 'loading' };
const metricLabel = (metric: Metric) => metric.state === 'ready' ? metric.value : metric.state === 'loading' ? 'Loading…' : 'Unavailable';

export function AgentSamPlatformHome() {
  const user = useCurrentUser();
  const [credits, setCredits] = useState<Metric>(loading);
  const [keys, setKeys] = useState<Metric>(loading);
  useEffect(() => {
    let active = true;
    setCredits(loading);
    setKeys(loading);
    if (!user || user.isDevFallback) {
      setCredits({state:'unavailable'});
      setKeys({state:'unavailable'});
      return;
    }
    void (async () => {
      try {
        const { localStudioSettingsHost } = await import("@/components/settings/localStudioSettingsHost");
        const result = await localStudioSettingsHost.readCredits?.();
        if (active) setCredits(result && Number.isFinite(result.balanceCents)
          ? { state:'ready', value: new Intl.NumberFormat(undefined, {style:'currency',currency:'USD'}).format(result.balanceCents / 100) }
          : {state:'unavailable'});
      } catch { if (active) setCredits({state:'unavailable'}); }
    })();
    void (async () => {
      try {
        const { localStudioSettingsHost } = await import("@/components/settings/localStudioSettingsHost");
        const result = await localStudioSettingsHost.listCredentials?.();
        if (active) setKeys(result ? {state:'ready',value:String(result.filter(key=>key.status==='active').length)} : {state:'unavailable'});
      } catch { if (active) setKeys({state:'unavailable'}); }
    })();
    return () => { active = false; };
  }, [user?.id, user?.accountId, user?.isDevFallback]);

  const card = 'group flex min-h-28 flex-col justify-between rounded-xl border border-border bg-card p-5 hover:border-primary/60 hover:bg-muted/40 focus-visible:outline focus-visible:outline-2 focus-visible:outline-primary';
  return <section aria-label="AgentSam platform overview" className="mb-10 w-full text-foreground">
    <div className="mx-auto max-w-6xl">
      <header className="mb-8 rounded-2xl border border-border bg-card p-6 sm:p-8">
        <div>
          <h2 className="text-2xl font-semibold tracking-tight sm:text-3xl">{user?.displayName ? 'Welcome, '+user.displayName : 'Your AgentSam workspace'}</h2>
          <p className="mt-3 max-w-lg leading-relaxed text-muted-foreground">Start a conversation, build an agent, or connect the tools you already use. Your desktop is optional.</p>
          <Link to="/admin/agentsam" className="mt-6 inline-flex items-center gap-2 rounded-lg bg-primary px-5 py-3 text-sm font-semibold text-primary-foreground">Open AgentSam <ArrowUpRight className="size-4"/></Link>
        </div>
      </header>
      <section aria-labelledby="start-title" className="mb-9">
        <h2 id="start-title" className="mb-4 text-lg font-semibold">Get started</h2>
        <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
          <Link className={card} to="/admin/settings/$unit" params={{unit:'agents'}} search={{view:'agents'}}><Bot className="size-5 text-primary"/><div><h3 className="font-medium">Create or manage agents</h3><p className="mt-1 text-sm text-muted-foreground">Define instructions, select models and manage tools.</p></div></Link>
          <Link className={card} to="/admin/settings/runtime"><Monitor className="size-5 text-primary"/><div><h3 className="font-medium">Connect compute</h3><p className="mt-1 text-sm text-muted-foreground">Use connected machines and configure available runtimes.</p></div></Link>
          <Link className={card} to="/admin/settings/keys" search={{view:'credentials'}}><KeyRound className="size-5 text-primary"/><div><h3 className="font-medium">Developer access</h3><p className="mt-1 text-sm text-muted-foreground">Optional API credentials for code and automated services.</p></div></Link>
        </div>
      </section>
      <section aria-labelledby="account-title">
        <h2 id="account-title" className="mb-4 text-lg font-semibold">Account overview</h2>
        <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
          <Link className={card} to="/admin/settings/keys" search={{view:'credentials'}}><KeyRound className="size-5"/><div><p className="text-sm text-muted-foreground">Active credentials</p><p className="mt-1 text-2xl font-semibold" aria-live="polite">{metricLabel(keys)}</p></div></Link>
          <Link className={card} to="/admin/settings/$unit" params={{unit:'usage'}}><CreditCard className="size-5"/><div><p className="text-sm text-muted-foreground">Prepaid credit balance</p><p className="mt-1 text-2xl font-semibold" aria-live="polite">{metricLabel(credits)}</p></div></Link>
          <Link className={card} to="/admin/analytics"><BarChart3 className="size-5"/><div><h3 className="font-medium">Usage and analytics</h3><p className="mt-1 text-sm text-muted-foreground">Review activity, spend and performance.</p></div></Link>
        </div>
      </section>
      <div className="mt-8 flex flex-wrap items-center gap-3 border-t border-border pt-6">
        <Link to="/admin/home" className="inline-flex items-center gap-2 rounded-lg px-3 py-2 text-sm text-muted-foreground hover:bg-muted hover:text-foreground"><Store className="size-4"/>Commerce dashboard</Link>
        <Link to="/admin/docs" className="inline-flex items-center gap-2 rounded-lg px-3 py-2 text-sm text-muted-foreground hover:bg-muted hover:text-foreground">Developer documentation <ArrowUpRight className="size-4"/></Link>
      </div>
    </div>
  </section>;
}
