import { useCallback, useEffect, useRef, useState, type CSSProperties, type ReactNode } from 'react';
import { ArrowRight, Camera, Check, Copy, Laptop, Loader2, Monitor, Plus, RefreshCw, Server, Smartphone, X } from 'lucide-react';
import { renderSVG } from 'uqr';
import jsQR from 'jsqr';
import {
  settingsMachineAggregateStatus, settingsMachineCheckedConnection, settingsMachineProbeFailure,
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
  canIssueInvite?: () => boolean;
  listGrants?: () => Promise<Array<{id:string;connection_id:string;instance_id:string;device_name:string;created_at:number;current:boolean}>>;
  revokeGrant?: (id:string) => Promise<unknown>;
  listDevices: () => Promise<SettingsAccountSession[]>;
  signOutDevice: (sessionId: string) => Promise<unknown>;
  /** Enrollment, credentials and diagnostics for computers not set up yet. */
  openComputerSetup: () => void;
  openWorkspace: () => void;
  openTerminal?: (machine: SettingsMachine, connection: SettingsMachineConnection) => void;
};

const button = 'inline-flex min-h-9 shrink-0 items-center justify-center gap-2 rounded-lg border border-border px-3 text-[13px] font-medium transition-colors hover:bg-muted focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring disabled:pointer-events-none disabled:opacity-50';
const primary = 'inline-flex min-h-9 shrink-0 items-center justify-center gap-2 rounded-lg bg-primary px-3.5 text-[13px] font-medium text-primary-foreground transition-opacity hover:opacity-90 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring disabled:pointer-events-none disabled:opacity-50';
const iconButton = 'grid size-9 shrink-0 place-items-center rounded-lg text-muted-foreground transition-colors hover:bg-muted hover:text-foreground focus-visible:outline-2 focus-visible:outline-ring disabled:opacity-50';

const errorText = (error: unknown) => {
  const message = error instanceof Error ? error.message : '';
  if (message.includes('controller_code_invalid_or_expired')) return 'This pairing code expired or was already used. Ask your computer for a new code.';
  if (message.includes('controller_host_unavailable')) return 'This computer is no longer available. Check its connection and create a new code.';
  if (message.includes('controller_open_desktop_app')) return 'Open AgentSam.app on your computer to create the pairing code.';
  if (message.includes('controller_pairing_required')) return 'Scan a pairing code from AgentSam.app to authorize this device.';
  if (message.includes('controller_code_unavailable')) return 'Could not create a pairing code. Try again.';
  return message || 'Something went wrong. Try again.';
};
const now = () => Math.floor(Date.now() / 1000);

/** Eight digits, however they were typed or pasted. */
export function normalizeConnectionCode(value: string): string {
  return value.replace(/\D/g, '').slice(0, 8);
}

/** A phone cannot use a desktop loopback address. Keep the manual code usable if the host has no public link. */
export function controllerQrUrl(value: string, code: string): string | null {
  try {
    const url = new URL(value);
    if (url.protocol !== 'https:' || url.username || url.password || url.hash ||
        ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname) ||
        url.pathname !== '/admin/settings/connections' ||
        url.searchParams.get('code') !== code || [...url.searchParams.keys()].length !== 1) return null;
    return url.href;
  } catch { return null; }
}

