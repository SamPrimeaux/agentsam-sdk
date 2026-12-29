import { useCallback, useEffect, useRef, useState } from 'react';
import { ArrowLeft, Check, ChevronDown, Copy, Laptop, Loader2, Monitor, Plus, RefreshCw, Server, Smartphone } from 'lucide-react';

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
  /** Non-secret ID of the enrollment that produced the active credential. */
  activeEnrollmentId?: string | null;
  connectionStatus?: SettingsMachineStatus;
  tunnel: { provider: string; publicUrl: string; status: string } | null;
};
export type SettingsMachine = SettingsMachineConnection & {
  instanceId: string; accountId?: string; status: string; hostname: string | null; platform: string | null; arch: string | null;
  hwModel?: string | null; identityKey?: string | null; possibleDuplicateInstanceIds?: string[];
  deviceStatus?: SettingsMachineStatus; bestConnectionId?: string;
  substrate: string; lastSeenAt: number | null; connections?: SettingsMachineConnection[];
};
export type SettingsMachineEnrollment = {
  accountId: string; instanceId: string; connectionId: string; enrollmentId: string;
  /** One-time secret returned by the authorized account host; never persisted by this UI. */
  code: string; expiresAt: number | null;
};
export type SettingsMachineAction = 'goodnight' | 'mute' | 'unmute' | 'quit_media' | 'sleep_display';
const quickActions: Array<[SettingsMachineAction, string]> = [['goodnight','Goodnight'],['mute','Mute'],['unmute','Unmute'],['quit_media','Quit music'],['sleep_display','Sleep screen']];
export type SettingsControllerLink = { accountId: string; instanceId: string; connectionId: string; name: string };
export type SettingsMachineActionResult =
  | { status: 'completed' }
  | { status: 'approval_required'; approvalId: string }
  | { status: 'approval_closed'; error: string };
function QuickActions({connectionId,run}:{connectionId:string;run:NonNullable<SettingsMachineHost['runAction']>}) {
  const [busy,setBusy]=useState<SettingsMachineAction|null>(null);
  const [note,setNote]=useState('');
  const pendingKey='agentsam.pending-machine-action.'+connectionId;
  const [pending,setPendingState]=useState<{action:SettingsMachineAction;id:string}|null>(()=>{try{
    const saved=JSON.parse(sessionStorage.getItem(pendingKey)||'null');
    return saved&&typeof saved.id==='string'&&quickActions.some(([action])=>action===saved.action)?saved:null;
  }catch{return null;}});
  const setPending=(value:{action:SettingsMachineAction;id:string}|null)=>{setPendingState(value);try{
    if(value)sessionStorage.setItem(pendingKey,JSON.stringify(value));else sessionStorage.removeItem(pendingKey);
  }catch{/* session preference only */}};
  const go=async(action:SettingsMachineAction,label:string)=>{
    if (busy || (pending && pending.action !== action)) return;
    setBusy(action);setNote('');
    try{
      const result=await run(connectionId,action,pending?.id);
      if(result.status==='approval_required'){setPending({action,id:result.approvalId});setNote('Approve the existing request in Approvals, then select Resume.');}
      else if(result.status==='approval_closed'){setPending(null);setNote('The approval was closed or expired. Start the action again if needed.');}
      else {setPending(null);setNote(`${label}: done`);}
    }catch(e){setNote(e instanceof Error?e.message:`${label} did not run`);}finally{setBusy(null);}
  };
  return <div className="flex flex-wrap items-center gap-2 px-4 pb-4">{quickActions.map(([action,label])=><button key={action} type="button" className={action==='goodnight'?primary:button} disabled={busy!==null||Boolean(pending&&pending.action!==action)} onClick={()=>void go(action,label)}>{busy===action?<Loader2 size={15} className="animate-spin"/>:null}{pending?.action===action?'Resume '+label:label}</button>)}{pending?<button className={button} disabled={busy!==null} onClick={()=>{setPending(null);setNote('Stopped waiting. The existing approval remains subject to its expiry.');}}>Stop waiting</button>:null}<span role="status" className="text-xs text-muted-foreground">{note}</span></div>;
}
export type SettingsMachineHost = {
  list: () => Promise<SettingsMachine[]>;
  update: (id: string, patch: { name?: string; isActive?: boolean; isDefault?: boolean; priority?: number }) => Promise<unknown>;
  setTunnel: (id: string, value: { provider?: string; publicUrl: string } | null) => Promise<unknown>;
  revoke: (id: string) => Promise<unknown>;
  remove: (id: string) => Promise<unknown>;
  setupCommand: (instanceId?: string, runtimeName?: string | null, enrollment?: SettingsMachineEnrollment) => string;
  /** Create an account-owned pending device and mint an expiring one-time code. */
  createEnrollment?: (name: string) => Promise<SettingsMachineEnrollment>;
  /** Reissue a code for this exact existing connection. Old access remains until redemption. */
  rotateEnrollment?: (connectionId: string) => Promise<SettingsMachineEnrollment>;
  /** Start a saved, exact account-owned pairing without minting a new code. */
  reconnectCommand?: (machine: SettingsMachine, connection: SettingsMachineConnection) => string | null;
  verifyDevice?: (machine: SettingsMachine, connection: SettingsMachineConnection) => Promise<unknown>;
  listProbeHistory?: (connectionId:string)=>Promise<ProbeHistoryEvent[] | ProbeHistoryResult>;
  /** One-tap controls on a Mac this account enrolled. */
  runAction?: (connectionId: string, action: SettingsMachineAction, approvalId?: string) => Promise<SettingsMachineActionResult>;
  issueControllerPairing?: (connectionId: string) => Promise<SettingsControllerLink & { code: string; expiresAt: number }>;
  redeemControllerPairing?: (code: string) => Promise<SettingsControllerLink>;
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
  message: string; reason: string; code?: string; grpcStatus?: number; retryable: boolean; remediation: string;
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
    code: typeof fields.code === 'string' ? fields.code : undefined,
    grpcStatus: typeof fields.grpcStatus === 'number' ? fields.grpcStatus : undefined,
    retryable: fields.retryable === true,
    remediation: typeof fields.remediation === 'string' ? fields.remediation : 'retry',
    connectionId: typeof fields.connectionId === 'string' ? fields.connectionId : connectionId,
    checkedAt: typeof fields.checkedAt === 'number' ? fields.checkedAt : null,
  };
}
const healthErrorCopy = (value?: string | null) => value ? (PROBE_COPY[value] || (value === 'runtime_token_rejected' ? PROBE_COPY.device_credential_invalid : null)) : null;
const statusDot = (status: string) => status === 'Online' || status === 'Verified online' || status === 'Reported online' ? 'bg-emerald-500' : status.startsWith('Paired') ? 'bg-primary' : 'bg-muted-foreground/50';
/**
 * Pairing proof must identify the exact code that the account host issued.
 * Device name, hostname, last-seen, existing active credentials and an
 * unrelated connection's heartbeat do not prove that this enrollment landed.
 */
