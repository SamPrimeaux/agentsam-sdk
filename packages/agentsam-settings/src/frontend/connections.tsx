import { useCallback, useEffect, useRef, useState, type CSSProperties, type ReactNode } from 'react';
import { ArrowRight, Check, ChevronDown, Copy, Globe2, Laptop, Link2, Loader2, Monitor, Plus, RefreshCw, Server, ShieldCheck, Smartphone, X } from 'lucide-react';
import { renderSVG } from 'uqr';
import {
  settingsMachineAggregateStatus, settingsMachineCheckedConnection, settingsMachineProbeFailure, settingsMachineStatus, groupSettingsMachines,
  type SettingsMachine, type SettingsMachineConnection,
} from './machines';
import type { SettingsAccountSession } from '../contracts/account';

export type SettingsConnectionLink = { accountId: string; instanceId: string; connectionId: string; name: string };
export type SettingsConnectionInvite = SettingsConnectionLink & { code: string; expiresAt: number; verificationUrl: string };
export type SettingsConnectionsHost = {
  listComputers: () => Promise<SettingsMachine[]>;
  updateComputer: (connectionId: string, patch: { isActive?: boolean; isDefault?: boolean }) => Promise<unknown>;
  checkComputer: (machine: SettingsMachine, connection: SettingsMachineConnection) => Promise<unknown>;
  createInvite: (connectionId: string) => Promise<SettingsConnectionInvite>;
  inviteStatus: (code: string) => Promise<{ status: 'waiting' | 'connected' | 'expired'; device: string | null }>;
  acceptInvite: (code: string) => Promise<SettingsConnectionLink>;
  listDevices: () => Promise<SettingsAccountSession[]>;
  signOutDevice: (sessionId: string) => Promise<unknown>;
  /** Enrollment, credentials and diagnostics for computers not set up yet. */
  openComputerSetup: () => void;
  openWorkspace: () => void;
  /** Open a terminal on the exact host selected and verified by this invitation. */
  openTerminal?: (link: SettingsConnectionLink, connection: SettingsMachineConnection) => void;
};

const button = 'inline-flex min-h-11 sm:min-h-9 shrink-0 items-center justify-center gap-2 rounded-lg border border-border px-3 text-[13px] font-medium transition-colors hover:bg-muted focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring disabled:pointer-events-none disabled:opacity-50';
const primary = 'inline-flex min-h-11 sm:min-h-9 shrink-0 items-center justify-center gap-2 rounded-lg bg-primary px-3.5 text-[13px] font-medium text-primary-foreground transition-opacity hover:opacity-90 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring disabled:pointer-events-none disabled:opacity-50';
const iconButton = 'grid size-11 sm:size-9 shrink-0 place-items-center rounded-lg text-muted-foreground transition-colors hover:bg-muted hover:text-foreground focus-visible:outline-2 focus-visible:outline-ring disabled:opacity-50';

const errorText = (error: unknown) => error instanceof Error ? error.message : 'Something went wrong. Try again.';
const now = () => Math.floor(Date.now() / 1000);

/** Eight digits, however they were typed or pasted. */
export function normalizeConnectionCode(value: string): string {
  return value.replace(/\D/g, '').slice(0, 8);
}

/** The connection another device would use to reach this computer, if it has one. */
export function reachableConnection(machine: SettingsMachine): SettingsMachineConnection | null {
  const connection = settingsMachineCheckedConnection(machine);
  return ['host', 'vm'].includes(machine.substrate) && connection?.runtimeAdapter === 'agentsamd'
    && connection.isActive && Boolean(connection.endpointUrl) && connection.activeCredentials > 0 ? connection : null;
}

/** A paired connection that is switched off, so it can be switched back on. */
function pausedConnection(machine: SettingsMachine): SettingsMachineConnection | null {
  if (reachableConnection(machine) || !['host', 'vm'].includes(machine.substrate)) return null;
  return (machine.connections?.length ? machine.connections : [machine]).find(connection =>
    connection.runtimeAdapter === 'agentsamd' && !connection.isActive && Boolean(connection.endpointUrl)
    && connection.activeCredentials > 0) ?? null;
}

export function connectedDeviceName(session: SettingsAccountSession): string {
  if (session.type === 'desktop') return session.deviceName || 'AgentSam app';
  const device = session.deviceName || session.device;
  if (device && session.browser) return `${session.browser} on ${device}`;
  return device || session.browser || 'Web browser';
}

function lastActive(unix: number | null): string {
  if (!unix) return 'Activity not recorded';
  const seconds = Math.max(0, now() - unix);
  if (seconds < 90) return 'Active now';
  if (seconds < 3600) return `Active ${Math.round(seconds / 60)} min ago`;
  if (seconds < 86400) return `Active ${Math.round(seconds / 3600)} h ago`;
  return `Active ${new Date(unix * 1000).toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' })}`;
}

const onlineDot = (status: string) => status === 'Verified online'
  ? 'bg-emerald-500' : status.startsWith('Paired') ? 'bg-primary' : 'bg-muted-foreground/50';