/** Only accept our own controller links; never navigate to an arbitrary QR URL. */
export function scannedConnectionCode(value: string, origin: string): string | null {
  try {
    const url = new URL(value);
    const code = url.searchParams.get('code') ?? '';
    return url.origin === origin && /^\d{8}$/.test(code) && controllerQrUrl(value, code) ? code : null;
  } catch { return null; }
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

const onlineDot = (status: string) => status === 'Verified online' || status === 'Online' || status === 'Reported online'
  ? 'bg-emerald-500' : status.startsWith('Paired') ? 'bg-primary' : 'bg-muted-foreground/50';
const ComputerIcon = ({ machine }: { machine: SettingsMachine }) => machine.substrate === 'vm'
  ? <Server size={19} aria-hidden="true" /> : <Monitor size={19} aria-hidden="true" />;

function Row({ icon, title, detail, children }: { icon: ReactNode; title: ReactNode; detail: ReactNode; children?: ReactNode }) {
  return <div className="as-connection-row flex flex-wrap items-center gap-x-3 gap-y-2 border-t border-border py-3.5">
    <span className="grid size-8 shrink-0 place-items-center text-muted-foreground">{icon}</span>
    <div className="min-w-0 flex-1 basis-40"><p className="break-words text-[13px] font-medium">{title}</p><div className="mt-0.5 flex flex-wrap items-center gap-1.5 text-xs text-muted-foreground">{detail}</div></div>
    <div className="as-connection-actions flex flex-wrap items-center gap-2">{children}</div>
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
  return <section className="as-connection-section mt-8 first:mt-0">
    <header className="flex flex-wrap items-center justify-between gap-3 pb-3"><div className="min-w-0"><h2 className="text-sm font-semibold">{title}</h2><p className="mt-0.5 text-xs text-muted-foreground">{description}</p></div>{action}</header>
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
    className="as-connection-dialog fixed inset-0 m-auto max-h-[92dvh] w-[calc(100%-2rem)] max-w-[420px] overflow-y-auto outline-none rounded-[20px] border border-border bg-card p-0 text-foreground shadow-2xl backdrop:bg-black/60 backdrop:backdrop-blur-sm">
    <div className="as-connection-art relative flex h-32 items-center justify-center gap-4 bg-[#0b0d11] bg-[image:var(--connection-art)] bg-cover bg-center text-white/85" style={{ '--connection-art': artworkUrl ? `url("${artworkUrl}")` : 'none' } as CSSProperties}>
      {markUrl ? <img src={markUrl} alt="" className="h-9 w-auto" /> : null}
      {markUrl ? <span aria-hidden="true" className="flex gap-1.5">{['', '[animation-delay:220ms]', '[animation-delay:440ms]'].map(delay => <i key={delay} className={'size-1 rounded-full bg-white/60 motion-safe:animate-pulse ' + delay} />)}</span> : null}
      {visual}
      <Tooltip text="Close" className="absolute right-3 top-3"><button type="button" aria-label="Close" onClick={onClose} className="grid size-9 place-items-center rounded-full bg-black/40 text-white/80 hover:bg-black/60 hover:text-white focus-visible:outline-2 focus-visible:outline-white"><X size={17} /></button></Tooltip>
    </div>
    <div className="as-connection-dialog-body grid gap-4 p-5 sm:p-6"><h2 id="connection-dialog-title" className="text-balance text-center text-lg font-semibold tracking-tight">{title}</h2>{children}</div>
  </dialog>;
}

/** Always dark on white with a full quiet zone, whatever the theme: cameras need the contrast. */
function QrCode({ value }: { value: string }) {
  const svg = renderSVG(value, { ecc: 'M', border: 4, pixelSize: 8, whiteColor: '#ffffff', blackColor: '#0b0d11' });
  return <img alt="QR code. Scan it with your phone's camera." width={216} height={216} className="rounded-2xl bg-white" src={`data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`} />;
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
  const sequence = useRef(0);

  const create = useCallback(async () => {
    const request = ++sequence.current;
    setState('loading'); setError(''); setCopied(false); setInvite(null);
    try {
      const next = await host.createInvite(target);
      if (request !== sequence.current) return;
      if (next.connectionId !== target || !/^\d{8}$/.test(next.code) || typeof next.verificationUrl !== 'string') throw new Error('AgentSam could not create a code for this computer. Try again.');
      setInvite(next); setLeft(Math.max(0, next.expiresAt - now())); setState('waiting');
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
    const poll = window.setInterval(() => {
      void host.inviteStatus(invite.code).then(result => {
        if (stopped) return;
        if (result.status === 'expired') { setState('expired'); return; }
        if (result.status !== 'connected') return;
        setDevice(result.device || 'Another device'); setState('connected'); onConnected();
      }).catch(() => { /* The next check retries; the code itself is unaffected. */ });
    }, 2500);
    return () => { stopped = true; window.clearInterval(clock); window.clearInterval(poll); };
  }, [state, invite, host, onConnected]);

  const name = computers.find(item => item.connection.connectionId === target)?.machine.name ?? 'your computer';
  const code = invite ? `${invite.code.slice(0, 4)}-${invite.code.slice(4)}` : '';
  const qrUrl = invite ? controllerQrUrl(invite.verificationUrl, invite.code) : null;
  const copy = async () => {
    try { await navigator.clipboard.writeText(code); setCopied(true); } catch { setError('Select the code to copy it.'); }
  };
  return <Dialog artworkUrl={artworkUrl} markUrl={markUrl} onClose={onClose}
    visual={kind === 'phone' ? <Smartphone size={44} strokeWidth={1.25} aria-hidden="true" /> : <Laptop size={48} strokeWidth={1.25} aria-hidden="true" />}
    title={state === 'connected' ? `${device} is connected to ${name}` : `Link a device to ${name}`}>
    {state === 'connected' ? <div className="grid justify-items-center gap-4 text-center">
      <span className="grid size-12 place-items-center rounded-full bg-emerald-500/15 text-emerald-500"><Check size={24} aria-hidden="true" /></span>
      <p role="status" className="text-[13px] text-muted-foreground">This device is authorized to use this computer. You can remove its access in Connected devices.</p>
      <button type="button" className={primary + ' w-full'} onClick={onClose}>Done</button>
    </div> : <>
      {computers.length > 1 ? <label className="grid gap-1.5 text-xs text-muted-foreground">Computer to connect to
        <select value={target} onChange={event => setTarget(event.target.value)} className="min-h-10 w-full rounded-lg border border-border bg-background px-3 text-[13px] text-foreground">
          {computers.map(({ machine, connection }) => <option key={connection.connectionId} value={connection.connectionId}>{machine.name}</option>)}
        </select></label> : null}
      <div className="grid grid-cols-2 gap-1 rounded-full bg-muted p-1" role="group" aria-label="What are you connecting?">
        {([['phone', 'Phone'], ['computer', 'Computer']] as const).map(([value, label]) => <button key={value} type="button" aria-pressed={kind === value} onClick={() => setKind(value)}
          className={'min-h-9 rounded-full border text-[13px] font-medium transition-colors focus-visible:outline-2 focus-visible:outline-ring ' + (kind === value ? 'border-border bg-card text-foreground shadow-sm' : 'border-transparent text-muted-foreground hover:text-foreground')}>{label}</button>)}
      </div>
      <div className="as-connection-code grid min-h-[248px] place-items-center rounded-2xl border border-border p-4">
        {state === 'loading' ? <Loader2 size={22} className="animate-spin text-muted-foreground" aria-label="Creating a code" />
          : state === 'waiting' && invite ? (kind === 'phone' ? <div className="grid justify-items-center gap-2">{qrUrl ? <QrCode value={qrUrl} /> : <p className="text-center text-xs text-muted-foreground">A public HTTPS pairing link is unavailable. Open AgentSam on your phone and enter the code manually.</p>}<span className="text-xs text-muted-foreground">{qrUrl ? "Or enter this code on your phone" : "Pairing code"}</span><strong className="select-all font-mono text-lg font-semibold tabular-nums tracking-wider">{code}</strong></div>
            : <strong className="select-all whitespace-nowrap font-mono text-[34px] font-semibold tabular-nums tracking-[0.12em]">{code}</strong>)
          : <div className="grid justify-items-center gap-3 text-center"><p role="status" className="text-[13px] text-muted-foreground">{state === 'expired' ? 'This code expired.' : error}</p><button type="button" className={primary} onClick={() => void create()}>New code</button></div>}
      </div>
      {state === 'waiting' ? <div className="flex items-center justify-between gap-2 text-xs text-muted-foreground">
        <span className="flex items-center gap-2"><Loader2 size={13} className="animate-spin" aria-hidden="true" />Waiting · expires in {Math.floor(left / 60)}:{String(left % 60).padStart(2, '0')}</span>
        <span className="flex"><Tooltip text={copied ? 'Copied' : 'Copy code'}><button type="button" aria-label="Copy code" className={iconButton} onClick={() => void copy()}>{copied ? <Check size={16} /> : <Copy size={16} />}</button></Tooltip><Tooltip text="New code"><button type="button" aria-label="New code" className={iconButton} onClick={() => void create()}><RefreshCw size={16} /></button></Tooltip></span>
      </div> : null}
      {error && state === 'waiting' ? <p role="alert" className="text-center text-xs text-destructive">{error}</p> : null}
      <p className="text-balance text-center text-xs leading-5 text-muted-foreground">{kind === 'phone'
        ? (qrUrl ? 'Open Camera on your phone. Scan the code, sign in if asked, and confirm the computer.' : 'Sign in to AgentSam on your phone and open Settings › Connections › Enter code.')
        : <>On the other computer, sign in to this same account, open <strong className="font-medium text-foreground">Settings › Connections › Your computers</strong> and choose <strong className="font-medium text-foreground">Enter code</strong>.</>}</p>
    </>}
  </Dialog>;
}

/** Camera access is requested only after opening the scanner, and ends on dismissal. */
function ScanDialog({ onClose, onManual, onCode }: {
  onClose: () => void; onManual: () => void; onCode: (code: string) => void;
}) {
  const video = useRef<HTMLVideoElement>(null);
  const onCodeRef = useRef(onCode);
  onCodeRef.current = onCode;
  const [state, setState] = useState<'loading' | 'scanning' | 'unavailable'>('loading');
  const [hint, setHint] = useState('');
  useEffect(() => {
    let stopped = false;
    let stream: MediaStream | undefined;
    let frame = 0;
    let last = 0;
    const canvas = document.createElement('canvas');
    const context = canvas.getContext('2d', { willReadFrequently: true });
    const release = () => { stopped = true; cancelAnimationFrame(frame); stream?.getTracks().forEach(track => track.stop()); };
    const scan = (time: number) => {
      if (stopped) return;
      const element = video.current;
      if (element && context && element.videoWidth && time - last >= 125) {
        last = time;
        const scale = Math.min(1, 640 / element.videoWidth);
        canvas.width = Math.round(element.videoWidth * scale);
        canvas.height = Math.round(element.videoHeight * scale);
        context.drawImage(element, 0, 0, canvas.width, canvas.height);
        const pixels = context.getImageData(0, 0, canvas.width, canvas.height);
        const result = jsQR(pixels.data, pixels.width, pixels.height, { inversionAttempts: 'dontInvert' });
        if (result) {
          const code = scannedConnectionCode(result.data, window.location.origin);
          if (code) { release(); onCodeRef.current(code); return; }
          setHint('That is not an AgentSam pairing code for this site.');
        }
      }
      frame = requestAnimationFrame(scan);
    };
    void (async () => {
      try {
        if (!navigator.mediaDevices?.getUserMedia || !context) throw Error('Camera unavailable');
        const selected = await navigator.mediaDevices.getUserMedia({ video: { facingMode: { ideal: 'environment' } }, audio: false });
        if (stopped) { selected.getTracks().forEach(track => track.stop()); return; }
        stream = selected;
        if (!video.current) throw Error('Camera view unavailable');
        video.current.srcObject = stream;
        await video.current.play();
        if (!stopped) { setState('scanning'); frame = requestAnimationFrame(scan); }
      } catch {
        if (!stopped) { release(); setState('unavailable'); }
      }
    })();
    return release;
  }, []);
  return <Dialog title="Scan a pairing code" visual={<Camera size={42} strokeWidth={1.5} />} onClose={onClose}>
    <p className="text-center text-sm text-muted-foreground">Point your camera at the code shown in AgentSam on your computer.</p>
    <div className="as-connection-scanner">
      <video ref={video} muted playsInline autoPlay aria-label="Camera preview" />
      {state === 'scanning' ? <span className="as-connection-scan-frame" aria-hidden="true" /> : <p role="status">{state === 'loading' ? 'Opening camera…' : 'Camera not available. Use the Camera app on your phone or enter the code manually.'}</p>}
    </div>
    {hint ? <p role="status" className="text-center text-xs text-muted-foreground">{hint}</p> : null}
    <button type="button" className={button + ' w-full'} onClick={onManual}>Enter code instead</button>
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
  const machine = linked ? computers.find(item => item.instanceId === linked.instanceId) : undefined;
  const connection = machine && linked ? (machine.connections?.length ? machine.connections : [machine]).find(item => item.connectionId === linked.connectionId) : undefined;

  const verify = useCallback(async (link: SettingsConnectionLink) => {
    setCheck({ state: 'checking' });
    const records = await host.listComputers();
    const target = records.find(item => item.instanceId === link.instanceId);
    const route = target && (target.connections?.length ? target.connections : [target]).find(item => item.connectionId === link.connectionId);
    if (!target || !route) throw new Error('That computer is no longer on your account.');
    await host.checkComputer(target, route);
    setCheck({ state: 'online' });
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
  const makeDefault = async () => {
    if (!linked) return;
    setBusy(true); setError('');
    try { await host.updateComputer(linked.connectionId, { isDefault: true }); setMadeDefault(true); await onConnected(); }
    catch (caught) { setError(errorText(caught)); } finally { setBusy(false); }
  };

  return <Dialog artworkUrl={artworkUrl} markUrl={markUrl} onClose={onClose} visual={<Monitor size={48} strokeWidth={1.25} aria-hidden="true" />}
    title={linked ? (check.state === 'online' ? `${linked.name} is ready` : `${linked.name} linked`) : 'Link your computer'}>
    {linked ? <div className="grid gap-4 text-center">
      <p role="status" className="flex items-center justify-center gap-2 text-[13px] text-muted-foreground">
        {check.state === 'checking' ? <><Loader2 size={14} className="animate-spin" aria-hidden="true" />Checking that it’s online…</>
          : check.state === 'online' ? <><Check size={15} className="text-emerald-500" aria-hidden="true" />Online and ready</> : check.message}
      </p>
      {check.state === 'offline' ? <button type="button" className={button} onClick={() => void verify(linked).catch(caught => setCheck({ state: 'offline', message: settingsMachineProbeFailure(caught, linked.connectionId).message }))}>Check again</button> : null}
      {error ? <p role="alert" className="text-xs text-destructive">{error}</p> : null}
      {check.state === 'online' && machine && connection && ['local', 'remote', 'sandbox'].includes(connection.executionLane ?? '') && host.openTerminal ? <button type="button" className={primary + ' w-full'} onClick={() => { onClose(); host.openTerminal?.(machine, connection); }}>Open terminal on {linked.name}</button> : null}
      <button type="button" className={button + ' w-full'} onClick={() => { onClose(); host.openWorkspace(); }}>Back to AgentSam <ArrowRight size={16} aria-hidden="true" /></button>
      {madeDefault || connection?.isDefault ? <p className="text-xs text-muted-foreground">AgentSam uses this computer by default.</p>
        : <button type="button" className={button + ' w-full'} disabled={busy} onClick={() => void makeDefault()}>Use this computer by default</button>}
    </div> : <>
      {initialCode ? <p className="text-center text-sm text-muted-foreground">Code received. Confirm to link this computer to your signed-in AgentSam account.</p> : <ol className="grid gap-2 text-[13px] leading-5 text-muted-foreground [counter-reset:step]">
        <li>1. On the computer, sign in to AgentSam with this account.</li>
        <li>2. Open <strong className="font-medium text-foreground">Settings › Connections</strong> and choose <strong className="font-medium text-foreground">Connect device</strong>, then <strong className="font-medium text-foreground">Computer</strong>.</li>
        <li>3. Enter the 8-digit code it shows.</li>
      </ol>}
      <CodeInput value={code} disabled={busy} onChange={next => { setCode(next); setError(''); }} />
      <div className="min-h-5 text-center text-xs">{busy ? <span role="status" className="text-muted-foreground">Connecting…</span> : error ? <span role="alert" className="text-destructive">{error}</span> : null}</div>
      <button type="button" className={primary + ' w-full'} disabled={busy || code.length !== 8} onClick={() => void accept(code)}>{busy ? 'Connecting…' : error ? 'Try again' : 'Confirm connection'}</button>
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
  const [grants, setGrants] = useState<Awaited<ReturnType<NonNullable<SettingsConnectionsHost['listGrants']>>>>([]);
  const [devices, setDevices] = useState<SettingsAccountSession[] | null>(null);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState('');
  const [confirming, setConfirming] = useState('');
  const [result, setResult] = useState<Record<string, string>>({});
  const [dialog, setDialog] = useState<'invite' | 'enter' | 'scan' | null>(initialCode ? 'enter' : null);
  const [code, setCode] = useState(initialCode);
  const [showSessions, setShowSessions] = useState(false);
  const [inviteTarget, setInviteTarget] = useState<string>();
  const openInvite = (connectionId?: string) => { setInviteTarget(connectionId); setDialog("invite"); };
  // A QR code may arrive after the route or identity session finishes loading.
  // Keep it in the address until the user closes the pairing flow; clearing it
  // on mount can destroy the dialog during navigation or an OAuth return.
  useEffect(() => { if (initialCode) { setCode(initialCode); setDialog('enter'); } }, [initialCode]);
  const closeCode = () => { setDialog(null); setCode(undefined); if (initialCode) onCodeHandled?.(); };

  const refresh = useCallback(async () => {
    const [machines, sessions, access] = await Promise.allSettled([host.listComputers(), host.listDevices(), host.listGrants?.() ?? Promise.resolve([])]);
    if (access.status === 'fulfilled') setGrants(access.value);
    if (machines.status === 'fulfilled') setComputers(machines.value);
    if (sessions.status === 'fulfilled') setDevices(sessions.value);
    const failed = [machines, sessions, access].find(item => item.status === 'rejected');
    setError(failed?.status === 'rejected' ? errorText(failed.reason) : '');
  }, [host]);
  useEffect(() => {
    void refresh();
    const timer = window.setInterval(() => { if (!document.hidden) void refresh(); }, 30_000);
    return () => window.clearInterval(timer);
  }, [refresh]);

  const run = async (key: string, action: () => Promise<unknown>) => {
    setBusy(key); setError('');
    try { await action(); await refresh(); } catch (caught) { setError(errorText(caught)); } finally { setBusy(''); setConfirming(''); }
  };
  const check = async (machine: SettingsMachine, connection: SettingsMachineConnection) => {
    setBusy('check:' + connection.connectionId);
    setResult(old => ({ ...old, [machine.instanceId]: '' }));
    try { await host.checkComputer(machine, connection); setResult(old => ({ ...old, [machine.instanceId]: 'Online and ready' })); }
    catch (caught) { setResult(old => ({ ...old, [machine.instanceId]: settingsMachineProbeFailure(caught, connection.connectionId).message })); }
    await refresh(); setBusy('');
  };

  const people = (computers ?? []).filter(machine => ['host', 'vm'].includes(machine.substrate) && !['ios', 'ipados', 'android'].includes((machine.platform ?? '').toLowerCase()));
  const available = people.filter(machine => reachableConnection(machine) || pausedConnection(machine));
  const incomplete = people.length - available.length;
  const canIssue = host.canIssueInvite?.() ?? true;
  const trusted = (id: string) => canIssue || !host.listGrants || grants.some(grant => grant.current && grant.connection_id === id);
  const reachable = people.flatMap(machine => { const connection = reachableConnection(machine); return connection ? [{ machine, connection }] : []; });
  const switchable = people.flatMap(machine => { const connection = reachableConnection(machine) ?? pausedConnection(machine); return connection ? [{ machine, connection }] : []; });
  const onComputers = view !== 'devices' || Boolean(initialCode);
  const sortedDevices = [...(devices ?? [])].sort((a, b) => Number(b.current) - Number(a.current) || (b.lastActiveAt ?? b.createdAt ?? 0) - (a.lastActiveAt ?? a.createdAt ?? 0));
  const recentDevices = sortedDevices.slice(0, 3);
  const displayedDevices = showSessions ? sortedDevices : recentDevices;
  const loading = <div className="flex items-center gap-2 border-t border-border py-6 text-xs text-muted-foreground"><Loader2 size={15} className="animate-spin" aria-hidden="true" />Loading…</div>;
  const refreshButton = <Tooltip text="Refresh"><button type="button" aria-label="Refresh" className={iconButton} disabled={busy === 'refresh'} onClick={() => void run('refresh', async () => {})}><RefreshCw size={16} className={busy === 'refresh' ? 'animate-spin' : ''} /></button></Tooltip>;

  return <div className="as-connections mx-auto w-full max-w-3xl">
    {error ? <p role="alert" className="mb-4 rounded-lg border border-destructive/40 px-3 py-2.5 text-[13px] text-destructive">{error}</p> : null}

    {!onComputers ? <>
      {host.listGrants ? <Section title="Paired devices" description="Devices explicitly authorized to use your computers.">
        {grants.length ? grants.map(grant => <Row key={grant.id} icon={<Smartphone size={19} aria-hidden="true" />} title={grant.device_name + (grant.current ? ' (this device)' : '')} detail={(computers ?? []).find(machine => machine.instanceId === grant.instance_id)?.name || 'Paired computer'}>
          {confirming === grant.id ? <><button type="button" className={button} onClick={() => setConfirming('')}>Cancel</button><button type="button" className={button + ' text-destructive'} disabled={Boolean(busy)} onClick={() => void run(grant.id, () => host.revokeGrant!(grant.id))}>Remove access</button></> : <button type="button" className={button} disabled={Boolean(busy)} onClick={() => setConfirming(grant.id)}>Disconnect</button>}
        </Row>) : <p className="py-3 text-sm text-muted-foreground">No paired devices yet. Link a device using a QR code.</p>}
      </Section> : null}
      <Section title="Signed-in devices" description="Review and revoke individual app and browser sessions."
        action={<div className="flex items-center gap-1">{refreshButton}<button type="button" className={primary} disabled={!reachable.length || !canIssue} onClick={() => openInvite()}><Plus size={15} aria-hidden="true" />Connect device</button></div>}>
        {devices === null ? (error ? null : loading) : displayedDevices.map(session => <Row key={session.id}
          icon={/iPhone|iPad|Android/.test(session.device ?? '') ? <Smartphone size={19} aria-hidden="true" /> : <Laptop size={19} aria-hidden="true" />}
          title={connectedDeviceName(session)} detail={session.current ? 'This device' : lastActive(session.lastActiveAt)}>
          {session.current ? null : confirming === session.id
            ? <><button type="button" className={button} onClick={() => setConfirming('')}>Cancel</button><button type="button" className={button + ' border-destructive/50 text-destructive'} disabled={Boolean(busy)} onClick={() => void run(session.id, () => host.signOutDevice(session.id))}>{busy === session.id ? 'Signing out…' : 'Sign out now'}</button></>
            : <button type="button" className={button} disabled={Boolean(busy)} onClick={() => setConfirming(session.id)}>Revoke access</button>}
        </Row>)}
        {sortedDevices.length > recentDevices.length ? <button type="button" className={button + ' mt-3 w-full sm:w-auto'} aria-expanded={showSessions} onClick={() => setShowSessions(value => !value)}>{showSessions ? 'Show recent devices' : 'Show all sessions (' + sortedDevices.length + ')'}</button> : null}
        {computers !== null && !reachable.length ? <div className="flex flex-wrap items-center justify-between gap-3 border-t border-border py-4 text-[13px] text-muted-foreground"><span className="min-w-0 flex-1 basis-52">{switchable.length ? 'Turn on access to a computer below to add a device.' : 'Set up a computer first, then you can connect your phone to it.'}</span>{switchable.length ? null : <button type="button" className={button} onClick={host.openComputerSetup}>Set up a computer</button>}</div> : null}
      </Section>
      {switchable.length ? <Section title="Remote access" description="Choose which computers your other devices can reach.">
        {switchable.map(({ machine, connection }) => <Row key={machine.instanceId} icon={<ComputerIcon machine={machine} />} title={machine.name} detail={connection.isActive ? 'Access is on' : 'Access is off'}>
          <Switch checked={connection.isActive} disabled={Boolean(busy)} label={`Allow access to ${machine.name}`} onChange={next => void run(connection.connectionId, () => host.updateComputer(connection.connectionId, { isActive: next }))} />
        </Row>)}
      </Section> : null}
    </> : <>
      <div className="as-connection-welcome">
        <div className="as-connection-symbol"><Monitor size={27} strokeWidth={1.6} /><span><Smartphone size={18} strokeWidth={1.8} /></span></div>
        <div className="min-w-0"><h2>Take your workspace with you</h2><p>Link your phone or another computer with a secure, one-time code.</p></div>
        <div className="as-connection-welcome-actions"><button type="button" className={primary} onClick={() => setDialog('scan')}><Camera size={16} aria-hidden="true" />Scan QR code</button><button type="button" className={button} onClick={() => setDialog('enter')}>Enter pairing code</button><button type="button" className={button} disabled={!reachable.length || !canIssue} onClick={() => openInvite()}><Plus size={16} aria-hidden="true" />Link another device</button></div>
        <p className="as-connection-tip">{canIssue ? 'Scan the code in AgentSam or with your phone’s Camera app. You can also enter the 8-digit code.' : 'Open AgentSam.app on your computer, go to Connections, and scan its pairing code here.'}</p>
      </div>
      <Section title="Your computers" description="Check availability and manage access."
      action={refreshButton}>
      {computers === null ? (error ? null : loading) : available.length === 0
        ? <div className="flex flex-wrap items-center justify-between gap-3 border-t border-border py-5 text-[13px] text-muted-foreground"><span>No computers available. Open AgentSam on your computer and link it first.</span><button type="button" className={button} onClick={host.openComputerSetup}>Set up a computer</button></div>
        : available.map(machine => {
          const connection = reachableConnection(machine);
          const paused = pausedConnection(machine);
          const status = paused ? 'Access is off' : settingsMachineAggregateStatus(machine);
          const isDefault = Boolean(connection?.isDefault);
          return <Row key={machine.instanceId} icon={<ComputerIcon machine={machine} />}
            title={<>{machine.name}{isDefault ? <span className="ml-2 rounded-full border border-border px-2 py-0.5 text-[11px] font-normal text-muted-foreground">Default</span> : null}</>}
            detail={connection && !trusted(connection.connectionId) ? 'Pair this device to use this computer' : result[machine.instanceId] || <><span aria-hidden="true" className={'size-1.5 rounded-full ' + onlineDot(status)} />{status}</>}>
            {connection && !trusted(connection.connectionId) ? <button type="button" className={primary} onClick={() => setDialog('scan')}>Pair this device</button> : connection ? <>
              <button type="button" className={button} disabled={Boolean(busy)} onClick={() => void check(machine, connection)}>{busy === 'check:' + connection.connectionId ? 'Connecting…' : 'Check connection'}</button>
              {canIssue ? <button type="button" className={button} disabled={Boolean(busy)} onClick={() => openInvite(connection.connectionId)}>Link device</button> : null}
              {host.openTerminal && ['local', 'remote', 'sandbox'].includes(connection.executionLane ?? '') && (status === 'Verified online' || result[machine.instanceId] === 'Online and ready') ? <button type="button" className={primary} disabled={Boolean(busy)} onClick={() => host.openTerminal?.(machine, connection)}>Open terminal</button> : null}
              {isDefault ? null : <button type="button" className={button} disabled={Boolean(busy)} onClick={() => void run('default:' + connection.connectionId, () => host.updateComputer(connection.connectionId, { isDefault: true }))}>Make default</button>}
            </> : paused ? <button type="button" className={button} disabled={Boolean(busy)} onClick={() => void run(paused.connectionId, () => host.updateComputer(paused.connectionId, { isActive: true }))}>Turn on access</button>
              : <button type="button" className={button} onClick={host.openComputerSetup}>Finish setup</button>}
          </Row>;
        })}
      {people.length ? <div className="flex flex-wrap items-center justify-between gap-3 border-t border-border py-4 text-[13px] text-muted-foreground"><span className="min-w-0 flex-1 basis-52">{incomplete ? 'Other computers need setup. Manage them in advanced settings.' : 'Manage computer setup and diagnostics.'}</span><button type="button" className={button} onClick={host.openComputerSetup}>Advanced settings</button></div> : null}
    </Section></>}

    {dialog === 'invite' && reachable.length ? <InviteDialog host={host} computers={reachable} initialTarget={inviteTarget} artworkUrl={artworkUrl} markUrl={markUrl} onClose={() => setDialog(null)} onConnected={refresh} /> : null}
    {dialog === 'scan' ? <ScanDialog onClose={() => setDialog(null)} onManual={() => setDialog('enter')} onCode={value => { setCode(value); setDialog('enter'); }} /> : null}
    {dialog === 'enter' ? <EnterCodeDialog host={host} computers={people} key={code ?? 'manual'} initialCode={code} artworkUrl={artworkUrl} markUrl={markUrl} onClose={closeCode} onConnected={refresh} /> : null}
  </div>;
}