export function settingsMachineEnrollmentMatch(records: SettingsMachine[], enrollment?: SettingsMachineEnrollment | null) {
  if (!enrollment?.instanceId || !enrollment.connectionId || !enrollment.enrollmentId) return null;
  const machine = records.find(m => m.instanceId === enrollment.instanceId);
  const connection = machine && connections(machine).find(c => c.connectionId === enrollment.connectionId);
  return machine && connection?.runtimeAdapter === 'agentsamd' && connection.activeCredentials > 0 &&
    connection.activeEnrollmentId === enrollment.enrollmentId
    ? { m: machine, c: connection } : null;
}

function SetupDialog({host, machine, connection, records, refresh, onClose}: {host: SettingsMachineHost; machine?: SettingsMachine; connection?: SettingsMachineConnection; records: SettingsMachine[]; refresh: () => Promise<void>; onClose: () => void}) {
  const ref = useRef<HTMLDialogElement>(null);
  const [step,setStep] = useState(0);
  const [os,setOs] = useState<'Windows'|'macOS'|'Linux'>(() => typeof navigator !== 'undefined' && /Mac/i.test(navigator.userAgent) ? 'macOS' : typeof navigator !== 'undefined' && /Win/i.test(navigator.userAgent) ? 'Windows' : 'Linux');
  const [error,setError] = useState('');
  const [name,setName] = useState(machine?.name || '');
  const [enrollment,setEnrollment] = useState<SettingsMachineEnrollment|null>(null);
  const [issuing,setIssuing] = useState(false);
  const [copied,setCopied] = useState(false);
  const [checking,setChecking] = useState(false);
  const [now,setNow] = useState(() => Date.now() / 1000);
  const canIssue = connection ? Boolean(host.rotateEnrollment) : Boolean(host.createEnrollment);
  const matched = settingsMachineEnrollmentMatch(records,enrollment);
  const pairingConfirmed = Boolean(matched);
  const verified = Boolean(matched && settingsMachineStatus(matched.m, matched.c) === 'Verified online');
  const expired = Boolean(enrollment?.expiresAt && enrollment.expiresAt <= now && !matched);
  // Only produce a code-bearing command after the account host has supplied
  // an exact account/device/connection enrollment. Never substitute a device.
  let command = '';
  let commandUnavailable = false;
  try {
    if (enrollment) command = host.setupCommand(enrollment.instanceId,connection?.runtimeName,enrollment);
    else if (!canIssue) command = host.setupCommand(machine?.instanceId,connection?.runtimeName);
  } catch { commandUnavailable = true; }
  useEffect(() => {const dialog=ref.current; if (dialog && !dialog.open) dialog.showModal(); return () => {if(dialog?.open) dialog.close();};},[]);
  useEffect(() => {if (step===0 || pairingConfirmed || expired) return; void refresh(); const timer=window.setInterval(()=>void refresh(),3500); return ()=>window.clearInterval(timer);},[step,refresh,pairingConfirmed,expired]);
  useEffect(() => {if (!enrollment || pairingConfirmed || expired) return; const timer=window.setInterval(()=>setNow(Date.now()/1000),1000); return ()=>window.clearInterval(timer);},[enrollment,pairingConfirmed,expired]);
  const issue = async () => {
    if (issuing) return;
    setIssuing(true);setError('');setCopied(false);
    try {
      const targetId = enrollment?.connectionId || connection?.connectionId;
      const next = targetId && host.rotateEnrollment ? await host.rotateEnrollment(targetId) :
        !targetId && host.createEnrollment && name.trim() ? await host.createEnrollment(name.trim()) : null;
      if (!next) throw new Error('Code generation is not available for this connection.');
      if (!next.accountId || !next.enrollmentId || !next.instanceId || !next.connectionId || !next.code || !next.expiresAt || next.expiresAt <= Date.now()/1000 ||
          (targetId && next.connectionId !== targetId) ||
          ((enrollment?.instanceId || machine?.instanceId) && next.instanceId !== (enrollment?.instanceId || machine?.instanceId))) {
        throw new Error('AgentSam did not return an expiring code for the selected account device. Refresh your devices before retrying.');
      }
      // Check the command formatter before exposing the one-time code.
      if (!host.setupCommand(next.instanceId,connection?.runtimeName,next)) throw new Error('The host could not prepare a pairing command. Refresh your devices before retrying.');
      setEnrollment(next);setNow(Date.now()/1000);setStep(1);await refresh();
    } catch(e) {setError(e instanceof Error ? e.message : 'Could not generate the pairing code. Refresh your devices before retrying.');}
    finally {setIssuing(false);}
  };
  const verify = async () => {if(!matched || !host.verifyDevice || !matched.c.endpointUrl || !matched.c.isActive) return;setChecking(true);setError('');try{await host.verifyDevice(matched.m,matched.c);await refresh();window.dispatchEvent(new Event('agentsam:runtime-health-changed'));}catch(e){setError(settingsMachineProbeFailure(e,matched.c.connectionId).message);}finally{setChecking(false);}};
  const copy = async () => {if(!command || expired || matched) return; try {await navigator.clipboard.writeText(command);setError('');setCopied(true);}catch {setError('Copy the command manually, then continue.');}};
  return <dialog ref={ref} onCancel={e=>{e.preventDefault();if(!issuing)onClose();}} aria-labelledby="device-setup-title" className="fixed inset-0 m-auto max-h-[90dvh] w-[calc(100%-2rem)] max-w-lg overflow-y-auto rounded-2xl border border-border bg-card p-0 text-foreground shadow-2xl backdrop:bg-black/60">
    <div className="grid gap-5 p-5 sm:p-6">
      <div className="flex items-center justify-between"><span className="text-xs font-medium text-muted-foreground">AgentSam Remote</span><button className="rounded-lg px-3 py-2 text-xs font-medium hover:bg-muted disabled:opacity-50" disabled={issuing} aria-label="Close setup" onClick={onClose}>Close</button></div>
      <div className="flex items-start gap-2">{['Authorize','Start on device','Verify'].map((title,i)=><div key={title} className="flex flex-1 items-center gap-2"><div className="grid flex-1 justify-items-center gap-1.5"><span className={'grid size-5 place-items-center rounded-full border text-[10px] '+(step>=i?'border-primary bg-primary text-primary-foreground':'border-border text-muted-foreground')}>{step>i?<Check size={12}/>:i+1}</span><span className={'text-center text-[10px] '+(step===i?'text-foreground':'text-muted-foreground')}>{title}</span></div>{i<2?<span className="mt-[-16px] h-px flex-1 bg-border"/>:null}</div>)}</div>
      <div className="grid gap-2"><h2 id="device-setup-title" className="text-xl font-semibold tracking-tight">{step===0?(connection?'Authorize this connection':'Add an execution host'):step===1?'Advanced terminal setup':'Verify your device'}</h2><p className="text-sm leading-5 text-muted-foreground">{step===0?'Authorize a runtime for this signed-in AgentSam account. Other accounts must authorize their own connections.':step===1?'Run the command on the computer you want to connect.':'Pairing and remote readiness are checked separately.'}</p></div>
      {step<2?<div className="grid grid-cols-3 gap-1 rounded-lg border border-border bg-background p-1" aria-label="Operating system">{(['Windows','macOS','Linux'] as const).map(value=><button key={value} aria-pressed={os===value} onClick={()=>setOs(value)} className={'min-h-9 rounded-md text-xs font-medium '+(os===value?'bg-muted text-foreground':'text-muted-foreground hover:bg-muted/50')}>{value}</button>)}</div>:null}
      {step===0?<>{machine && connection?<dl className="grid gap-2 rounded-lg border border-border p-3 text-xs"><div><dt className="text-muted-foreground">Account device record</dt><dd className="break-all font-medium">{machine.name} · {machine.instanceId}</dd></div><div><dt className="text-muted-foreground">Runtime connection</dt><dd className="break-all font-medium">{labelFor(connection)} · {connection.connectionId}</dd></div></dl>:canIssue?<label className="grid gap-2 text-sm font-medium">Device name<input className={field} value={name} onChange={e=>setName(e.target.value)} maxLength={80} placeholder="e.g. Office Mac" disabled={issuing}/></label>:null}
        {canIssue?<><p className="text-xs leading-5 text-muted-foreground">{connection?.activeCredentials?'This generates a replacement code for the selected connection. The current pairing stays valid until the replacement is redeemed.':'Generate a single-use pairing code that expires in 15 minutes.'}</p><button className={primary} disabled={issuing||(!connection&&!name.trim())} onClick={()=>void issue()}>{issuing?<Loader2 size={16} className="animate-spin"/>:null}{connection?.activeCredentials?'Generate replacement code':'Generate pairing code'}</button></>:<><p className="text-xs leading-5 text-muted-foreground">This host does not provide in-app pairing codes. Follow its runtime setup instructions.</p><button className={primary} disabled={!command||commandUnavailable} onClick={()=>setStep(1)}>Show setup command</button></>}
      </>:step===1?<><ol className="grid gap-3 text-sm"><li>{os==='macOS'?'Press ⌘ Space, type Terminal, and press Enter.':os==='Windows'?'Open Windows Terminal.':'Open your terminal application.'}</li><li>Run the command below. Requires Node.js; a fresh runtime installation may also require Go.</li></ol>
        {enrollment?<div className="grid gap-2 rounded-lg border border-border p-3 text-xs"><p className="break-all">Account: <strong>{enrollment.accountId}</strong></p><p className="break-all">Account device: <strong>{enrollment.instanceId}</strong></p><p className="break-all">Runtime connection: <strong>{enrollment.connectionId}</strong></p><p className="text-muted-foreground">One-time authorization expires {when(enrollment.expiresAt)}. Use it only on the intended computer. Do not share the code or command.</p></div>:null}
        {matched?<p role="status" className="rounded-lg border border-emerald-500/40 p-3 text-sm">This exact pairing has been redeemed.</p>:expired?<p role="status" className="rounded-lg border border-border p-3 text-sm">The pairing code expired. Generate another code for this same connection without adding a duplicate device.</p>:command&&!commandUnavailable?<><code className="select-all break-all rounded-lg border border-border bg-background p-3 text-xs leading-5">{command}</code><button className={primary} onClick={()=>void copy()}><Copy size={16}/>{copied?'Copy again':'Copy setup command'}</button>{copied?<p role="status" className="text-xs text-muted-foreground">Command copied.</p>:null}<p className="text-xs leading-5 text-muted-foreground">{enrollment?'Approve sign-in in the browser if prompted, using the account named above. The command authorizes that exact connection.':'Follow the terminal instructions to sign in and authorize.'}</p></>:<p role="alert" className="text-sm text-destructive">The host could not prepare a pairing command.</p>}
        {expired&&host.rotateEnrollment?<button className={primary} disabled={issuing} onClick={()=>void issue()}>{issuing?'Generating…':'Generate a new code'}</button>:null}
        {!expired?<button className={button} onClick={()=>setStep(2)}>{matched?'Check remote readiness':'Check pairing status'}</button>:null}
      </>:<><div className="grid justify-items-center gap-3 rounded-xl border border-border p-5 text-center"><Monitor size={32}/><strong className="text-sm">{matched?matched.m.name:expired?'Code expired':enrollment?'Waiting for this pairing':'Complete setup on your computer'}</strong><p className="text-xs leading-5 text-muted-foreground">{matched?(verified?'Online · connection verified':settingsMachineStatus(matched.m,matched.c)):expired?'No matching enrollment has been redeemed.':enrollment?'Only the enrollment issued for this account device and runtime connection can complete this step.':'This host cannot confirm a specific pairing code. Verify the runtime after setup from your device list.'}</p>{matched&&!verified?<p className="text-xs text-muted-foreground">This pairing is confirmed, but remote availability has not been verified.</p>:null}{enrollment&&!matched&&!expired?<Loader2 size={18} className="animate-spin text-muted-foreground"/>:null}</div>
        {matched&&matched.c.endpointUrl&&matched.c.isActive&&host.verifyDevice&&!verified?<button className={primary} disabled={checking} onClick={()=>void verify()}>{checking?'Checking…':'Verify remote access'}</button>:null}
        {expired&&host.rotateEnrollment?<button className={primary} disabled={issuing} onClick={()=>void issue()}>{issuing?'Generating…':'Generate a new code'}</button>:null}
        <button className={verified?primary:button} onClick={matched||!enrollment?onClose:()=>void refresh()}>{matched||!enrollment?'Done':'Check again'}</button>{!matched&&!expired?<button className={button} onClick={()=>setStep(1)}><ArrowLeft size={14}/>Back to command</button>:null}
      </>}
      {error?<p role="alert" className="text-xs leading-5 text-destructive">{error}</p>:null}
      {enrollment&&!matched?<p className="text-xs leading-5 text-muted-foreground">Closing this dialog does not revoke a device or a code. If setup is interrupted, find the pending account device in the list and generate a replacement code there.</p>:null}
    </div>
  </dialog>;
}
type ProbeHistoryEvent = { id:string; createdAt:number; outcome:string; durationMs:number|null; errorCode:string|null; dimensions?:{unavailable?:Record<string,string>} };
export type ProbeHistoryResult = { events: ProbeHistoryEvent[]; basin?: {status:"queried"|"unavailable"; reason:string|null; action:string|null; eventCount:number|null; eventIds:string[]} };
function ProbeHistory({host,connectionId}:{host:SettingsMachineHost;connectionId:string}) {
  const [events,setEvents]=useState<ProbeHistoryEvent[]|null>(null);
  const [busy,setBusy]=useState(false);
  const [error,setError]=useState('');
  const [basin,setBasin]=useState<ProbeHistoryResult['basin']>(undefined);
  if(!host.listProbeHistory) return null;
  const load=async()=>{setBusy(true);setError('');setBasin(undefined);setEvents(null);try{const result=await host.listProbeHistory!(connectionId);setEvents(Array.isArray(result)?result:result.events);setBasin(Array.isArray(result)?undefined:result.basin);}catch(e){setError(e instanceof Error?e.message:'Probe history unavailable');}finally{setBusy(false);}};
  return <div className="grid gap-2 rounded-lg border border-border p-3 text-xs">
    <div className="flex flex-wrap items-center justify-between gap-2"><strong>Probe history</strong><button className={button} disabled={busy} onClick={()=>void load()}>{busy?'Loading…':events?'Refresh history':'Load history'}</button></div>
    <p className="text-muted-foreground">Immediate account-scoped probe history. Basin results may lag the live mirror.</p>
    {basin?.status==="queried"?<div className="rounded-md bg-muted p-2"><strong>Basin queried</strong><p>{basin.eventCount} matching event IDs in the latest 100 results (last 30 days). {events?.filter(e=>basin.eventIds.includes(e.id)).length ?? 0} match this history.</p></div>:basin?.status==="unavailable"?<div role="status" className="rounded-md border border-border p-2"><strong>Basin unavailable</strong><p className="font-mono">{basin.reason}</p><p>{basin.action}</p></div>:null}
    {error?<p role="alert" className="text-destructive">{error}</p>:null}
    {events?.length===0?<p>No recorded verification events for this connection.</p>:null}
    {events?.length?<div className="grid divide-y divide-border">{events.map(e=><div className="grid gap-1 py-2" key={e.id}><div className="flex justify-between gap-2"><span>{when(e.createdAt)}</span><strong>{e.outcome}</strong></div><span className="font-mono break-all">{e.durationMs===null?e.dimensions?.unavailable?.hosted_roundtrip_ms||'measurement_unavailable':e.durationMs+' ms'}{e.errorCode?' · '+e.errorCode:''}</span><span className="font-mono text-muted-foreground break-all">{e.id}</span>{basin?.status==="queried"?<span className="text-muted-foreground">{basin.eventIds.includes(e.id)?"Matching warehouse row":"Not in the queried warehouse window"}</span>:null}</div>)}</div>:null}
  </div>;
}
function ConnectionDetails({machine,c,host,refresh,onSetup,onError}: {machine:SettingsMachine;c:SettingsMachineConnection;host:SettingsMachineHost;refresh:()=>Promise<void>;onSetup:()=>void;onError:(error:string)=>void}) {
  const [name,setName]=useState(c.name);const [priority,setPriority]=useState(String(c.priority));const [url,setUrl]=useState(c.tunnel?.publicUrl || c.endpointUrl || '');const [busy,setBusy]=useState(false);const [confirm,setConfirm]=useState<'revoke'|'remove'|null>(null);
  const run=async(action:()=>Promise<unknown>)=>{setBusy(true);try{await action();await refresh();setConfirm(null);}catch(e){onError(e instanceof Error?e.message:String(e));}finally{setBusy(false);}};
  const native=c.runtimeAdapter==='agentsamd';
  const unpaired=native && c.activeCredentials===0;
  const [showReconnect,setShowReconnect]=useState(false);
  const [reconnectCopied,setReconnectCopied]=useState(false);
  let reconnectCommand:string|null=null;
  try {if(native&&!unpaired&&host.reconnectCommand) reconnectCommand=host.reconnectCommand(machine,c);} catch {/* Invalid or unavailable account target: don't offer an unsafe command. */}
  const copyReconnect=async()=>{if(!reconnectCommand)return;try{await navigator.clipboard.writeText(reconnectCommand);setReconnectCopied(true);}catch{onError('Copy the reconnect command manually.');}};
  return <div className="grid gap-3 border-t border-border p-4"><div className="flex flex-wrap items-center justify-between gap-2"><div><strong className="text-sm">{labelFor(c)}</strong><p className="text-xs text-muted-foreground">{c.name} · {c.transport}</p><p className="break-all text-xs text-muted-foreground">Runtime connection: {c.connectionId}</p>{c.endpointUrl?<p className="break-all text-xs text-muted-foreground">Endpoint: {c.endpointUrl}</p>:null}<p className="mt-1 text-xs text-muted-foreground">{settingsMachineStatus(machine,c)}{c.isDefault?' · Default':''}</p></div><div className="flex flex-wrap gap-2">{reconnectCommand?<button className={button} aria-expanded={showReconnect} onClick={()=>{setShowReconnect(!showReconnect);setReconnectCopied(false);}}>Reconnect</button>:null}{native?<button className={button} onClick={onSetup}>{unpaired?'Pair runtime':'Repair pairing…'}</button>:null}</div></div>{showReconnect&&reconnectCommand?<div className="grid gap-2 rounded-lg border border-border p-3"><p className="text-xs leading-5 text-muted-foreground">Run this on the already-authorized computer. It targets the saved account device and runtime connection without generating a replacement credential. If the saved state is missing, review the terminal's recovery prompt before approving.</p><code className="select-all break-all rounded-lg bg-background p-3 text-xs">{reconnectCommand}</code><button className={button} onClick={()=>void copyReconnect()}><Copy size={14}/>{reconnectCopied?'Copied':'Copy reconnect command'}</button></div>:null}<details open className="group rounded-lg border border-border"><summary className="flex cursor-pointer list-none items-center justify-between px-3 py-2.5 text-xs font-medium">Connection settings<ChevronDown size={14} className="group-open:rotate-180"/></summary><div className="grid gap-3 border-t border-border p-3"><form className="flex gap-2" onSubmit={e=>{e.preventDefault();void run(()=>host.update(c.connectionId,{name:name.trim()}));}}><input aria-label="Connection name" className={field} maxLength={80} value={name} onChange={e=>setName(e.target.value)}/><button className={button} disabled={busy||!name.trim()||name.trim()===c.name}>Rename</button></form><form className="flex gap-2" onSubmit={e=>{e.preventDefault();void run(()=>host.update(c.connectionId,{priority:Number(priority)}));}}><input aria-label="Priority" className={field} type="number" min="0" max="1000" value={priority} onChange={e=>setPriority(e.target.value)}/><button className={button} disabled={busy||priority===String(c.priority)}>Save priority</button></form>{native?<form className="grid gap-2" onSubmit={e=>{e.preventDefault();void run(()=>host.setTunnel(c.connectionId,{publicUrl:url.trim(),provider:'custom'}));}}><label className="text-xs text-muted-foreground" htmlFor={'endpoint-'+c.connectionId}>Existing authorized HTTPS endpoint</label><input id={'endpoint-'+c.connectionId} className={field} type="url" value={url} onChange={e=>setUrl(e.target.value)} placeholder="https://…"/><div className="flex flex-wrap gap-2"><button className={button} disabled={busy||!url.trim()||!c.activeCredentials}>Save endpoint</button>{c.endpointUrl?<button type="button" className={button} disabled={busy} onClick={()=>void run(()=>host.setTunnel(c.connectionId,null))}>Clear endpoint</button>:null}</div></form>:null}<div className="flex flex-wrap gap-2">{!c.isDefault?<button className={button} disabled={busy||!c.isActive} onClick={()=>void run(()=>host.update(c.connectionId,{isDefault:true}))}>Make default</button>:null}<button className={button} disabled={busy||(!c.isActive&&native&&!c.endpointUrl)} onClick={()=>void run(()=>host.update(c.connectionId,{isActive:!c.isActive}))}>{c.isActive?'Disable':'Enable'}</button>{c.activeCredentials>0?<button className={button} disabled={busy} onClick={()=>setConfirm('revoke')}>Revoke access</button>:null}<button className={button+' text-destructive'} disabled={busy} onClick={()=>setConfirm('remove')}>Remove</button></div>{confirm?<div className="grid gap-2 rounded-lg border border-destructive/50 p-3 text-xs"><p>{confirm==='revoke'?'Revoke this runtime’s access?':'Remove this connection and its credentials?'}</p><div className="flex gap-2"><button className={button+' text-destructive'} disabled={busy} onClick={()=>void run(()=>confirm==='revoke'?host.revoke(c.connectionId):host.remove(c.connectionId))}>Confirm</button><button className={button} onClick={()=>setConfirm(null)}>Cancel</button></div></div>:null}</div></details></div>;
}

function MergeDevice({machine, records, host, refresh, onError}: {machine: SettingsMachine; records: SettingsMachine[]; host: SettingsMachineHost; refresh: () => Promise<void>; onError: (error: string) => void}) {
  const others = records.filter(record => record.instanceId !== machine.instanceId && record.substrate === machine.substrate);
  const suggested = others.find(record => machine.possibleDuplicateInstanceIds?.includes(record.instanceId));
  const [duplicateId, setDuplicateId] = useState('');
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
      {suggested ? `${suggested.name} has similar reported identity metadata. This is not proof of the same physical computer. ` : ''}
      Only merge if you have independently confirmed both records belong to the same physical device on this account. Different accounts need their own authorization. Nothing is merged automatically.
    </p>
    <div className="flex flex-wrap gap-2">
      <select aria-label="Duplicate device record" className={field + ' max-w-xs'} value={duplicateId} onChange={e => { setDuplicateId(e.target.value); setConfirming(false); }}>
        <option value="">Choose the duplicate record…</option>
        {others.map(record => <option key={record.instanceId} value={record.instanceId}>{record.name} · {record.instanceId}{machine.possibleDuplicateInstanceIds?.includes(record.instanceId) ? ' · possible duplicate' : ''}</option>)}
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
type ProbeEvidence = { report?: unknown; analytics?: { event_id?: string | null; basin?: { ok?: boolean; skipped?: string } } };
function ProbeMeasurementDetails({evidence}: {evidence: ProbeEvidence}) {
  const report = evidence.report as Record<string, unknown> | undefined;
  const tagged = report?.result_schema === 'agentsam.runtime.verify.v1';
  const groups = [['execution','duration_ms','Execution time',' ms'],['execution','exit_code','Exit code',''],['execution','output_bytes','Output',' bytes'],['execution','challenge_bytes','Challenge',' bytes'],['connectivity','duration_ms','Control-plane time',' ms'],['connectivity','http_status','Control-plane HTTP','']] as const;
  return <div className="mx-4 mb-4 grid gap-2 rounded-lg border border-border p-3 text-xs">
    <h4 className="font-medium">Verification evidence</h4>
    {tagged ? <dl className="grid grid-cols-2 gap-x-3 gap-y-1">{groups.map(([stage,key,label,unit])=>{
      const data = report?.[stage] as {unavailable?:Record<string,string>;[key:string]:unknown}|undefined;
      const value = data?.[key];
      return <div key={stage+key} className="min-w-0"><dt className="text-muted-foreground">{label}</dt><dd className="break-words font-mono">{typeof value==='number'?value+unit:data?.unavailable?.[key]||'measurement_unavailable'}</dd></div>;
    })}</dl> : <p className="text-muted-foreground">Measurement contract unavailable. Update the device runtime to get numeric evidence.</p>}
    <p className="text-muted-foreground">Basin: {evidence.analytics?.basin?.ok?'accepted by pipeline':evidence.analytics?.basin?.skipped||'projection not confirmed'}{evidence.analytics?.event_id?' · '+evidence.analytics.event_id:''}</p>
  </div>;
}
function ControllerPairing({host,records,onLinked}:{host:SettingsMachineHost;records:SettingsMachine[];onLinked:(id:string)=>void}) {
  const accountId=records[0]?.accountId||'';
  const storageKey=accountId?'agentsam.controller-target.'+accountId:'';
  const choices=records.flatMap(m=>m.substrate==='host'?connections(m).filter(c=>c.runtimeAdapter==='agentsamd'&&c.isActive&&Boolean(c.endpointUrl)&&c.activeCredentials>0).map(c=>({m,c})):[]);
  const [target,setTarget]=useState('');
  const [pin,setPin]=useState('');
  const [issued,setIssued]=useState<{code:string;expiresAt:number;name:string}|null>(null);
  const [linked,setLinked]=useState('');
  const [busy,setBusy]=useState(false);
  const [note,setNote]=useState('');
  const [now,setNow]=useState(()=>Math.floor(Date.now()/1000));
  const mobile=typeof navigator!=='undefined'&&(/iPhone|iPad|iPod|Android/i.test(navigator.userAgent)||(/Macintosh/i.test(navigator.userAgent)&&navigator.maxTouchPoints>1));
  useEffect(()=>{try{setLinked(storageKey?localStorage.getItem(storageKey)||'':'');}catch{setLinked('');}setIssued(null);setPin('');setNote('');},[storageKey]);
  useEffect(()=>{if(!issued)return;const timer=window.setInterval(()=>setNow(Math.floor(Date.now()/1000)),1000);return()=>window.clearInterval(timer);},[issued]);
  const selected=choices.find(({c})=>c.connectionId===linked);
  useEffect(()=>{onLinked(selected?.c.connectionId||'');},[selected?.c.connectionId,onLinked]);
  const issue=async()=>{if(!host.issueControllerPairing||!target||busy)return;setBusy(true);setNote('');setIssued(null);try{
    const value=await host.issueControllerPairing(target);
    if(value.accountId!==accountId||value.connectionId!==target||!/^\d{8}$/.test(value.code))throw Error('Pairing response did not match this account and computer.');
    setNow(Math.floor(Date.now()/1000));setIssued(value);
  }catch(e){setNote(e instanceof Error?e.message:String(e));}finally{setBusy(false);}};
  const redeem=async()=>{if(!host.redeemControllerPairing||busy)return;setBusy(true);setNote('');try{
    const value=await host.redeemControllerPairing(pin);
    if(value.accountId!==accountId||!choices.some(({m,c})=>m.instanceId===value.instanceId&&c.connectionId===value.connectionId))throw Error('Refresh your computers and create a new pairing code.');
    setLinked(value.connectionId);setPin('');try{if(storageKey)localStorage.setItem(storageKey,value.connectionId);}catch{/* preference only */}
    setNote('Computer linked to this client. Runtime access still follows your account policy.');
  }catch(e){setNote(e instanceof Error?e.message:String(e));}finally{setBusy(false);}};
  if(!host.issueControllerPairing||!host.redeemControllerPairing)return null;
  return <section className="grid gap-4 rounded-xl border border-border bg-card p-4" aria-label="Connect a controller">
    <div className="flex items-center gap-3"><Smartphone size={24}/><div><h3 className="text-sm font-semibold">Connect a phone or browser</h3><p className="text-xs text-muted-foreground">Link to an already enrolled computer. Both devices must be signed in to the same account; no terminal or runtime is needed on your phone.</p></div></div>
    {selected?<div className="grid gap-2 rounded-lg border border-border p-3"><div className="flex flex-wrap items-center justify-between gap-2"><div><strong className="text-sm">{selected.m.name}</strong><p className="text-xs text-muted-foreground">{settingsMachineStatus(selected.m,selected.c)}</p></div><button className={button} onClick={()=>{setLinked('');try{if(storageKey)localStorage.removeItem(storageKey);}catch{/* preference only */}}}>Unlink this client</button></div>{host.runAction&&(selected.m.platform==='macos'||selected.m.platform==='darwin')?<QuickActions key={selected.c.connectionId} connectionId={selected.c.connectionId} run={host.runAction}/>:null}</div>:linked?<p role="status" className="text-xs text-muted-foreground">The linked computer is not currently available. Check the computer connection below.</p>:null}
    {!mobile?<div className="grid gap-2"><label className="text-xs font-medium" htmlFor="controller-target">Computer to link</label><select id="controller-target" className={field} value={target} onChange={e=>{setTarget(e.target.value);setIssued(null);}}><option value="">Choose a computer</option>{choices.map(({m,c})=><option key={c.connectionId} value={c.connectionId}>{m.name} · {c.name}</option>)}</select><button className={primary} disabled={!target||busy} onClick={()=>void issue()}>Generate pairing code</button>{issued&&issued.expiresAt>now?<div className="grid gap-1 rounded-lg border border-border p-4 text-center"><p className="text-xs text-muted-foreground">Enter this code on the other signed-in device</p><strong className="select-all font-mono text-2xl tracking-widest">{issued.code.slice(0,4)}-{issued.code.slice(4)}</strong><p className="text-xs text-muted-foreground">Expires in {Math.max(0,issued.expiresAt-now)} seconds · single use</p></div>:issued?<p className="text-xs text-muted-foreground">Code expired. Generate a new one.</p>:null}</div>:null}
    <form className="grid gap-2" onSubmit={e=>{e.preventDefault();void redeem();}}><label className="text-xs font-medium" htmlFor="controller-code">Code from your computer</label><input id="controller-code" autoComplete="off" inputMode="numeric" className={field} placeholder="0000-0000" maxLength={9} value={pin} onChange={e=>setPin(e.target.value.replace(/[^0-9-]/g,''))}/><button className={button} disabled={busy||!/^\d{8}$/.test(pin.replace(/-/g,''))}>Link computer</button></form>
    {note?<p role="status" className="text-xs text-muted-foreground">{note}</p>:null}
  </section>;
}
export function SettingsMachinesPanel({host}:{host:SettingsMachineHost}) {
  const [records,setRecords]=useState<SettingsMachine[]|null>(null);const [error,setError]=useState('');const [setup,setSetup]=useState<{machine?:SettingsMachine;connection?:SettingsMachineConnection}|null>(null);const [expanded,setExpanded]=useState<string|null>(null);const [busy,setBusy]=useState(false);const [checking,setChecking]=useState<string|null>(null);
  const [probe,setProbe]=useState<Record<string,{ok:true;checkedAt:number|null;evidence:ProbeEvidence}|{ok:false;failure:SettingsMachineProbeFailure}>>({});
  const [linkedConnection,setLinkedConnection]=useState('');
  const requestSequence=useRef(0);
  const refresh=useCallback(async()=>{const sequence=++requestSequence.current;try{const next=await host.list();if(sequence===requestSequence.current){setRecords(next);setError('');}}catch(e){if(sequence===requestSequence.current)setError(e instanceof Error?e.message:String(e));}},[host]);
  useEffect(()=>{void refresh();const timer=window.setInterval(()=>void refresh(),30000);return()=>window.clearInterval(timer);},[refresh]);
  const verify=async(m:SettingsMachine,c:SettingsMachineConnection)=>{if(!host.verifyDevice)return;setChecking(c.connectionId);setError('');try{const result=await host.verifyDevice(m,c) as ({checkedAt?:number|null}&ProbeEvidence)|undefined;setProbe(old=>({...old,[c.connectionId]:{ok:true,checkedAt:typeof result?.checkedAt==='number'?result.checkedAt:null,evidence:result||{}}}));await refresh();window.dispatchEvent(new Event('agentsam:runtime-health-changed'));}catch(e){setProbe(old=>({...old,[c.connectionId]:{ok:false,failure:settingsMachineProbeFailure(e,c.connectionId)}}));await refresh();window.dispatchEvent(new Event('agentsam:runtime-health-changed'));}finally{setChecking(null);}};
  const remediate=async(m:SettingsMachine,c:SettingsMachineConnection,failure:SettingsMachineProbeFailure)=>{if(failure.remediation==='reenroll_device'||failure.remediation==='setup_device'||failure.remediation==='update_device'){setSetup({machine:m,connection:c});}else if(failure.remediation==='sign_in'){window.location.reload();}else if(failure.remediation==='enable_connection'){try{await host.update(c.connectionId,{isActive:true});await refresh();}catch(e){setError(e instanceof Error?e.message:String(e));}}else{await refresh();}};
  const remediationLabel=(failure:SettingsMachineProbeFailure)=>failure.remediation==='reenroll_device'?'Pair device again':failure.remediation==='setup_device'?'Finish setup':failure.remediation==='update_device'?'Update or re-pair':failure.remediation==='sign_in'?'Reload to sign in':failure.remediation==='enable_connection'?'Enable connection':failure.remediation==='refresh_devices'?'Refresh devices':null;
  return <section aria-label="Your devices" className="mx-auto grid w-full max-w-5xl min-w-0 gap-4"><header className="flex flex-wrap items-center justify-between gap-3"><div><h2 className="text-base font-semibold">Your devices</h2><p className="mt-1 text-xs text-muted-foreground">Devices authorized for this AgentSam account. The same physical computer may have separate authorizations on other accounts.</p></div><div className="flex flex-wrap gap-2"><button aria-label="Refresh devices" className={button} disabled={busy} onClick={async()=>{setBusy(true);await refresh();setBusy(false);}}><RefreshCw size={15} className={busy?'animate-spin':''}/>Refresh</button><button className={primary} onClick={()=>setSetup({})}><Plus size={16}/>Advanced: add execution host</button></div></header>
    {error?<p role="alert" className="rounded-lg border border-destructive/40 p-3 text-sm text-destructive">{error}</p>:null}
    {records?<ControllerPairing host={host} records={records} onLinked={setLinkedConnection}/>:null}
    <div className="overflow-hidden rounded-xl border border-border bg-card">{records===null?<div className="grid justify-items-center gap-2 p-8 text-xs text-muted-foreground"><Loader2 size={18} className="animate-spin"/>Loading devices</div>:records.length===0?<div className="grid justify-items-center gap-3 p-8 text-center"><Laptop size={28}/><strong className="text-sm">No devices yet</strong><p className="text-xs text-muted-foreground">Add a computer to get started.</p></div>:records.map(m=>{const cs=connections(m);const available=settingsMachineCheckedConnection(m);const checkable=available.runtimeAdapter==='agentsamd'&&available.isActive&&Boolean(available.endpointUrl)&&available.activeCredentials>0?available:undefined;const probeResult=probe[available.connectionId];const lastChecked=available.healthCheckedAt;const lastError=healthErrorCopy(available.healthError);const pending=cs.find(c=>c.runtimeAdapter==='agentsamd' && c.activeCredentials===0);const status=aggregateStatus(m);const Icon=m.substrate==='vm'?Server:Monitor;return <div key={m.instanceId} className="border-b border-border last:border-b-0"><div className="flex flex-wrap items-center gap-3 p-4"><Icon size={23} className="shrink-0 text-muted-foreground"/><div className="min-w-0 flex-1"><h3 className="break-words text-sm font-medium">{m.name}</h3><p className="break-all text-xs text-muted-foreground">Account device: {m.instanceId}</p>{m.hostname && m.hostname!==m.name ? <p className="text-xs text-muted-foreground">{m.hostname}</p>:null}<p className="mt-1 text-xs text-muted-foreground">{[m.platform,m.arch].filter(Boolean).join(' · ')||'Computer'} · {cs.length} {cs.length===1?'connection':'connections'}</p><div className="mt-1.5 flex flex-wrap items-center gap-1.5 text-xs text-muted-foreground"><span className={'size-1.5 rounded-full '+statusDot(status)}/>{status} · {m.lastSeenAt?'Last seen '+when(m.lastSeenAt):'Never connected'}{(m.possibleDuplicateInstanceIds?.length||0)>0?' · Similar device metadata':''}</div></div>{checkable&&host.verifyDevice?<button className={button} disabled={checking!==null} onClick={()=>void verify(m,checkable)}>{checking===checkable.connectionId?'Checking…':'Check connection'}</button>:pending?<button className={button} onClick={()=>setSetup({machine:m,connection:pending})}>Pair device</button>:<button className={button} disabled={busy} onClick={()=>void refresh()}>Refresh status</button>}<button className={button} aria-expanded={expanded===m.instanceId} onClick={()=>setExpanded(old=>old===m.instanceId?null:m.instanceId)}><span>{expanded===m.instanceId?'Hide settings':'Settings'}</span><span className="sr-only">Details for {m.name}</span><ChevronDown size={16} className={expanded===m.instanceId?'rotate-180':''}/></button></div>{probeResult?(probeResult.ok?<p role="status" className="mx-4 mb-4 rounded-lg border border-emerald-500/40 p-3 text-xs leading-5">{m.name} · {labelFor(available)}: connection verified{probeResult.checkedAt?' · checked '+when(probeResult.checkedAt):''}.</p>:<div role="alert" className="mx-4 mb-4 grid gap-2 rounded-lg border border-destructive/40 p-3 text-xs leading-5"><p><strong>{m.name} · {labelFor(available)}:</strong> {probeResult.failure.message}</p>{probeResult.failure.code?<p className="font-mono text-muted-foreground">{probeResult.failure.code}{probeResult.failure.grpcStatus!==undefined?" · gRPC "+probeResult.failure.grpcStatus:""}</p>:null}{probeResult.failure.checkedAt?<p className="text-muted-foreground">Checked {when(probeResult.failure.checkedAt)}</p>:null}<div className="flex flex-wrap gap-2">{probeResult.failure.retryable&&checkable&&host.verifyDevice?<button className={button} disabled={checking!==null} onClick={()=>void verify(m,checkable)}>{checking===checkable.connectionId?'Checking…':'Retry'}</button>:null}{remediationLabel(probeResult.failure)?<button className={button} onClick={()=>void remediate(m,available,probeResult.failure)}>{remediationLabel(probeResult.failure)}</button>:null}</div></div>):lastChecked?<p className="mx-4 mb-4 text-xs leading-5 text-muted-foreground">{m.name} · {labelFor(available)}: last checked {when(lastChecked)}{lastError?' · '+lastError:''}</p>:null}{probeResult?.ok?<ProbeMeasurementDetails evidence={probeResult.evidence}/>:null}{checkable&&checkable.connectionId!==linkedConnection&&host.runAction&&(m.platform==='darwin'||m.platform==='macos')?<QuickActions key={checkable.connectionId} connectionId={checkable.connectionId} run={host.runAction}/>:null}{expanded===m.instanceId?<>{cs.map(c=><div key={c.connectionId}><ConnectionDetails machine={m} c={c} host={host} refresh={refresh} onSetup={()=>setSetup({machine:m,connection:c})} onError={setError}/>{c.runtimeAdapter==="agentsamd"?<div className="mx-4 mb-4"><ProbeHistory host={host} connectionId={c.connectionId}/></div>:null}</div>)}<MergeDevice machine={m} records={records} host={host} refresh={refresh} onError={setError}/></>:null}</div>;})}</div>
    <div className="rounded-xl border border-border bg-card p-4"><h3 className="text-sm font-medium">Use your devices</h3><div className="mt-3 grid gap-3"><div className="flex items-center gap-3"><Monitor size={20} className="text-muted-foreground"/><div><strong className="text-sm font-medium">AgentSam on your computer</strong><p className="text-xs text-muted-foreground">Connect a device and select it when working.</p></div></div><div className="flex items-center gap-3"><Smartphone size={20} className="text-muted-foreground"/><div><strong className="text-sm font-medium">AgentSam on your phone</strong><p className="text-xs text-muted-foreground">Sign in with the same account to see your computers and check their connection. No runtime installation on your phone is needed.</p></div></div></div></div>
    {setup&&records?<SetupDialog host={host} machine={setup.machine} connection={setup.connection} records={records} refresh={refresh} onClose={()=>setSetup(null)}/>:null}
  </section>;
}
