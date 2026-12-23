import { useCallback, useEffect, useRef, useState } from 'react';
import { ArrowLeft, Check, ChevronDown, Copy, Laptop, Loader2, Monitor, Plus, RefreshCw, Server, Smartphone, X } from 'lucide-react';

export type SettingsMachineStatus = {
  code: string; label: string; enrollment: string; reachability: string; verification: string;
  heartbeat: { lastSeenAt: number | null; fresh: boolean };
};
export type SettingsMachineConnection = {
  connectionId: string; name: string; runtimeName?: string | null; runtimeAdapter: string;
  transport: string; endpointUrl: string | null; executionLane: string | null;
  isDefault: boolean; isActive: boolean; priority: number; health: string;
  healthCheckedAt: number | null; healthError?: string | null; activeCredentials: number;
  expiredCredentials?: number; credentialLastUsed: number | null;
  connectionStatus?: SettingsMachineStatus;
  tunnel: { provider: string; publicUrl: string; status: string } | null;
};
export type SettingsMachine = SettingsMachineConnection & {
  instanceId: string; status: string; hostname: string | null; platform: string | null; arch: string | null;
  hwModel?: string | null; identityKey?: string | null; possibleDuplicateInstanceIds?: string[];
  deviceStatus?: SettingsMachineStatus; bestConnectionId?: string;
  substrate: string; lastSeenAt: number | null; connections?: SettingsMachineConnection[];
};
export type SettingsMachineHost = {
  list: () => Promise<SettingsMachine[]>;
  update: (id: string, patch: { name?: string; isActive?: boolean; isDefault?: boolean; priority?: number }) => Promise<unknown>;
  setTunnel: (id: string, value: { provider?: string; publicUrl: string } | null) => Promise<unknown>;
  revoke: (id: string) => Promise<unknown>;
  remove: (id: string) => Promise<unknown>;
  setupCommand: (instanceId?: string, runtimeName?: string | null) => string;
  verifyDevice?: (machine: SettingsMachine, connection: SettingsMachineConnection) => Promise<unknown>;
  /** Owner-confirmed same-device merge: duplicate record folds into survivor. */
  merge?: (survivorInstanceId: string, duplicateInstanceId: string) => Promise<unknown>;
};
const button = 'inline-flex min-h-10 items-center justify-center gap-2 rounded-lg border border-border px-3 text-sm font-medium transition-colors hover:bg-muted disabled:pointer-events-none disabled:opacity-50';
const primary = 'inline-flex min-h-11 items-center justify-center gap-2 rounded-lg bg-primary px-4 text-sm font-medium text-primary-foreground transition-opacity hover:opacity-90 disabled:pointer-events-none disabled:opacity-50';
const field = 'min-h-10 min-w-0 w-full rounded-lg border border-border bg-background px-3 text-sm';
const when = (s: number | null) => s ? new Date(s * 1000).toLocaleString() : 'Never';
const connections = (m: SettingsMachine) => m.connections?.length ? m.connections : [m];
const labelFor = (c: SettingsMachineConnection) => c.runtimeAdapter === 'agentsamd' ? c.runtimeName || 'AgentSam' : c.runtimeAdapter === 'execos_legacy' ? 'ExecOS' : c.runtimeName || c.name;
export function settingsMachineStatus(machine: SettingsMachine, c: SettingsMachineConnection, now = Date.now() / 1000) {
  // Server vocabulary wins: enrollment, reachability, verification and
  // heartbeat are separate axes there, and "not verified" is not a catch-all
  // for paired-local, revoked, expired or probe-failed states.
  if (c.connectionStatus?.label) return c.connectionStatus.label;
  if (c.healthError === 'machine_credentials_revoked') return 'Access revoked';
  if (c.runtimeAdapter === 'agentsamd' && c.activeCredentials === 0) {
    if ((c.expiredCredentials || 0) > 0) return 'Pairing expired';
    return machine.status === 'provisioning' ? 'Waiting for pairing' : 'Not paired';
  }
  if (c.runtimeAdapter === 'agentsamd' && !c.endpointUrl) return 'Paired · local only';
  if (!c.isActive) return 'Disabled';
  if (c.health === 'healthy' && c.healthCheckedAt && now - c.healthCheckedAt >= 0 && now - c.healthCheckedAt <= 300) return 'Verified online';
  if (['degraded', 'unreachable', 'unhealthy', 'offline'].includes(c.health)) return 'Connection check failed';
  return 'Paired · not verified';
}
const STATUS_RANK: Record<string, number> = { verified_online: 0, paired_not_verified: 1, paired_local_only: 2, probe_failed: 3, disabled: 4, waiting_for_pairing: 5, credential_expired: 6, not_paired: 7, revoked: 8, transport_retired: 9 };
function connectionRank(c: SettingsMachineConnection) {
  if (c.connectionStatus?.code && c.connectionStatus.code in STATUS_RANK) return STATUS_RANK[c.connectionStatus.code];
  if (c.health === 'healthy') return 0;
  if (c.isActive && c.endpointUrl) return 1;
  if (!c.endpointUrl && c.activeCredentials > 0) return 2;
  return 5;
}
export function settingsMachineCheckedConnection(m: SettingsMachine) {
  const cs = connections(m);
  // The connection Check connection actually probes: an active, credentialed
  // agentsamd connection with an endpoint. Aggregate status must describe
  // that same connection, not whichever duplicate row happens to sort first.
  const checkable = cs.filter(c => c.runtimeAdapter === 'agentsamd' && c.isActive && Boolean(c.endpointUrl) && c.activeCredentials > 0)
    .sort((a, b) => connectionRank(a) - connectionRank(b) || Number(b.isDefault) - Number(a.isDefault) || a.priority - b.priority);
  return checkable[0] || cs.find(c => c.runtimeAdapter === 'agentsamd') || cs[0];
}
export function settingsMachineAggregateStatus(m: SettingsMachine, now?: number) {
  // Device rollup from the server is the best connection's status, so a
  // healthy second connection is never hidden behind a stale primary.
  if (m.deviceStatus?.label) return m.deviceStatus.label;
  return settingsMachineStatus(m, settingsMachineCheckedConnection(m), now);
}
function aggregateStatus(m: SettingsMachine) { return settingsMachineAggregateStatus(m); }
export type SettingsMachineProbeFailure = {
  message: string; reason: string; retryable: boolean; remediation: string;
  connectionId: string; checkedAt: number | null;
};
const PROBE_COPY: Record<string, string> = {
  session_expired: 'Your sign-in expired. Sign in again, then check the connection.',
  connection_not_found: 'This connection no longer exists on your account. Refresh your devices.',
  connection_disabled: 'This connection is disabled. Enable it, then check again.',
  connection_not_selectable: 'This connection is not set up for remote checks yet. Finish setup on the device.',
  credential_missing: 'AgentSam has no saved credential for this connection. Pair the device again.',
  device_credential_invalid: 'The device answered but rejected the credential AgentSam holds, so the copies are out of sync. Pair the device again.',
  endpoint_unreachable: 'AgentSam could not reach the device. Make sure it is awake, online, and its tunnel or endpoint is running.',
  daemon_timeout: 'The device did not answer in time. It may be asleep or its tunnel may be down.',
  daemon_error: 'The device answered but reported an error while checking itself.',
  daemon_not_found: 'Something answered at the device address, but it does not look like a current AgentSam runtime. Update or re-pair the device.',
};
export function settingsMachineProbeFailure(error: unknown, connectionId: string): SettingsMachineProbeFailure {
  const fields = (error && typeof error === 'object' ? error : {}) as Record<string, unknown>;
  const reason = typeof fields.reason === 'string' ? fields.reason : 'unknown';
  return {
    message: PROBE_COPY[reason] || (error instanceof Error && error.message ? error.message : 'AgentSam could not verify this connection.'),
    reason,
    retryable: fields.retryable === true,
    remediation: typeof fields.remediation === 'string' ? fields.remediation : 'retry',
    connectionId: typeof fields.connectionId === 'string' ? fields.connectionId : connectionId,
    checkedAt: typeof fields.checkedAt === 'number' ? fields.checkedAt : null,
  };
}
const healthErrorCopy = (value?: string | null) => value ? (PROBE_COPY[value] || (value === 'runtime_token_rejected' ? PROBE_COPY.device_credential_invalid : null)) : null;
const statusDot = (status: string) => status === 'Online' || status === 'Verified online' || status === 'Reported online' ? 'bg-emerald-500' : status.startsWith('Paired') ? 'bg-primary' : 'bg-muted-foreground/50';
function SetupDialog({host, machine, connection, records, refresh, onClose}: {host: SettingsMachineHost; machine?: SettingsMachine; connection?: SettingsMachineConnection; records: SettingsMachine[]; refresh: () => Promise<void>; onClose: () => void}) {
  const ref = useRef<HTMLDialogElement>(null);
  const [step,setStep] = useState(0);
  const [os,setOs] = useState<'Windows'|'macOS'|'Linux'>(() => typeof navigator !== 'undefined' && /Mac/i.test(navigator.userAgent) ? 'macOS' : typeof navigator !== 'undefined' && /Win/i.test(navigator.userAgent) ? 'Windows' : 'Linux');
  const [error,setError] = useState('');
  const [checking,setChecking] = useState(false);
  const [baseline] = useState(() => new Map(records.flatMap(m => connections(m).map(c => [c.connectionId, `${c.activeCredentials}:${c.credentialLastUsed}:${m.lastSeenAt}`] as const))));
  const command = host.setupCommand(machine?.instanceId, connection?.runtimeName);
  const matched = records.flatMap(m => connections(m).map(c => ({m,c}))).find(({m,c}) => (!machine || m.instanceId === machine.instanceId) && (!connection || c.connectionId === connection.connectionId) && c.runtimeAdapter === 'agentsamd' && c.activeCredentials > 0 && (Boolean(machine) || baseline.get(c.connectionId) !== `${c.activeCredentials}:${c.credentialLastUsed}:${m.lastSeenAt}`));
  const verified = Boolean(matched && ['Verified online', 'Reported online'].includes(settingsMachineStatus(matched.m, matched.c)));
  useEffect(() => {const dialog=ref.current; if (dialog && !dialog.open) dialog.showModal(); return () => {if(dialog?.open) dialog.close();};},[]);
  useEffect(() => {if (step===0) return; void refresh(); const timer=window.setInterval(()=>void refresh(),3500); return ()=>window.clearInterval(timer);},[step,refresh]);
  const verify = async () => {if(!matched || !host.verifyDevice || !matched.c.endpointUrl || !matched.c.isActive) return;setChecking(true);setError('');try{await host.verifyDevice(matched.m,matched.c);await refresh();window.dispatchEvent(new Event('agentsam:runtime-health-changed'));}catch(e){setError(settingsMachineProbeFailure(e,matched.c.connectionId).message);}finally{setChecking(false);}};
  const copy = async () => {try {await navigator.clipboard.writeText(command);setError('');setStep(1);}catch {setError('Copy the command manually, then continue.');}};
  return <dialog ref={ref} onCancel={e=>{e.preventDefault();onClose();}} aria-labelledby="device-setup-title" className="fixed inset-0 m-auto max-h-[90dvh] w-[calc(100%-2rem)] max-w-md overflow-y-auto rounded-2xl border border-border bg-card p-0 text-foreground shadow-2xl backdrop:bg-black/60">
    <div className="grid gap-5 p-5 sm:p-6">
      <div className="flex items-center justify-between"><span className="text-xs font-medium text-muted-foreground">AgentSam Remote</span><button className="rounded-lg p-2 hover:bg-muted" aria-label="Close setup" onClick={onClose}><X size={17}/></button></div>
      <div className="flex items-start gap-2">{['Choose method','Start on device','Verify'].map((title,i)=><div key={title} className="flex flex-1 items-center gap-2"><div className="grid flex-1 justify-items-center gap-1.5"><span className={'grid size-5 place-items-center rounded-full border text-[10px] '+(step>=i?'border-primary bg-primary text-primary-foreground':'border-border text-muted-foreground')}>{step>i?<Check size={12}/>:i+1}</span><span className={'text-center text-[10px] '+(step===i?'text-foreground':'text-muted-foreground')}>{title}</span></div>{i<2?<span className="mt-[-16px] h-px flex-1 bg-border"/>:null}</div>)}</div>
      <div className="grid gap-2 text-center"><h2 id="device-setup-title" className="text-xl font-semibold tracking-tight">{step===0?'Connect this device':step===1?'Paste this in Terminal':'Verify your device'}</h2><p className="text-sm leading-5 text-muted-foreground">{step===0?'Connect your computer to AgentSam using your account.':step===1?'Run the command on the computer you want to connect.':'Pairing and reachability are checked separately.'}</p></div>
      {step<2?<div className="grid grid-cols-3 gap-1 rounded-lg border border-border bg-background p-1" aria-label="Operating system">{(['Windows','macOS','Linux'] as const).map(value=><button key={value} aria-pressed={os===value} onClick={()=>setOs(value)} className={'min-h-9 rounded-md text-xs font-medium '+(os===value?'bg-muted text-foreground':'text-muted-foreground hover:bg-muted/50')}>{value}</button>)}</div>:null}
      {step===0?<><div className="grid gap-2"><strong className="text-sm">Quick setup</strong><p className="text-xs leading-5 text-muted-foreground">Requires Node.js. A fresh runtime installation may also require Go.</p><code className="select-all break-all rounded-lg border border-border bg-background p-3 text-xs leading-5">{command}</code></div><button className={primary} onClick={()=>void copy()}><Copy size={16}/>Copy setup command</button>{error?<><p role="alert" className="text-xs text-destructive">{error}</p><button className={button} onClick={()=>setStep(1)}>I copied the command</button></>:null}</>:step===1?<><ol className="grid gap-4 text-sm"><li className="flex gap-3"><span className="grid size-6 shrink-0 place-items-center rounded-full bg-muted text-xs">1</span><span>{os==='macOS'?'Press ⌘ Space, type Terminal, and press Enter.':os==='Windows'?'Open Windows Terminal.':'Open your terminal application.'}</span></li><li className="flex gap-3"><span className="grid size-6 shrink-0 place-items-center rounded-full bg-muted text-xs">2</span><span>Paste the copied command and press Enter.</span></li><li className="flex gap-3"><span className="grid size-6 shrink-0 place-items-center rounded-full bg-muted text-xs">3</span><span>Sign in and approve the connection on that computer.</span></li></ol><p className="text-xs text-muted-foreground">{matched?'A paired device is registered.':'Looking for your device…'}</p><button className={primary} onClick={()=>setStep(2)}>Check connection</button><button className={button} onClick={()=>setStep(0)}><ArrowLeft size={14}/>Back to the command</button></>:<><div className="grid justify-items-center gap-3 rounded-xl border border-border p-5 text-center"><Monitor size={32}/><strong className="text-sm">{matched?matched.m.name:'Waiting for your computer'}</strong><p className="text-xs leading-5 text-muted-foreground">{matched?(verified?'Online · connection verified':settingsMachineStatus(matched.m,matched.c)):'Complete the setup on your computer. This screen checks your account automatically.'}</p>{matched && !verified?<p className="text-xs text-muted-foreground">The device is paired, but remote availability has not been verified.</p>:null}{!matched?<Loader2 size={18} className="animate-spin text-muted-foreground"/>:null}</div>{matched && matched.c.endpointUrl && matched.c.isActive && host.verifyDevice && !verified?<button className={primary} disabled={checking} onClick={()=>void verify()}>{checking?'Checking…':'Verify remote access'}</button>:null}{step===2&&error?<p role="alert" className="text-xs text-destructive">{error}</p>:null}<button className={verified?primary:button} onClick={matched?onClose:()=>void refresh()}>{matched?'Done':'Check again'}</button><button className={button} onClick={()=>setStep(1)}><ArrowLeft size={14}/>Back</button></>}
    </div>
  </dialog>;
}
function ConnectionDetails({machine,c,host,refresh,onSetup,onError}: {machine:SettingsMachine;c:SettingsMachineConnection;host:SettingsMachineHost;refresh:()=>Promise<void>;onSetup:()=>void;onError:(error:string)=>void}) {
  const [name,setName]=useState(c.name);const [priority,setPriority]=useState(String(c.priority));const [url,setUrl]=useState(c.tunnel?.publicUrl || c.endpointUrl || '');const [busy,setBusy]=useState(false);const [confirm,setConfirm]=useState<'revoke'|'remove'|null>(null);
  const run=async(action:()=>Promise<unknown>)=>{setBusy(true);try{await action();await refresh();setConfirm(null);}catch(e){onError(e instanceof Error?e.message:String(e));}finally{setBusy(false);}};
  const native=c.runtimeAdapter==='agentsamd';
  const unpaired=native && c.activeCredentials===0;
  return <div className="grid gap-3 border-t border-border p-4"><div className="flex flex-wrap items-center justify-between gap-2"><div><strong className="text-sm">{labelFor(c)}</strong><p className="text-xs text-muted-foreground">{c.name} · {c.transport} · {c.connectionId}</p><p className="mt-1 text-xs text-muted-foreground">{settingsMachineStatus(machine,c)}{c.isDefault?' · Default':''}</p></div>{native?<button className={button} onClick={onSetup}>{unpaired?'Pair device':'Connect again'}</button>:null}</div><details open className="group rounded-lg border border-border"><summary className="flex cursor-pointer list-none items-center justify-between px-3 py-2.5 text-xs font-medium">Connection settings<ChevronDown size={14} className="group-open:rotate-180"/></summary><div className="grid gap-3 border-t border-border p-3"><form className="flex gap-2" onSubmit={e=>{e.preventDefault();void run(()=>host.update(c.connectionId,{name:name.trim()}));}}><input aria-label="Connection name" className={field} maxLength={80} value={name} onChange={e=>setName(e.target.value)}/><button className={button} disabled={busy||!name.trim()||name.trim()===c.name}>Rename</button></form><form className="flex gap-2" onSubmit={e=>{e.preventDefault();void run(()=>host.update(c.connectionId,{priority:Number(priority)}));}}><input aria-label="Priority" className={field} type="number" min="0" max="1000" value={priority} onChange={e=>setPriority(e.target.value)}/><button className={button} disabled={busy||priority===String(c.priority)}>Save priority</button></form>{native?<form className="grid gap-2" onSubmit={e=>{e.preventDefault();void run(()=>host.setTunnel(c.connectionId,{publicUrl:url.trim(),provider:'custom'}));}}><label className="text-xs text-muted-foreground" htmlFor={'endpoint-'+c.connectionId}>Existing authorized HTTPS endpoint</label><input id={'endpoint-'+c.connectionId} className={field} type="url" value={url} onChange={e=>setUrl(e.target.value)} placeholder="https://…"/><div className="flex flex-wrap gap-2"><button className={button} disabled={busy||!url.trim()||!c.activeCredentials}>Save endpoint</button>{c.endpointUrl?<button type="button" className={button} disabled={busy} onClick={()=>void run(()=>host.setTunnel(c.connectionId,null))}>Clear endpoint</button>:null}</div></form>:null}<div className="flex flex-wrap gap-2">{!c.isDefault?<button className={button} disabled={busy||!c.isActive} onClick={()=>void run(()=>host.update(c.connectionId,{isDefault:true}))}>Make default</button>:null}<button className={button} disabled={busy||(!c.isActive&&native&&!c.endpointUrl)} onClick={()=>void run(()=>host.update(c.connectionId,{isActive:!c.isActive}))}>{c.isActive?'Disable':'Enable'}</button>{c.activeCredentials>0?<button className={button} disabled={busy} onClick={()=>setConfirm('revoke')}>Revoke access</button>:null}<button className={button+' text-destructive'} disabled={busy} onClick={()=>setConfirm('remove')}>Remove</button></div>{confirm?<div className="grid gap-2 rounded-lg border border-destructive/50 p-3 text-xs"><p>{confirm==='revoke'?'Revoke this runtime’s access?':'Remove this connection and its credentials?'}</p><div className="flex gap-2"><button className={button+' text-destructive'} disabled={busy} onClick={()=>void run(()=>confirm==='revoke'?host.revoke(c.connectionId):host.remove(c.connectionId))}>Confirm</button><button className={button} onClick={()=>setConfirm(null)}>Cancel</button></div></div>:null}</div></details></div>;
}

