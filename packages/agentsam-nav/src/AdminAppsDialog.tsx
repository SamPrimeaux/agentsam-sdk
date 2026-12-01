import * as Dialog from '@radix-ui/react-dialog';
import { ArrowLeft, Box, Check, ChevronRight, Clapperboard, ClipboardList, Clock3, Database, ExternalLink, Layers3, LayoutPanelTop, PenTool, RefreshCw, Search, ShoppingBag, Target, TrendingUp, X } from 'lucide-react';
import { useEffect, useState } from 'react';
import { useAdminApps, type AdminAppsDirectoryProps, type AdminInstallableApp } from './useAdminApps.js';

export type { AdminAppsDirectoryProps, AdminInstallableApp } from './useAdminApps.js';
export interface AdminAppsDialogProps extends AdminAppsDirectoryProps {
  onClose(): void;
  theme?: 'dark' | 'light' | 'system';
}

/** Catalog icon: an uploaded icon_url wins, otherwise the app's nav_icon key maps to a symbol. */
export function AdminAppMark({app,size=20}:{app:AdminInstallableApp;size?:number}){
  if(app.icon_url&&(app.icon_url.startsWith('/')||/^https:\/\//.test(app.icon_url)))
    return <img src={app.icon_url} alt="" loading="lazy"/>;
  const icon=app.nav_icon?.toLowerCase()||'';
  if(icon==='cad'||icon==='cad-creator')return <Box size={size}/>;
  if(icon==='moviemode'||icon==='film')return <Clapperboard size={size}/>;
  if(icon==='samsketch')return <Layers3 size={size}/>;
  if(icon==='growth')return <TrendingUp size={size}/>;
  if(icon==='database')return <Database size={size}/>;
  if(icon==='goalguru'||icon==='target')return <Target size={size}/>;
  if(icon==='cms'||icon==='commerce')return <ShoppingBag size={size}/>;
  if(icon==='forms')return <ClipboardList size={size}/>;
  if(icon==='canvas'||icon==='design-canvas')return <PenTool size={size}/>;
  return <LayoutPanelTop size={size}/>;
}

/** The account-owned Apps inventory, reused by Settings and the shared + menu. */
export function AdminAppsDirectory({loadApps,installApp,removeApp,updateApp,onOpenApp,onInstalled,variant='compact'}:AdminAppsDirectoryProps) {
  const {apps,visible,view,setView,query,setQuery,needle,loading,error,active,confirmRemove,setConfirmRemove,perform,refresh}=
    useAdminApps({loadApps,installApp,removeApp,updateApp,onInstalled});
  const [selectedKey,setSelectedKey]=useState<string|null>(null);
  const selected=apps.find(app=>app.key===selectedKey)||null;
  useEffect(()=>{if(selectedKey&&!apps.some(app=>app.key===selectedKey))setSelectedKey(null);},[apps,selectedKey]);
  const installedCount = !apps.length && (loading || Boolean(error)) ? '—' : String(apps.filter(a=>a.installed).length);
  const browseCount = !apps.length && (loading || Boolean(error)) ? '—' : String(apps.filter(a=>!a.installed).length);
  const enabledCount=apps.filter(app=>app.installed&&app.enabled).length;
  const statusLabel=(app:AdminInstallableApp)=>app.installed?(app.enabled?'Enabled':'Disabled'):(app.installable?'Available':'Setup required');
  const screenStatus=(app:AdminInstallableApp)=>app.screen_status==='registered'?'Routes registered':app.screen_status==='manifest_missing'?'Manifest missing':app.screen_status==='not_registered'?'Routes not registered':'Not reported';
  const lastOpened=(value?:number|null)=>{
    if(!value)return 'Never opened';
    const date=new Date(value>1e12?value:value*1000);
    return Number.isNaN(date.getTime())?'Unknown':date.toLocaleString();
  };
  const actions=(app:AdminInstallableApp,detail=false)=><div className={detail?'as-apps-settings-detail-actions':'as-apps-settings-card-actions'}>
    {confirmRemove===app.key ? <><span className="as-apps-settings-confirm">Remove this app from the account?</span><button type="button" onClick={()=>setConfirmRemove(null)}>Cancel</button><button type="button" disabled={Boolean(active)} onClick={()=>void perform(app,'remove')}>Confirm remove</button></>
      : <>
        {app.installed&&app.enabled&&app.href?<button type="button" className="as-apps-settings-primary" onClick={()=>onOpenApp?.(app.href!,app)}><ExternalLink size={14}/> Open app</button>:null}
        {app.installed&&updateApp?<button type="button" disabled={Boolean(active)} onClick={()=>void perform(app,app.enabled?'disable':'enable')}>{app.enabled?'Disable':'Enable'}</button>:null}
        {!app.installed&&app.installable?<button type="button" className="as-apps-settings-primary" disabled={Boolean(active)} onClick={()=>void perform(app,'install')}>{active===app.key?'Installing…':'Install'}</button>:null}
        {app.installed&&removeApp?<button type="button" className="as-apps-settings-danger" disabled={Boolean(active)} onClick={()=>setConfirmRemove(app.key)}>Remove</button>:null}
        {!app.installed&&!app.installable?<span className="as-apps-settings-muted">Setup required</span>:null}
      </>}
  </div>;

  if(variant==='settings')return <div className="as-apps-directory as-apps-settings-directory">
    {selected?<>
      <div className="as-apps-settings-detail-head">
        <button type="button" className="as-apps-settings-back" onClick={()=>{setSelectedKey(null);setConfirmRemove(null);}} aria-label="Back to Apps"><ArrowLeft size={17}/></button>
        <span className="as-apps-settings-mark"><AdminAppMark app={selected} size={25}/></span>
        <div className="as-apps-settings-detail-title"><h3>{selected.label}</h3><p>{selected.description||'Account application'}</p><span className="as-apps-settings-badges"><span>{statusLabel(selected)}</span><span>{selected.kind==='app'?'Application':'Plugin app'}</span></span></div>
      </div>
      {error?<p className="as-apps-settings-error" role="alert">{error}</p>:null}
      {actions(selected,true)}
      <div className="as-apps-settings-meta-grid">
        <div className="as-apps-settings-meta"><small>App key</small><strong>{selected.key}</strong></div>
        <div className="as-apps-settings-meta"><small>Installation state</small><strong>{selected.setup_status||'Unknown'}</strong></div>
        <div className="as-apps-settings-meta"><small>Route registration</small><strong>{screenStatus(selected)}</strong></div>
        <div className="as-apps-settings-meta"><small>Last opened</small><strong>{lastOpened(selected.last_opened_at)}</strong></div>
        <div className="as-apps-settings-meta"><small>Manifest ID</small><strong>{selected.manifest_id||'Not provided'}</strong></div>
        <div className="as-apps-settings-meta"><small>Manifest version</small><strong>{selected.manifest_version||'Not provided'}</strong></div>
        <div className="as-apps-settings-meta"><small>Delivery</small><strong>{selected.delivery?`${selected.delivery.kind} · ${selected.delivery.package}`:'Host managed'}</strong></div>
        <div className="as-apps-settings-meta"><small>App route</small><strong>{selected.href||'No route registered'}</strong></div>
      </div>
      <section className="as-apps-settings-section">
        <div className="as-apps-settings-section-title"><h4>Surfaces</h4><span>{selected.surfaces?.length||0}</span></div>
        {selected.surfaces?.length?<div className="as-apps-settings-chips">{selected.surfaces.map(surface=><span key={surface}>{surface}</span>)}</div>:<p className="as-apps-settings-muted">No surfaces are declared in the current app manifest.</p>}
      </section>
      <section className="as-apps-settings-section">
        <div className="as-apps-settings-section-title"><h4>Registered screens</h4><span>{selected.screens?.length||0}</span></div>
        {selected.screens?.length?<div className="as-apps-settings-screen-list">{selected.screens.map((screen,index)=><div key={screen.id||`${selected.key}-${index}`}><span><strong>{screen.label||screen.id}</strong><small>{screen.id}</small></span><code>{screen.route||'Route not declared'}</code></div>)}</div>:<p className="as-apps-settings-muted">No screen registrations were returned for this app.</p>}
      </section>
      <p className="as-apps-settings-footnote">App installation state is account-owned. Plugin connections, OAuth permissions and tool visibility remain managed separately in Plugins.</p>
    </>:<>
      <div className="as-apps-settings-summary">
        <div><small>Catalog apps</small><strong>{loading&&!apps.length?'—':apps.length}</strong></div>
        <div><small>Installed</small><strong>{installedCount}</strong></div>
        <div><small>Enabled</small><strong>{loading&&!apps.length?'—':enabledCount}</strong></div>
      </div>
      <div className="as-apps-settings-controls">
        <div className="as-apps-settings-tabs" role="tablist" aria-label="Apps view">
          <button role="tab" aria-selected={view==='installed'} type="button" onClick={()=>setView('installed')}>Installed ({installedCount})</button>
          <button role="tab" aria-selected={view==='browse'} type="button" onClick={()=>setView('browse')}>Browse ({browseCount})</button>
          <button role="tab" aria-selected={view==='all'} type="button" onClick={()=>setView('all')}>All</button>
        </div>
        <div className="as-apps-settings-control-actions"><label className="as-apps-settings-search"><Search size={15}/><input type="search" value={query} onChange={event=>setQuery(event.target.value)} placeholder="Search apps" aria-label="Search apps"/></label><button type="button" className="as-apps-settings-refresh" onClick={()=>refresh()} disabled={loading||Boolean(active)} aria-label="Refresh apps"><RefreshCw size={14}/></button></div>
      </div>
      {loading?<p className="as-apps-picker-state">Verifying account Apps…</p>:error&&!apps.length?<div className="as-apps-settings-error" role="alert"><p>{error}</p><button type="button" onClick={()=>refresh()}>Retry</button></div>:visible.length?<div className="as-apps-settings-grid">
        {visible.map(app=><article className="as-apps-settings-card" key={app.key}>
          <button type="button" className="as-apps-settings-card-main" onClick={()=>setSelectedKey(app.key)}>
            <span className="as-apps-settings-mark"><AdminAppMark app={app} size={23}/></span>
            <span className="as-apps-settings-card-copy"><strong>{app.label}</strong><small>{app.description||'Account application'}</small><span className="as-apps-settings-badges"><span>{statusLabel(app)}</span><span>{screenStatus(app)}</span></span></span>
            <ChevronRight size={16}/>
          </button>
          {actions(app)}
        </article>)}
      </div>:<div className="as-apps-settings-empty">{needle?'No apps match this search.':view==='installed'?'No apps are installed for this account.':'No additional apps are available in this catalog.'}</div>}
      {error&&apps.length?<p className="as-apps-settings-error" role="alert">{error}</p>:null}
      <p className="as-apps-settings-footnote">Click an app to inspect its manifest, route, surfaces and registered screens. App installations belong to your account; plugins and their connections are managed separately.</p>
    </>}
  </div>;

  return <div className="as-apps-directory">
    <div className="as-apps-picker-controls">
      <div className="as-apps-picker-tabs" role="tablist" aria-label="Apps view">
        <button role="tab" aria-selected={view==='installed'} type="button" onClick={()=>setView('installed')}>Installed ({installedCount})</button>
        <button role="tab" aria-selected={view==='browse'} type="button" onClick={()=>setView('browse')}>Browse ({browseCount})</button>
        <button type="button" className="as-apps-picker-refresh" onClick={()=>refresh()} disabled={loading||Boolean(active)}>Refresh</button>
      </div>
      <label className="as-apps-picker-search"><Search size={17}/><input type="search" value={query} onChange={event=>setQuery(event.target.value)} placeholder="Search Apps" aria-label="Search Apps"/></label>
    </div>
    <section className="as-apps-picker-list" aria-label={view==='installed'?'Installed Apps':'Available Apps'} aria-live="polite">
      {loading ? <p className="as-apps-picker-state">Verifying Apps…</p>
        : error&&!apps.length ? <div className="as-apps-picker-state" role="alert"><p>{error}</p><button type="button" onClick={()=>refresh()}>Retry</button></div>
        : visible.length ? visible.map(app=><div className="as-apps-picker-item" key={app.key}>
            <span className="as-apps-picker-symbol" aria-hidden="true"><AdminAppMark app={app}/></span>
            <div className="as-apps-picker-item-label"><strong>{app.label}</strong><small>{app.description||'Admin application'} · {app.installed?(app.enabled?(app.delivery?'Account enabled':'Installed'):'Disabled'):'Not installed'}</small></div>
            {confirmRemove===app.key ? <span className="as-apps-picker-actions"><span className="as-apps-picker-confirm-label">Remove from this account?</span><button type="button" onClick={()=>setConfirmRemove(null)}>Cancel</button><button type="button" disabled={Boolean(active)} onClick={()=>void perform(app,'remove')}>Remove</button></span>
              : app.installed ? <span className="as-apps-picker-actions">
                  {app.enabled&&app.href?<button type="button" className="as-apps-picker-primary" onClick={()=>onOpenApp?.(app.href!,app)}>Open</button>:null}
                  {updateApp?<button type="button" disabled={Boolean(active)} onClick={()=>void perform(app,app.enabled?'disable':'enable')}>{app.enabled?'Disable':'Enable'}</button>:null}
                  {removeApp?<button type="button" disabled={Boolean(active)} onClick={()=>setConfirmRemove(app.key)}>Remove</button>:null}
                  {!updateApp&&!removeApp?<span className="as-apps-picker-status"><Check size={14}/> Installed</span>:null}
                </span> : app.installable ? <button type="button" className="as-apps-picker-primary" disabled={Boolean(active)} onClick={()=>void perform(app,'install')}>{active===app.key?'Installing…':'Install'}</button>
                  : <span className="as-apps-picker-status">Setup required</span>}
          </div>):<p className="as-apps-picker-state">{needle?'No Apps match this search.':view==='installed'?'No Apps installed for this account.':'No additional Apps available in this catalog.'}</p>}
    </section>
    {error&&apps.length?<p role="alert" className="as-apps-picker-error">{error}</p>:null}
    <footer className="as-apps-picker-footer"><span>App installations belong to your account. Tool visibility, plugins and public storefront apps are managed separately.</span></footer>
  </div>;
}

/** The same directory is used in this host-independent install dialog. */
export function AdminAppsDialog({onClose,theme='system',...directory}:AdminAppsDialogProps){
  return <Dialog.Root open onOpenChange={next=>{if(!next)onClose();}}><Dialog.Portal>
    <Dialog.Overlay className="as-apps-picker-overlay"/>
    <Dialog.Content className="as-nav-scope as-apps-picker" data-nav-theme={theme} aria-describedby="as-apps-picker-description">
      <header className="as-apps-picker-header"><div><Dialog.Title>Apps</Dialog.Title><Dialog.Description id="as-apps-picker-description">Install, open and manage your account's applications.</Dialog.Description></div><Dialog.Close className="as-apps-picker-close" aria-label="Close Apps"><X size={18}/></Dialog.Close></header>
      <AdminAppsDirectory {...directory} variant="compact" onOpenApp={(href,app)=>{onClose();directory.onOpenApp?.(href,app);}}/>
    </Dialog.Content>
  </Dialog.Portal></Dialog.Root>;
}