const ComputerIcon = ({ machine }: { machine: SettingsMachine }) => machine.substrate === 'vm'
  ? <Server size={19} aria-hidden="true" /> : <Monitor size={19} aria-hidden="true" />;

function Row({ icon, title, detail, children }: { icon: ReactNode; title: ReactNode; detail: ReactNode; children?: ReactNode }) {
  return <div className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-2 rounded-xl border border-border bg-card p-3 sm:p-4">
    <span className="grid size-10 shrink-0 place-items-center rounded-lg bg-muted text-muted-foreground">{icon}</span>
    <div className="min-w-0 flex-1 basis-32"><p className="break-words text-[13px] font-medium">{title}</p><div className="mt-0.5 flex flex-wrap items-center gap-1.5 text-xs text-muted-foreground">{detail}</div></div>
    <div className="flex min-w-0 max-w-full flex-wrap items-center gap-2">{children}</div>
  </div>;
}

/** Names an icon-only control on hover and keyboard focus. */
function Tooltip({ text, className = '', children }: { text: string; className?: string; children: ReactNode }) {
  return <span className={'group/tip inline-flex ' + (className || 'relative')}>{children}
    <span aria-hidden="true" className="pointer-events-none absolute right-0 top-full z-10 mt-1.5 whitespace-nowrap rounded-md border border-border bg-popover px-2 py-1 text-[11px] font-medium text-popover-foreground opacity-0 shadow-md transition-opacity group-hover/tip:opacity-100 group-has-[:focus-visible]/tip:opacity-100">{text}</span>
  </span>;
}

function Switch({ checked, disabled, label, onChange }: { checked: boolean; disabled?: boolean; label: string; onChange: (next: boolean) => void }) {
  return <Tooltip text={checked ? 'Turn off' : 'Turn on'}><button type="button" role="switch" aria-checked={checked} aria-label={label} disabled={disabled} onClick={() => onChange(!checked)}
    className={'relative h-6 w-10 shrink-0 rounded-full border transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring disabled:opacity-50 ' + (checked ? 'border-primary bg-primary' : 'border-border bg-muted')}>
    <span className={'absolute top-[3px] size-4 rounded-full transition-[left] ' + (checked ? 'left-[19px] bg-primary-foreground' : 'left-[3px] bg-muted-foreground')} />
  </button></Tooltip>;
}

function Section({ title, description, action, children }: { title: string; description: string; action?: ReactNode; children: ReactNode }) {
  return <section className="mt-7 grid min-w-0 gap-2 first:mt-0">
    <header className="flex min-w-0 flex-wrap items-center justify-between gap-3 pb-1"><div className="min-w-0"><h2 className="text-sm font-semibold">{title}</h2><p className="mt-0.5 text-xs text-muted-foreground">{description}</p></div>{action}</header>
    {children}
  </section>;
}

function Dialog({ title, artworkUrl, markUrl, visual, onClose, children }: {
  title: string; artworkUrl?: string; markUrl?: string; visual: ReactNode; onClose: () => void; children: ReactNode;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const dialog = ref.current;
    if (dialog && !dialog.open) dialog.showModal();
    // Start in the code field when there is one, otherwise on the dialog itself rather than its Close button.
    (dialog?.querySelector<HTMLElement>('input:not(:disabled)') ?? dialog)?.focus();
    return () => { if (dialog?.open) dialog.close(); };
  }, []);
  return <dialog ref={ref} tabIndex={-1} aria-labelledby="connection-dialog-title" onCancel={event => { event.preventDefault(); onClose(); }}
    onClick={event => { if (event.target === ref.current) onClose(); }}
    className="fixed inset-0 m-auto max-h-[92dvh] w-[calc(100%-2rem)] max-w-[480px] overflow-y-auto outline-none rounded-[20px] border border-border bg-card p-0 text-foreground shadow-2xl backdrop:bg-black/60 backdrop:backdrop-blur-sm">
    <div className="relative flex h-24 sm:h-32 items-center justify-center gap-4 bg-[#0b0d11] bg-[image:var(--connection-art)] bg-cover bg-center text-white/85" style={{ '--connection-art': artworkUrl ? `url("${artworkUrl}")` : 'none' } as CSSProperties}>
      {markUrl ? <img src={markUrl} alt="" className="h-9 w-auto" /> : null}
      {markUrl ? <span aria-hidden="true" className="flex gap-1.5">{['', '[animation-delay:220ms]', '[animation-delay:440ms]'].map(delay => <i key={delay} className={'size-1 rounded-full bg-white/60 motion-safe:animate-pulse ' + delay} />)}</span> : null}
      {visual}
      <Tooltip text="Close" className="absolute right-3 top-3"><button type="button" aria-label="Close" onClick={onClose} className="grid size-9 place-items-center rounded-full bg-black/40 text-white/80 hover:bg-black/60 hover:text-white focus-visible:outline-2 focus-visible:outline-white"><X size={17} /></button></Tooltip>
    </div>
    <div className="grid gap-4 p-5 sm:p-6"><h2 id="connection-dialog-title" className="text-balance text-center text-lg font-semibold tracking-tight">{title}</h2>{children}</div>
  </dialog>;
}