function MergeDevice({machine, records, host, refresh, onError}: {machine: SettingsMachine; records: SettingsMachine[]; host: SettingsMachineHost; refresh: () => Promise<void>; onError: (error: string) => void}) {
  const others = records.filter(record => record.instanceId !== machine.instanceId && record.substrate === machine.substrate);
  const suggested = others.find(record => machine.possibleDuplicateInstanceIds?.includes(record.instanceId));
  const [duplicateId, setDuplicateId] = useState(suggested?.instanceId || '');
  const [confirming, setConfirming] = useState(false);
  const [busy, setBusy] = useState(false);
  if (!host.merge || others.length === 0) return null;
  const duplicate = others.find(record => record.instanceId === duplicateId);
  const merge = async () => {
    if (!duplicate || !host.merge) return;
    setBusy(true);
    try { await host.merge(machine.instanceId, duplicate.instanceId); await refresh(); }
    catch (e) { onError(e instanceof Error ? e.message : String(e)); }
    finally { setBusy(false); setConfirming(false); }
  };
  return <div className="grid gap-2 border-t border-border p-4">
    <strong className="text-sm">Same device as another record?</strong>
    <p className="text-xs leading-5 text-muted-foreground">
      {suggested ? `${suggested.name} reports the same hostname and platform, so it may be this same computer. ` : ''}
      Merging keeps this record ({machine.name}) and moves the other record's connections and pairing onto it. Nothing is merged automatically.
    </p>
    <div className="flex flex-wrap gap-2">
      <select aria-label="Duplicate device record" className={field + ' max-w-xs'} value={duplicateId} onChange={e => { setDuplicateId(e.target.value); setConfirming(false); }}>
        <option value="">Choose the duplicate record…</option>
        {others.map(record => <option key={record.instanceId} value={record.instanceId}>{record.name}{record.hostname ? ` · ${record.hostname}` : ''}{machine.possibleDuplicateInstanceIds?.includes(record.instanceId) ? ' · possible duplicate' : ''}</option>)}
      </select>
      {duplicate && !confirming ? <button className={button} disabled={busy} onClick={() => setConfirming(true)}>Merge into this device…</button> : null}
    </div>
    {confirming && duplicate ? <div className="grid gap-2 rounded-lg border border-border p-3 text-xs leading-5">
      <p>Merge <strong>{duplicate.name}</strong> into <strong>{machine.name}</strong>? Its connections, pairing and history move here; the duplicate record stays as a superseded alias, not deleted. The computer itself stays paired.</p>
      <div className="flex gap-2">
        <button className={button} disabled={busy} onClick={() => void merge()}>{busy ? 'Merging…' : 'Confirm merge'}</button>
        <button className={button} disabled={busy} onClick={() => setConfirming(false)}>Cancel</button>
      </div>
    </div> : null}
  </div>;
}
export function SettingsMachinesPanel({host}:{host:SettingsMachineHost}) {
  const [records,setRecords]=useState<SettingsMachine[]|null>(null);const [error,setError]=useState('');const [setup,setSetup]=useState<{machine?:SettingsMachine;connection?:SettingsMachineConnection}|null>(null);const [expanded,setExpanded]=useState<string|null>(null);const [busy,setBusy]=useState(false);const [checking,setChecking]=useState<string|null>(null);
  const [probe,setProbe]=useState<Record<string,{ok:true;checkedAt:number|null}|{ok:false;failure:SettingsMachineProbeFailure}>>({});
  const refresh=useCallback(async()=>{try{setRecords(await host.list());setError('');}catch(e){setError(e instanceof Error?e.message:String(e));}},[host]);
  useEffect(()=>{void refresh();const timer=window.setInterval(()=>void refresh(),30000);return()=>window.clearInterval(timer);},[refresh]);
  const verify=async(m:SettingsMachine,c:SettingsMachineConnection)=>{if(!host.verifyDevice)return;setChecking(c.connectionId);setError('');try{const result=await host.verifyDevice(m,c) as {checkedAt?:number|null}|undefined;setProbe(old=>({...old,[c.connectionId]:{ok:true,checkedAt:typeof result?.checkedAt==='number'?result.checkedAt:Math.floor(Date.now()/1000)}}));await refresh();window.dispatchEvent(new Event('agentsam:runtime-health-changed'));}catch(e){setProbe(old=>({...old,[c.connectionId]:{ok:false,failure:settingsMachineProbeFailure(e,c.connectionId)}}));await refresh();window.dispatchEvent(new Event('agentsam:runtime-health-changed'));}finally{setChecking(null);}};
  const remediate=async(m:SettingsMachine,c:SettingsMachineConnection,failure:SettingsMachineProbeFailure)=>{if(failure.remediation==='reenroll_device'||failure.remediation==='setup_device'||failure.remediation==='update_device'){setSetup({machine:m,connection:c});}else if(failure.remediation==='sign_in'){window.location.reload();}else if(failure.remediation==='enable_connection'){try{await host.update(c.connectionId,{isActive:true});await refresh();}catch(e){setError(e instanceof Error?e.message:String(e));}}else{await refresh();}};
  const remediationLabel=(failure:SettingsMachineProbeFailure)=>failure.remediation==='reenroll_device'?'Pair device again':failure.remediation==='setup_device'?'Finish setup':failure.remediation==='update_device'?'Update or re-pair':failure.remediation==='sign_in'?'Reload to sign in':failure.remediation==='enable_connection'?'Enable connection':failure.remediation==='refresh_devices'?'Refresh devices':null;
  return <section aria-label="Your devices" className="mx-auto grid w-full max-w-3xl gap-4"><header className="flex flex-wrap items-center justify-between gap-3"><div><h2 className="text-base font-semibold">Your devices</h2><p className="mt-1 text-xs text-muted-foreground">Computers available to your AgentSam account.</p></div><div className="flex gap-2"><button aria-label="Refresh devices" className={button} disabled={busy} onClick={async()=>{setBusy(true);await refresh();setBusy(false);}}><RefreshCw size={15} className={busy?'animate-spin':''}/>Refresh</button><button className={primary} onClick={()=>setSetup({})}><Plus size={16}/>Add device</button></div></header>
    {error?<p role="alert" className="rounded-lg border border-destructive/40 p-3 text-sm text-destructive">{error}</p>:null}
    <div className="overflow-hidden rounded-xl border border-border bg-card">{records===null?<div className="grid justify-items-center gap-2 p-8 text-xs text-muted-foreground"><Loader2 size={18} className="animate-spin"/>Loading devices</div>:records.length===0?<div className="grid justify-items-center gap-3 p-8 text-center"><Laptop size={28}/><strong className="text-sm">No devices yet</strong><p className="text-xs text-muted-foreground">Add a computer to get started.</p></div>:records.map(m=>{const cs=connections(m);const available=settingsMachineCheckedConnection(m);const checkable=available.runtimeAdapter==='agentsamd'&&available.isActive&&Boolean(available.endpointUrl)&&available.activeCredentials>0?available:undefined;const probeResult=probe[available.connectionId];const lastChecked=available.healthCheckedAt;const lastError=healthErrorCopy(available.healthError);const pending=cs.find(c=>c.runtimeAdapter==='agentsamd' && c.activeCredentials===0);const status=aggregateStatus(m);const Icon=m.substrate==='vm'?Server:Monitor;return <div key={m.instanceId} className="border-b border-border last:border-b-0"><div className="flex flex-wrap items-center gap-3 p-4"><Icon size={23} className="shrink-0 text-muted-foreground"/><div className="min-w-0 flex-1"><h3 className="truncate text-sm font-medium">{m.name}</h3>{m.hostname && m.hostname!==m.name ? <p className="text-xs text-muted-foreground">{m.hostname}</p>:null}<p className="mt-1 text-xs text-muted-foreground">{[m.platform,m.arch].filter(Boolean).join(' · ')||'Computer'} · {cs.length} {cs.length===1?'connection':'connections'}</p><div className="mt-1.5 flex items-center gap-1.5 text-xs text-muted-foreground"><span className={'size-1.5 rounded-full '+statusDot(status)}/>{status} · {m.lastSeenAt?'Last seen '+when(m.lastSeenAt):'Never connected'}{(m.possibleDuplicateInstanceIds?.length||0)>0?' · Possible duplicate record':''}</div></div>{checkable&&host.verifyDevice?<button className={button} disabled={checking!==null} onClick={()=>void verify(m,checkable)}>{checking===checkable.connectionId?'Checking…':'Check connection'}</button>:pending?<button className={button} onClick={()=>setSetup({machine:m,connection:pending})}>Pair device</button>:<button className={button} disabled={busy} onClick={()=>void refresh()}>Refresh status</button>}<button className={button} aria-expanded={expanded===m.instanceId} onClick={()=>setExpanded(old=>old===m.instanceId?null:m.instanceId)}><span>{expanded===m.instanceId?'Hide settings':'Settings'}</span><span className="sr-only">Details for {m.name}</span><ChevronDown size={16} className={expanded===m.instanceId?'rotate-180':''}/></button></div>{probeResult?(probeResult.ok?<p role="status" className="mx-4 mb-4 rounded-lg border border-emerald-500/40 p-3 text-xs leading-5">{m.name} · {labelFor(available)}: connection verified{probeResult.checkedAt?' · checked '+when(probeResult.checkedAt):''}.</p>:<div role="alert" className="mx-4 mb-4 grid gap-2 rounded-lg border border-destructive/40 p-3 text-xs leading-5"><p><strong>{m.name} · {labelFor(available)}:</strong> {probeResult.failure.message}</p>{probeResult.failure.checkedAt?<p className="text-muted-foreground">Checked {when(probeResult.failure.checkedAt)}</p>:null}<div className="flex flex-wrap gap-2">{probeResult.failure.retryable&&checkable&&host.verifyDevice?<button className={button} disabled={checking!==null} onClick={()=>void verify(m,checkable)}>{checking===checkable.connectionId?'Checking…':'Retry'}</button>:null}{remediationLabel(probeResult.failure)?<button className={button} onClick={()=>void remediate(m,available,probeResult.failure)}>{remediationLabel(probeResult.failure)}</button>:null}</div></div>):lastChecked?<p className="mx-4 mb-4 text-xs leading-5 text-muted-foreground">{m.name} · {labelFor(available)}: last checked {when(lastChecked)}{lastError?' · '+lastError:''}</p>:null}{expanded===m.instanceId?<>{cs.map(c=><ConnectionDetails key={c.connectionId} machine={m} c={c} host={host} refresh={refresh} onSetup={()=>setSetup({machine:m,connection:c})} onError={setError}/>)}<MergeDevice machine={m} records={records} host={host} refresh={refresh} onError={setError}/></>:null}</div>;})}</div>
    <div className="rounded-xl border border-border bg-card p-4"><h3 className="text-sm font-medium">Use your devices</h3><div className="mt-3 grid gap-3"><div className="flex items-center gap-3"><Monitor size={20} className="text-muted-foreground"/><div><strong className="text-sm font-medium">AgentSam on your computer</strong><p className="text-xs text-muted-foreground">Connect a device and select it when working.</p></div></div><div className="flex items-center gap-3"><Smartphone size={20} className="text-muted-foreground"/><div><strong className="text-sm font-medium">AgentSam on your phone</strong><p className="text-xs text-muted-foreground">Sign in with the same account to see your computers and check their connection. No runtime installation on your phone is needed.</p></div></div></div></div>
    {setup&&records?<SetupDialog host={host} machine={setup.machine} connection={setup.connection} records={records} refresh={refresh} onClose={()=>setSetup(null)}/>:null}
  </section>;
}