/** Always dark on white with a full quiet zone, whatever the theme: cameras need the contrast. */
function QrCode({ value }: { value: string }) {
  const svg = renderSVG(value, { ecc: 'M', border: 4, pixelSize: 8, whiteColor: '#ffffff', blackColor: '#0b0d11' });
  return <img alt="QR code. Scan it with your phone's camera." width={240} height={240} className="h-auto max-w-full rounded-lg bg-white [image-rendering:pixelated]" src={`data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`} />;
}

function InviteDialog({ host, computers, initialTarget, artworkUrl, markUrl, onClose, onConnected }: {
  host: SettingsConnectionsHost; computers: Array<{ machine: SettingsMachine; connection: SettingsMachineConnection }>;
  initialTarget?: string; artworkUrl?: string; markUrl?: string; onClose: () => void; onConnected: () => void;
}) {
  const [kind, setKind] = useState<'phone' | 'computer'>('phone');
  const [target, setTarget] = useState(() => (computers.find(item => item.connection.connectionId === initialTarget) ?? computers.find(item => item.connection.isDefault) ?? computers[0]).connection.connectionId);
  const [invite, setInvite] = useState<SettingsConnectionInvite | null>(null);
  const [state, setState] = useState<'loading' | 'waiting' | 'connected' | 'expired' | 'failed'>('loading');
  const [device, setDevice] = useState('');
  const [error, setError] = useState('');
  const [copied, setCopied] = useState(false);
  const [left, setLeft] = useState(0);
  const [pollError, setPollError] = useState(false);
  const sequence = useRef(0);

  const create = useCallback(async () => {
    const request = ++sequence.current;
    setState('loading'); setError(''); setPollError(false); setCopied(false); setInvite(null);
    try {
      const next = await host.createInvite(target);
      if (request !== sequence.current) return;
      if (next.connectionId !== target || !/^\d{8}$/.test(next.code) || !/^https?:\/\//.test(next.verificationUrl)) throw new Error('AgentSam could not create a code for this computer. Try again.');
      const url = new URL(next.verificationUrl);
      if ((url.protocol !== 'https:' && !['localhost', '127.0.0.1'].includes(url.hostname)) || url.username || url.password || url.searchParams.get('code') !== next.code || !Number.isFinite(next.expiresAt)) throw new Error('The invitation URL or expiry is invalid. Try again.');
      setInvite(next); setLeft(Math.max(0, next.expiresAt - now())); setState(next.expiresAt > now() ? 'waiting' : 'expired');
    } catch (caught) {
      if (request === sequence.current) { setError(errorText(caught)); setState('failed'); }
    }
  }, [host, target]);
  useEffect(() => { void create(); return () => { sequence.current += 1; }; }, [create]);

  useEffect(() => {
    if (state !== 'waiting' || !invite) return;
    let stopped = false;
    const clock = window.setInterval(() => {
      const remaining = Math.max(0, invite.expiresAt - now());
      setLeft(remaining);
      if (!remaining) setState('expired');
    }, 1000);
    let poll: number | undefined;
    const checkStatus = async () => {
      try {
        const result = await host.inviteStatus(invite.code);
        if (stopped) return;
        setPollError(false);
        if (result.status === 'connected') {
          setDevice(result.device || 'Another device'); setState('connected'); onConnected(); return;
        }
        if (result.status === 'expired') { setState('expired'); return; }
      } catch { if (!stopped) setPollError(true); }
      if (!stopped) poll = window.setTimeout(checkStatus, 2500);
    };
    void checkStatus();
    return () => { stopped = true; window.clearInterval(clock); window.clearTimeout(poll); };
  }, [state, invite, host, onConnected]);

  const name = (() => { const machine = computers.find(item => item.connection.connectionId === target)?.machine; return machine?.hostname || machine?.name || 'your computer'; })();
  const code = invite ? `${invite.code.slice(0, 4)}-${invite.code.slice(4)}` : '';
  const copy = async () => {
    try { await navigator.clipboard.writeText(kind === 'phone' && invite ? invite.verificationUrl : code); setCopied(true); } catch { setError('Select the code to copy it.'); }
  };
  return <Dialog artworkUrl={artworkUrl} markUrl={markUrl} onClose={onClose}
    visual={kind === 'phone' ? <Smartphone size={44} strokeWidth={1.25} aria-hidden="true" /> : <Laptop size={48} strokeWidth={1.25} aria-hidden="true" />}
    title={state === 'connected' ? `${device} accepted the invitation` : `Connect to ${name}`}>
    {state === 'connected' ? <div className="grid justify-items-center gap-4 text-center">
      <span className="grid size-12 place-items-center rounded-full bg-emerald-500/15 text-emerald-500"><Check size={24} aria-hidden="true" /></span>
      <p role="status" className="text-[13px] text-muted-foreground">The code was redeemed for {name}. This confirms account sign-in and computer selection, not a working remote session. On that device, check the computer’s connection and then open a terminal to prove execution.</p>
      <button type="button" className={primary + ' w-full'} onClick={onClose}>Done</button>
    </div> : <>
      {computers.length > 1 ? <label className="grid gap-1.5 text-xs text-muted-foreground">Computer to connect to
        <select value={target} onChange={event => setTarget(event.target.value)} className="min-h-10 w-full rounded-lg border border-border bg-background px-3 text-[13px] text-foreground">
          {computers.map(({ machine, connection }) => <option key={connection.connectionId} value={connection.connectionId}>{machine.hostname || machine.name}</option>)}
        </select></label> : null}
      <div className="grid grid-cols-2 gap-1 rounded-full bg-muted p-1" role="group" aria-label="What are you connecting?">
        {([['phone', 'Phone'], ['computer', 'Computer']] as const).map(([value, label]) => <button key={value} type="button" aria-pressed={kind === value} onClick={() => { setKind(value); setCopied(false); }}
          className={'min-h-9 rounded-full border text-[13px] font-medium transition-colors focus-visible:outline-2 focus-visible:outline-ring ' + (kind === value ? 'border-border bg-card text-foreground shadow-sm' : 'border-transparent text-muted-foreground hover:text-foreground')}>{label}</button>)}
      </div>
      <div className="grid min-h-[248px] min-w-0 place-items-center rounded-xl border border-border bg-background/50 p-4">
        {state === 'loading' ? <Loader2 size={22} className="animate-spin text-muted-foreground" aria-label="Creating a code" />
          : state === 'waiting' && invite ? (kind === 'phone' ? <QrCode value={invite.verificationUrl} />
            : <strong className="select-all whitespace-nowrap font-mono text-[clamp(1.3rem,6vw,2rem)] font-semibold tabular-nums tracking-[0.09em]">{code}</strong>)
          : <div className="grid justify-items-center gap-3 text-center"><p role="status" className="text-[13px] text-muted-foreground">{state === 'expired' ? 'This code expired.' : error}</p><button type="button" className={primary} onClick={() => void create()}>New code</button></div>}
      </div>
      {state === 'waiting' ? <div className="flex items-center justify-between gap-2 text-xs text-muted-foreground">
        <span className="flex items-center gap-2"><Loader2 size={13} className="animate-spin" aria-hidden="true" />{pollError ? 'Status unavailable · retrying' : 'Waiting for device'} · expires in {Math.floor(left / 60)}:{String(left % 60).padStart(2, '0')}</span>
        <span className="flex"><Tooltip text={copied ? 'Copied' : kind === 'phone' ? 'Copy pairing link' : 'Copy code'}><button type="button" aria-label={kind === 'phone' ? 'Copy pairing link' : 'Copy code'} className={iconButton} onClick={() => void copy()}>{copied ? <Check size={16} /> : <Copy size={16} />}</button></Tooltip><Tooltip text="New code"><button type="button" aria-label="New code" className={iconButton} onClick={() => void create()}><RefreshCw size={16} /></button></Tooltip></span>
      </div> : null}
      {error && state === 'waiting' ? <p role="alert" className="text-center text-xs text-destructive">{error}</p> : null}
      {state === 'waiting' && invite && kind === 'phone' ? <a className={button + ' w-full'} href={invite.verificationUrl} target="_blank" rel="noopener noreferrer"><Link2 size={15} /> Open pairing link</a> : null}
      <p className="text-balance text-center text-xs leading-5 text-muted-foreground">{kind === 'phone'
        ? <>Scan with your phone’s camera, open the link, sign in to the same account, then confirm the code. Alternatively, copy the link or enter <strong className="select-all font-mono text-foreground">{code || 'the code'}</strong> on your phone.</>
        : <>On the other computer, sign in to this same account, open <strong className="font-medium text-foreground">Settings › Connections › Your computers</strong> and choose <strong className="font-medium text-foreground">Enter code</strong>.</>}</p>
    </>}
  </Dialog>;
}

/** Eight visible cells over one real input, so paste, autofill and screen readers just work. */
function CodeInput({ value, disabled, onChange }: { value: string; disabled: boolean; onChange: (next: string) => void }) {
  const [focused, setFocused] = useState(false);
  return <div className="relative">
    <div aria-hidden="true" className="flex items-center justify-center gap-1 sm:gap-1.5">
      {Array.from({ length: 8 }, (_, index) => <span key={index} className="contents">
        {index === 4 ? <span className="px-0.5 text-muted-foreground">-</span> : null}
        <span className={'grid h-12 min-w-0 max-w-10 flex-1 place-items-center rounded-lg border bg-background font-mono text-xl font-medium transition-colors ' + (focused && index === Math.min(value.length, 7) ? 'border-primary ring-1 ring-primary' : 'border-border')}>{value[index] ?? ''}</span>
      </span>)}
    </div>
    <input aria-label="8-digit code" inputMode="numeric" autoComplete="one-time-code" disabled={disabled} value={value}
      onFocus={() => setFocused(true)} onBlur={() => setFocused(false)} onChange={event => onChange(normalizeConnectionCode(event.target.value))}
      className="absolute inset-0 size-full cursor-text bg-transparent text-[16px] text-transparent caret-transparent opacity-[0.01] outline-none" />
  </div>;
}

function EnterCodeDialog({ host, computers, initialCode, artworkUrl, markUrl, onClose, onConnected }: {
  host: SettingsConnectionsHost; computers: SettingsMachine[]; initialCode?: string; artworkUrl?: string; markUrl?: string;
  onClose: () => void; onConnected: () => Promise<void>;
}) {
  const [code, setCode] = useState(() => normalizeConnectionCode(initialCode ?? ''));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [linked, setLinked] = useState<SettingsConnectionLink | null>(null);
  const [check, setCheck] = useState<{ state: 'checking' | 'online' | 'offline'; message?: string }>({ state: 'checking' });
  const [madeDefault, setMadeDefault] = useState(false);
  const [verifiedRoute, setVerifiedRoute] = useState<SettingsMachineConnection | null>(null);
  const machine = linked ? computers.find(item => item.instanceId === linked.instanceId) : undefined;
  const connection = machine && linked ? (machine.connections?.length ? machine.connections : [machine]).find(item => item.connectionId === linked.connectionId) : undefined;

  const verify = useCallback(async (link: SettingsConnectionLink) => {
    setCheck({ state: 'checking' }); setVerifiedRoute(null);
    const records = groupSettingsMachines(await host.listComputers());
    const target = records.find(item => item.instanceId === link.instanceId);
    const route = target && (target.connections?.length ? target.connections : [target]).find(item => item.connectionId === link.connectionId);
    if (!target || !route) throw new Error('That computer is no longer on your account.');
    await host.checkComputer(target, route);
    setVerifiedRoute(route); setCheck({ state: 'online' });
  }, [host]);
  const accept = useCallback(async (value: string) => {
    setBusy(true); setError('');
    let link: SettingsConnectionLink;
    try { link = await host.acceptInvite(value); }
    catch (caught) { setError(errorText(caught)); setBusy(false); return; }
    setLinked(link); setBusy(false);
    try { await verify(link); }
    catch (caught) { setCheck({ state: 'offline', message: settingsMachineProbeFailure(caught, link.connectionId).message }); }
    await onConnected();
  }, [host, onConnected, verify]);
  // A scanned or pasted code is only a selection; the user confirms redemption explicitly.
  const makeDefault = async () => {
    if (!linked) return;
    setBusy(true); setError('');
    try { await host.updateComputer(linked.connectionId, { isDefault: true }); setMadeDefault(true); await onConnected(); }
    catch (caught) { setError(errorText(caught)); } finally { setBusy(false); }
  };

  return <Dialog artworkUrl={artworkUrl} markUrl={markUrl} onClose={onClose} visual={<Monitor size={48} strokeWidth={1.25} aria-hidden="true" />}
    title={linked ? `Invitation accepted for ${linked.name}` : 'Connect to a computer'}>
    {linked ? <div className="grid gap-4 text-center">
      <p role="status" className="flex items-center justify-center gap-2 text-[13px] text-muted-foreground">
        {check.state === 'checking' ? <><Loader2 size={14} className="animate-spin" aria-hidden="true" />Checking that it’s online…</>
          : check.state === 'online' ? <><Check size={15} className="text-emerald-500" aria-hidden="true" />Host verified by AgentSam</> : check.message}
      </p>
      {check.state === 'offline' ? <button type="button" className={button} onClick={() => void verify(linked).catch(caught => setCheck({ state: 'offline', message: settingsMachineProbeFailure(caught, linked.connectionId).message }))}>Check again</button> : null}
      {error ? <p role="alert" className="text-xs text-destructive">{error}</p> : null}
      <p className="text-xs leading-5 text-muted-foreground">A verified host is not an active terminal session. Open a terminal on this computer to confirm execution from your device.</p>
      <button type="button" className={primary + ' w-full'} disabled={check.state !== 'online' || !verifiedRoute} onClick={() => { if (host.openTerminal && verifiedRoute) host.openTerminal(linked, verifiedRoute); else host.openWorkspace(); }}>{host.openTerminal ? 'Open terminal on this computer' : 'Open AgentSam'}</button>
      {madeDefault || connection?.isDefault ? <p className="text-xs text-muted-foreground">AgentSam uses this computer by default.</p>
        : <button type="button" className={button + ' w-full'} disabled={busy} onClick={() => void makeDefault()}>Use this computer by default</button>}
    </div> : <>
      <ol className="grid gap-2 text-[13px] leading-5 text-muted-foreground [counter-reset:step]">
        <li>1. On the computer, sign in to AgentSam with this account.</li>
        <li>2. Open <strong className="font-medium text-foreground">Settings › Connections</strong> and choose <strong className="font-medium text-foreground">Add</strong>, then <strong className="font-medium text-foreground">Computer</strong>.</li>
        <li>3. Enter the 8-digit code it shows.</li>
      </ol>
      <CodeInput value={code} disabled={busy} onChange={next => { setCode(next); setError(''); }} />
      <div className="min-h-5 text-center text-xs">{busy ? <span role="status" className="text-muted-foreground">Connecting…</span> : error ? <span role="alert" className="text-destructive">{error}</span> : null}</div>
      <button type="button" className={primary + ' w-full'} disabled={busy || code.length !== 8} onClick={() => void accept(code)}>{error ? 'Try again' : 'Connect computer'}</button>
    </>}
  </Dialog>;
}

/**
 * Settings › Connections. Signing in to the account is what grants access, so
 * the device list is the real session list and signing one out is what revokes
 * it. The code only picks the computer; it is never a credential.
 */
export function SettingsConnectionsPanel({ host, view, initialCode, onCodeHandled, artworkUrl, markUrl }: {
  host: SettingsConnectionsHost; view?: string;
  initialCode?: string; onCodeHandled?: () => void; artworkUrl?: string; markUrl?: string;
}) {
  const [computers, setComputers] = useState<SettingsMachine[] | null>(null);
  const [devices, setDevices] = useState<SettingsAccountSession[] | null>(null);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState('');
  const [confirming, setConfirming] = useState('');
  const [result, setResult] = useState<Record<string, string>>({});
  const [details, setDetails] = useState<string | null>(null);
  const [guide, setGuide] = useState(false);
  const [showAllSessions, setShowAllSessions] = useState(false);
  const [inviteTarget, setInviteTarget] = useState<string | undefined>(undefined);
  const refreshSequence = useRef(0);
  const [dialog, setDialog] = useState<'invite' | 'enter' | null>(initialCode ? 'enter' : null);
  const [code] = useState(initialCode);
  useEffect(() => { if (initialCode) onCodeHandled?.(); }, [initialCode, onCodeHandled]);

  const refresh = useCallback(async () => {
    const request = ++refreshSequence.current;
    const [machines, sessions] = await Promise.allSettled([host.listComputers(), host.listDevices()]);
    if (request !== refreshSequence.current) return;
    if (machines.status === 'fulfilled') setComputers(groupSettingsMachines(machines.value));
    if (sessions.status === 'fulfilled') setDevices(sessions.value);
    const failed = [machines, sessions].find(item => item.status === 'rejected');
    setError(failed?.status === 'rejected' ? errorText(failed.reason) : '');
  }, [host]);
  useEffect(() => {
    void refresh();
    const timer = window.setInterval(() => { if (!document.hidden) void refresh(); }, 30_000);
    return () => { refreshSequence.current += 1; window.clearInterval(timer); };
  }, [refresh]);

  const run = async (key: string, action: () => Promise<unknown>) => {
    setBusy(key); setError('');
    try { await action(); await refresh(); } catch (caught) { setError(errorText(caught)); } finally { setBusy(''); setConfirming(''); }
  };
  const check = async (machine: SettingsMachine, connection: SettingsMachineConnection) => {
    setBusy('check:' + connection.connectionId);
    setResult(old => ({ ...old, [machine.instanceId]: '' }));
    try { await host.checkComputer(machine, connection); setResult(old => ({ ...old, [machine.instanceId]: 'Host verified · execution check passed' })); }
    catch (caught) { setResult(old => ({ ...old, [machine.instanceId]: settingsMachineProbeFailure(caught, connection.connectionId).message })); }
    await refresh(); setBusy('');
  };

  const notifyConnected = useCallback(() => { void refresh(); }, [refresh]);
  const people = (computers ?? []).filter(machine => ['host', 'vm'].includes(machine.substrate));
  const reachable = people.flatMap(machine => { const connection = reachableConnection(machine); return connection ? [{ machine, connection }] : []; });
  const switchable = people.flatMap(machine => { const connection = reachableConnection(machine) ?? pausedConnection(machine); return connection ? [{ machine, connection }] : []; });
  const onComputers = view === 'computers';
  const loading = <div className="flex items-center gap-2 rounded-lg border border-border p-4 text-xs text-muted-foreground"><Loader2 size={15} className="animate-spin" aria-hidden="true" />Loading…</div>;
  const refreshButton = <Tooltip text="Refresh"><button type="button" aria-label="Refresh" className={iconButton} disabled={busy === 'refresh'} onClick={() => void run('refresh', async () => {})}><RefreshCw size={16} className={busy === 'refresh' ? 'animate-spin' : ''} /></button></Tooltip>;

  const sortedSessions = [...(devices ?? [])].sort((a, b) => Number(b.current) - Number(a.current) || (b.lastActiveAt ?? 0) - (a.lastActiveAt ?? 0));
  return <div className="mx-auto w-full min-w-0 max-w-3xl">
    {error ? <p role="alert" className="mb-4 rounded-lg border border-destructive/40 px-3 py-2.5 text-[13px] text-destructive">{error}</p> : null}

    <div className="mb-6 grid min-w-0 gap-4 rounded-2xl border border-border bg-card p-4 sm:p-5">
      <div className="flex min-w-0 items-start gap-3">
        <span className="grid size-12 shrink-0 place-items-center rounded-xl bg-primary/10 text-primary"><Globe2 size={24} aria-hidden="true" /></span>
        <div className="min-w-0 flex-1"><h2 className="text-base font-semibold">Connect your devices</h2><p className="mt-1 text-sm leading-5 text-muted-foreground">Use a phone, browser or another computer to reach your account’s enrolled machines.</p></div>
      </div>
      <div className="grid gap-2 sm:grid-cols-2">
        <button type="button" className={primary} disabled={!reachable.length || Boolean(busy)} onClick={() => { setInviteTarget(undefined); setDialog('invite'); }}><Smartphone size={17} /> Pair a device</button>
        <button type="button" className={button} onClick={() => setDialog('enter')}><Laptop size={17} /> Enter a pairing code</button>
        <button type="button" className={button} onClick={host.openComputerSetup}><Monitor size={17} /> Set up a computer <ArrowRight size={14} /></button>
        <button type="button" className={button} aria-expanded={guide} onClick={() => setGuide(value => !value)}>Setup guide <ChevronDown size={16} className={guide ? 'rotate-180' : ''} /></button>
      </div>
      {guide ? <ol className="grid gap-3 border-t border-border pt-4 text-sm leading-5 text-muted-foreground">
        <li><strong className="text-foreground">1. Enroll your computer.</strong> Open Machines &amp; Runtimes on the host; add the machine or finish its existing setup. Run the generated command on the computer itself.</li>
        <li><strong className="text-foreground">2. Check the connection.</strong> Keep the host online and verify its runtime. Paired or signed in alone does not mean remotely reachable.</li>
        <li><strong className="text-foreground">3. Pair your controller.</strong> Choose Pair a device, scan the QR code on your phone or enter the eight-digit code on another signed-in computer before it expires.</li>
        <li><strong className="text-foreground">4. Test it.</strong> Check the connection from the receiving device and open an AgentSam terminal using the enrolled host. Account policies still apply.</li>
      </ol> : null}
    </div>
    {!onComputers ? <>
      <Section title="Devices that can use your computers" description="Signed-in sessions on this account. A session is not proof of a remote connection."
        action={<div className="flex items-center gap-1">{refreshButton}<button type="button" className={primary} disabled={!reachable.length} onClick={() => { setInviteTarget(undefined); setDialog('invite'); }}><Plus size={15} aria-hidden="true" />Add</button></div>}>
        {devices === null ? (error ? null : loading) : sortedSessions.slice(0, showAllSessions ? undefined : 5).map(session => <Row key={session.id}
          icon={/iPhone|iPad|Android/.test(session.device ?? '') ? <Smartphone size={19} aria-hidden="true" /> : <Laptop size={19} aria-hidden="true" />}
          title={connectedDeviceName(session)} detail={session.current ? 'This device' : lastActive(session.lastActiveAt)}>
          {session.current ? null : confirming === session.id
            ? <><button type="button" className={button} onClick={() => setConfirming('')}>Cancel</button><button type="button" className={button + ' border-destructive/50 text-destructive'} disabled={Boolean(busy)} onClick={() => void run(session.id, () => host.signOutDevice(session.id))}>{busy === session.id ? 'Signing out…' : 'Sign out now'}</button></>
            : <button type="button" className={button} disabled={Boolean(busy)} onClick={() => setConfirming(session.id)}>Revoke access</button>}
        </Row>)}
        {sortedSessions.length > 5 ? <button type="button" className={button + ' w-full'} onClick={() => setShowAllSessions(value => !value)}>{showAllSessions ? 'Show recent sessions' : 'View all ' + sortedSessions.length + ' sessions'}</button> : null}
        {devices?.length === 0 ? <p className="rounded-lg border border-border p-4 text-sm text-muted-foreground">No signed-in sessions are listed.</p> : null}
        {computers !== null && !reachable.length ? <div className="flex flex-wrap items-center justify-between gap-3 border-t border-border py-4 text-[13px] text-muted-foreground"><span className="min-w-0 flex-1 basis-52">{switchable.length ? 'Turn on access to a computer below to add a device.' : 'Set up a computer first, then you can connect your phone to it.'}</span>{switchable.length ? null : <button type="button" className={button} onClick={host.openComputerSetup}>Set up a computer</button>}</div> : null}
      </Section>
      {switchable.length ? <Section title="Allow access" description="Turn a computer off and your other devices can’t run work on it until you turn it back on.">
        {switchable.map(({ machine, connection }) => <Row key={machine.instanceId} icon={<ComputerIcon machine={machine} />} title={machine.hostname || machine.name} detail={connection.isActive ? 'Access is on' : 'Access is off'}>
          <Switch checked={connection.isActive} disabled={Boolean(busy)} label={`Allow access to ${machine.name}`} onChange={next => void run(connection.connectionId, () => host.updateComputer(connection.connectionId, { isActive: next }))} />
        </Row>)}
      </Section> : null}
    </> : <Section title="Computers you can use" description="Work on any of these from the device you’re on now."
      action={<div className="flex items-center gap-1">{refreshButton}<button type="button" className={primary} onClick={() => setDialog('enter')}>Enter code</button></div>}>
      {computers === null ? (error ? null : loading) : people.length === 0
        ? <div className="flex flex-wrap items-center justify-between gap-3 border-t border-border py-5 text-[13px] text-muted-foreground"><span>No computers on this account yet.</span><button type="button" className={button} onClick={host.openComputerSetup}>Set up a computer</button></div>
        : people.map(machine => {
          const connection = reachableConnection(machine);
          const paused = pausedConnection(machine);
          const status = paused ? 'Access is off' : settingsMachineAggregateStatus(machine);
          const isDefault = Boolean(connection?.isDefault);
          return <div key={machine.instanceId} className="grid min-w-0 gap-2"><Row icon={<ComputerIcon machine={machine} />}
            title={<>{machine.hostname || machine.name}{isDefault ? <span className="ml-2 rounded-full border border-border px-2 py-0.5 text-[11px] font-normal text-muted-foreground">Default</span> : null}</>}
            detail={result[machine.instanceId] || <><span aria-hidden="true" className={'size-1.5 rounded-full ' + onlineDot(status)} />{status}</>}>
            <button type="button" className={button} aria-expanded={details === machine.instanceId} onClick={() => setDetails(value => value === machine.instanceId ? null : machine.instanceId)}>View details <ChevronDown size={14} className={details === machine.instanceId ? 'rotate-180' : ''} /></button>
            {connection ? <>
              <button type="button" className={button} disabled={Boolean(busy)} onClick={() => { setInviteTarget(connection.connectionId); setDialog('invite'); }}>Pair device</button>
              {isDefault ? null : <button type="button" className={button} disabled={Boolean(busy)} onClick={() => void run('default:' + connection.connectionId, () => host.updateComputer(connection.connectionId, { isDefault: true }))}>Make default</button>}
              <button type="button" className={button} disabled={Boolean(busy)} onClick={() => void check(machine, connection)}>{busy === 'check:' + connection.connectionId ? 'Checking…' : 'Check connection'}</button>
            </> : paused ? <button type="button" className={button} disabled={Boolean(busy)} onClick={() => void run(paused.connectionId, () => host.updateComputer(paused.connectionId, { isActive: true }))}>Turn on access</button>
              : <button type="button" className={button} onClick={host.openComputerSetup}>Finish setup</button>}
          </Row>{details === machine.instanceId ? <section className="grid min-w-0 gap-3 rounded-xl border border-border bg-background p-4 text-xs"><div className="flex flex-wrap items-center gap-2"><ShieldCheck size={17} className="text-primary" /><strong>{machine.name}</strong><span className="text-muted-foreground">{[machine.platform, machine.arch].filter(Boolean).join(' · ')}</span></div>{(machine.connections?.length ? machine.connections : [machine]).map(c => <div key={c.connectionId} className="grid gap-1 border-t border-border pt-3"><div className="flex flex-wrap justify-between gap-2"><strong className="break-words">{c.name}</strong><span className="text-muted-foreground">{settingsMachineStatus(machine, c)}</span></div><span className="break-words text-muted-foreground">{c.runtimeAdapter} · {c.transport} · {c.isActive ? 'Enabled' : 'Disabled'}</span><span className="text-muted-foreground">{c.healthCheckedAt ? 'Last verified/check: ' + new Date(c.healthCheckedAt * 1000).toLocaleString() : 'No recorded check'}</span></div>)}<button type="button" className={button} onClick={host.openComputerSetup}>Manage runtime and setup <ArrowRight size={14} /></button></section> : null}</div>;
        })}
      {people.length ? <div className="flex flex-wrap items-center justify-between gap-3 border-t border-border py-4 text-[13px] text-muted-foreground"><span className="min-w-0 flex-1 basis-52">Add another computer, or manage its settings and diagnostics.</span><button type="button" className={button} onClick={host.openComputerSetup}>Machines &amp; Runtimes</button></div> : null}
    </Section>}

    {dialog === 'invite' && reachable.length ? <InviteDialog host={host} computers={reachable} initialTarget={inviteTarget} artworkUrl={artworkUrl} markUrl={markUrl} onClose={() => setDialog(null)} onConnected={notifyConnected} /> : null}
    {dialog === 'enter' ? <EnterCodeDialog host={host} computers={people} initialCode={code} artworkUrl={artworkUrl} markUrl={markUrl} onClose={() => setDialog(null)} onConnected={refresh} /> : null}
  </div>;
}
