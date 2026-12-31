import { useEffect, useState, type FormEvent } from "react";
import * as Popover from "@radix-ui/react-popover";
import * as Select from "@radix-ui/react-select";
import { Palette, Plus, X, ChevronDown, Check, RotateCcw } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import {
  FONT_SIZE_RANGE,
  LINE_HEIGHT_RANGE,
  MIN_CONTRAST_RATIO,
  TERMINAL_PROFILES,
  TERMINAL_FONTS,
  TERMINAL_FONT_WEIGHTS,
  type TerminalFontWeight,
  type TerminalFontId,
  normalizeHex,
  resolveSessionAppearance,
  useSessionAppearance,
  useTerminalAppearanceStore,
} from "@/lib/work/terminal-appearance";
import { shellLaunchProfile, shellNewCommand, useTerminalUiStore } from "@/lib/work/terminal-commands";
import { getTauriInvoke } from "@/lib/desktop/tauri";
import { toast } from "sonner";
import { useTerminalSessionStore } from "@/lib/work/terminal-sessions";

/**
 * Terminal prompts that native menus cannot host (rename, new command) plus the
 * in-app appearance editor. The appearance editor is the hosted-web equivalent of
 * the native color panel and writes through the same per-session appearance store;
 * it also carries the font size / line height controls on every platform.
 */
export function TerminalDialogs() {
  const dialog = useTerminalUiStore((s) => s.dialog);
  const close = useTerminalUiStore((s) => s.close);
  const exists = useTerminalSessionStore((s) => (dialog ? s.sessions.some((x) => x.id === dialog.sessionId) : false));
  useEffect(() => {
    if (dialog && !exists) close();
  }, [dialog, exists, close]);
  if (!dialog || !exists) return null;
  return (
    <Dialog open onOpenChange={(open) => !open && close()}>
      <DialogContent portalToBody>
        {dialog.kind === "rename" ? <RenameForm sessionId={dialog.sessionId} onDone={close} /> : null}
        {dialog.kind === "command" ? <CommandForm onDone={close} /> : null}
        {dialog.kind === "appearance" ? <AppearanceForm sessionId={dialog.sessionId} onDone={close} /> : null}
        {dialog.kind === "execution_profile" ? <ExecutionProfileForm sessionId={dialog.sessionId} onDone={close} /> : null}
        {dialog.kind === "inspector" ? <SessionInspector sessionId={dialog.sessionId} /> : null}
        {dialog.kind === "launcher" ? <WorkspaceLauncher sessionId={dialog.sessionId} onDone={close} /> : null}
      </DialogContent>
    </Dialog>
  );
}

function ExecutionProfileForm({ sessionId, onDone }: { sessionId: string; onDone: () => void }) {
  const session = useTerminalSessionStore(state => state.sessions.find(item => item.id === sessionId));
  const profiles = useTerminalSessionStore(state => state.executionProfiles);
  const defaultId = useTerminalSessionStore(state => state.defaultExecutionProfileId);
  const save = useTerminalSessionStore(state => state.saveExecutionProfile);
  const remove = useTerminalSessionStore(state => state.deleteExecutionProfile);
  const setDefault = useTerminalSessionStore(state => state.setDefaultExecutionProfile);
  const [selected, setSelected] = useState("");
  const [name, setName] = useState("");
  const [shell, setShell] = useState(session?.shell ?? "");
  const [cwd, setCwd] = useState(session?.cwd ?? "");
  const [installed, setInstalled] = useState<string[]>([]);
  const nativeLocal = session?.runtimeTransport === "native";
  useEffect(() => {
    let cancelled = false;
    const invoke = getTauriInvoke();
    if (nativeLocal && invoke) void invoke("desktop_terminal_shells", {}).then(result => {
      if (!cancelled && Array.isArray(result)) setInstalled(result.filter((item): item is string => typeof item === "string"));
    }).catch(() => { if (!cancelled) setInstalled([]); });
    return () => { cancelled = true; };
  }, [nativeLocal]);
  const valid = !/[\x00\r\n]/.test(shell) && (!cwd.trim() || !/[\x00\r\n]/.test(cwd));
  function selectProfile(id: string) {
    setSelected(id);
    const profile = profiles.find(item => item.id === id);
    if (profile) { setName(profile.name); setShell(profile.shell); setCwd(profile.cwd ?? ""); }
    else { setName(""); setShell(session?.shell ?? ""); setCwd(session?.cwd ?? ""); }
  }
  function persist() {
    if (!valid || !name.trim()) return;
    const id = selected || crypto.randomUUID();
    save({ id, name, shell, cwd });
    setSelected(id);
  }
  return <form className="flex flex-col gap-3" onSubmit={event => {
    event.preventDefault();
    if (!valid) return;
    shellLaunchProfile(sessionId, { shell: shell.trim(), cwd: cwd.trim() || undefined, name: name.trim() || undefined, profileId: selected || undefined });
    onDone();
  }}>
    <DialogTitle>Terminal Profiles</DialogTitle>
    <DialogDescription>Start a fresh PTY on {session?.runtimeLabel || session?.lane || "the selected runtime"}. Appearance is managed separately.</DialogDescription>
    <label className="grid gap-1 text-sm">Saved profile
      <select className="rounded-md border border-border bg-background p-2" value={selected} onChange={event => selectProfile(event.target.value)}>
        <option value="">New profile</option>
        {profiles.map(profile => <option key={profile.id} value={profile.id}>{profile.name}{profile.id === defaultId ? " (default)" : ""}</option>)}
      </select>
    </label>
    <label className="grid gap-1 text-sm">Profile name<Input value={name} onChange={event => setName(event.target.value)} placeholder="AgentSam · Bash" maxLength={60}/></label>
    {installed.length > 0 && <label className="grid gap-1 text-sm">Detected on this Mac
      <select className="rounded-md border border-border bg-background p-2" value={installed.includes(shell) ? shell : ""} onChange={event => setShell(event.target.value)}>
        <option value="">System default or custom executable</option>
        {installed.map(path => <option key={path} value={path}>{path}</option>)}
      </select>
    </label>}
    <label className="grid gap-1 text-sm">Shell or interactive executable<Input className="font-mono" value={shell} onChange={event => setShell(event.target.value)} placeholder="System default, bash, fish, nu, python3…"/></label>
    {!nativeLocal && <p className="text-xs text-muted-foreground">Enter a shell name or executable path on the selected runtime. Its daemon validates availability; local Mac discovery is not used for remote machines.</p>}
    <label className="grid gap-1 text-sm">Starting directory<Input className="font-mono" value={cwd} onChange={event => setCwd(event.target.value)} placeholder="Runtime default directory"/></label>
    <div className="flex flex-wrap gap-2">
      <Button type="button" variant="outline" onClick={persist} disabled={!valid || !name.trim()}>Save profile</Button>
      <Button type="button" variant="outline" disabled={!selected} onClick={() => setDefault(selected === defaultId ? undefined : selected)}>{selected && selected === defaultId ? "Clear default" : "Make default"}</Button>
      <Button type="button" variant="ghost" disabled={!selected} onClick={() => { remove(selected); selectProfile(""); }}>Delete</Button>
    </div>
    <div className="flex justify-end gap-2"><Button type="button" variant="ghost" onClick={onDone}>Cancel</Button><Button type="submit" disabled={!valid}>Open terminal</Button></div>
  </form>;
}

function SessionInspector({ sessionId }: { sessionId: string }) {
  const session = useTerminalSessionStore(state => state.sessions.find(item => item.id === sessionId));
  if (!session) return null;
  const fields = [
    ["Status", session.state], ["Shell", session.shell || "Runtime default"], ["Starting directory", session.cwd],
    ["Execution lane", session.lane], ["Runtime", session.runtimeLabel], ["Transport", session.runtimeTransport],
    ["Connection", session.connectionId], ["PTY", session.runtimeSessionId], ["Process ID", session.daemonPid],
    ["Started", session.daemonStartedAt], ["Error", session.error],
  ];
  return <div className="flex flex-col gap-3"><DialogTitle>Terminal Inspector</DialogTitle>
    <DialogDescription>{session.title} · values reported by the session and runtime</DialogDescription>
    <dl className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-3 gap-y-2 text-sm">{fields.map(([label, value]) =>
      <div className="contents" key={String(label)}><dt className="text-muted-foreground">{label}</dt><dd className="break-all font-mono">{value ?? "Not reported"}</dd></div>)}</dl>
  </div>;
}

const workspaceDestinations = [
  ["default", "System default application"], ["terminal", "Apple Terminal"], ["iterm", "iTerm2"], ["xcode", "Xcode"],
  ["cursor", "Cursor"], ["vscode", "Visual Studio Code"], ["finder", "Reveal in Finder"], ["github", "Open in GitHub"],
] as const;

function WorkspaceLauncher({ sessionId, onDone }: { sessionId: string; onDone: () => void }) {
  const session = useTerminalSessionStore(state => state.sessions.find(item => item.id === sessionId));
  const invoke = getTauriInvoke();
  const [path, setPath] = useState(session?.runtimeTransport === "native" ? session.cwd ?? "" : "");
  const [apps, setApps] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    let cancelled = false;
    if (invoke) void invoke("desktop_workspace_apps", {}).then(result => {
      if (!cancelled && Array.isArray(result)) setApps(result.filter((item): item is string => typeof item === "string"));
    }).catch(() => {});
    return () => { cancelled = true; };
  }, []);
  async function pick() {
    if (!invoke) return;
    try {
      const result = await invoke("local_sqlite_pick_directory", {});
      if (typeof result === "string" && result) setPath(result);
    } catch (error) { toast.error(String(error)); }
  }
  async function open(destination: string) {
    if (!invoke || !path) return;
    setBusy(true);
    try { await invoke("desktop_open_workspace_in", { path, destination }); onDone(); }
    catch (error) { toast.error(String(error)); }
    finally { setBusy(false); }
  }
  return <div className="flex flex-col gap-3"><DialogTitle>Open Workspace In</DialogTitle>
    <DialogDescription>Native applications open files on this computer. Select a local folder; remote paths are not passed to macOS.</DialogDescription>
    <div className="flex gap-2"><Input aria-label="Local workspace path" value={path} readOnly placeholder="Choose a folder"/><Button variant="outline" onClick={() => void pick()} disabled={!invoke || busy}>Browse…</Button></div>
    <div className="grid gap-1">{workspaceDestinations.map(([id, label]) =>
      <Button key={id} variant="ghost" className="justify-start" disabled={!invoke || !path || busy || (!["default", "finder", "github"].includes(id) && !apps.includes(id))} onClick={() => void open(id)}>{label}</Button>)}</div>
    {!invoke && <p className="text-xs text-muted-foreground">Available in the native desktop application.</p>}
  </div>;
}

function RenameForm({ sessionId, onDone }: { sessionId: string; onDone: () => void }) {
  const session = useTerminalSessionStore((s) => s.sessions.find((x) => x.id === sessionId));
  const rename = useTerminalSessionStore((s) => s.renameSession);
  const [title, setTitle] = useState(session?.title ?? "");
  function submit(event: FormEvent) {
    event.preventDefault();
    rename(sessionId, title);
    onDone();
  }
  return (
    <form onSubmit={submit} className="flex flex-col gap-3">
      <DialogTitle>Rename Tab</DialogTitle>
      <DialogDescription>Titles and folders identify terminals; color alone never does.</DialogDescription>
      <Input autoFocus aria-label="Terminal title" value={title} maxLength={60} onChange={(e) => setTitle(e.target.value)} />
      <div className="flex justify-end gap-2">
        <Button type="button" variant="ghost" onClick={onDone}>Cancel</Button>
        <Button type="submit" disabled={!title.trim()}>Rename</Button>
      </div>
    </form>
  );
}

function CommandForm({ onDone }: { onDone: () => void }) {
  const [command, setCommand] = useState("");
  function submit(event: FormEvent) {
    event.preventDefault();
    const line = command;
    onDone();
    void shellNewCommand(line);
  }
  return (
    <form onSubmit={submit} className="flex flex-col gap-3">
      <DialogTitle>New Command</DialogTitle>
      <DialogDescription>Opens a new terminal tab and runs this command in it.</DialogDescription>
      <Input autoFocus aria-label="Command" className="font-mono" placeholder="npm run dev" value={command} onChange={(e) => setCommand(e.target.value)} />
      <div className="flex justify-end gap-2">
        <Button type="button" variant="ghost" onClick={onDone}>Cancel</Button>
        <Button type="submit" disabled={!command.trim()}>Run</Button>
      </div>
    </form>
  );
}

export function TerminalAppearancePopover({ sessionId }: { sessionId: string }) {
  const [open, setOpen] = useState(false);
  return <Popover.Root open={open} onOpenChange={setOpen}>
    <Popover.Trigger asChild><Button type="button" size="icon-sm" variant="ghost" className="size-7 shrink-0" aria-label="Terminal appearance" title="Customize this terminal"><Palette className="size-4"/></Button></Popover.Trigger>
    <Popover.Portal><Popover.Content align="end" side="bottom" sideOffset={6} collisionPadding={10} className="z-[100] w-[min(352px,calc(100vw-20px))] max-h-[var(--radix-popover-content-available-height)] overflow-y-auto rounded-2xl border border-border bg-popover p-3 text-popover-foreground shadow-lg outline-none" aria-label="Terminal appearance">
      <CompactAppearance key={sessionId} sessionId={sessionId} onDone={()=>setOpen(false)}/>
    </Popover.Content></Popover.Portal>
  </Popover.Root>;
}

// The palette is explicit user-selectable data, not hardcoded shell theme chrome.
const COLOR_ROWS = [
 ["#0e2847","#193b69","#2b64b6","#387fec","#5196ec","#66a9ef","#a4cdf5","#d0e3f7","#e7f1fb"],
 ["#291a45","#4a2c80","#7543c5","#8450e6","#a47ceb","#b69af0","#c8afea","#ddcdf5","#eee6f9"],
 ["#492032","#863d5e","#cb6193","#ed76ac","#f48ebc","#f8a7c9","#fac2d9","#fbd7e6","#fcebf2"],
 ["#41240e","#803e20","#cd5e2d","#ed7e39","#f18e56","#f4a07b","#f6b89a","#f8d0b8","#fbeddf"],
 ["#4a2d09","#926020","#d9a435","#f4c547","#f8d465","#f9db81","#f9e49e","#fbedbc","#fbf5e0"],
 ["#17371e","#2d6735","#469944","#55b358","#6bc57e","#86d19a","#a3e0b5","#c0e9cb","#e0f2e5"],
 ["#161616","#454952","#777f8c","#949aa3","#abafb6","#c0c2c6","#d4d5d7","#e7e7e7","#ffffff"],
] as const;
function AppearanceSelect({value,onChange,options,label}:{value:string;onChange:(v:string)=>void;options:{value:string;label:string}[];label:string}){
 return <Select.Root value={value} onValueChange={onChange}>
 <Select.Trigger aria-label={label} className="flex h-8 w-full min-w-0 items-center justify-between gap-2 rounded-xl border border-border bg-background px-2.5 text-[13px] font-normal text-foreground outline-none focus-visible:ring-1 focus-visible:ring-foreground"><span className="min-w-0 truncate"><Select.Value/></span><Select.Icon><ChevronDown size={14} className="opacity-60"/></Select.Icon></Select.Trigger>
 <Select.Portal><Select.Content position="popper" sideOffset={4} collisionPadding={10} className="z-[120] min-w-[var(--radix-select-trigger-width)] max-h-[min(250px,var(--radix-select-content-available-height))] overflow-auto rounded-xl border border-border bg-popover p-1 text-popover-foreground shadow-lg"><Select.Viewport>{options.map(o=><Select.Item key={o.value} value={o.value} className="flex min-h-7 cursor-default items-center gap-2 rounded-md px-2 text-[13px] outline-none data-[highlighted]:bg-muted"><Select.ItemText>{o.label}</Select.ItemText><Select.ItemIndicator className="ml-auto"><Check size={13}/></Select.ItemIndicator></Select.Item>)}</Select.Viewport></Select.Content></Select.Portal>
 </Select.Root>;
}
function CompactAppearance({sessionId,onDone}:{sessionId:string;onDone:()=>void}){
 const appearance=useSessionAppearance(sessionId);
 const session=useTerminalSessionStore(s=>s.sessions.find(x=>x.id===sessionId));
 const patch=useTerminalAppearanceStore(s=>s.patchSession);
 const setProfile=useTerminalAppearanceStore(s=>s.setProfile);
 const reset=useTerminalAppearanceStore(s=>s.resetSession);
 const setDefaultProfile=useTerminalAppearanceStore(s=>s.setDefaultProfile);
 const setDefaultFont=useTerminalAppearanceStore(s=>s.setDefaultFont);
 const savedProfiles=useTerminalAppearanceStore(s=>s.savedProfiles);
 const saveProfile=useTerminalAppearanceStore(s=>s.saveProfile);
 const applySaved=useTerminalAppearanceStore(s=>s.applySavedProfile);
 const [adding,setAdding]=useState(false);
 const [name,setName]=useState("");
 const [savedId,setSavedId]=useState("");
 const [target,setTarget]=useState<"background"|"foreground">("background");
 const [paletteOpen,setPaletteOpen]=useState(false);
 const [customOpen,setCustomOpen]=useState(false);
 const color=appearance.theme[target];
 const [hex,setHex]=useState(color);
 useEffect(()=>setHex(color),[color,target]);
 const choose=(value:string)=>patch(sessionId,{[target]:value});
 const control="h-8 w-full min-w-0 rounded-lg border border-border bg-background px-2 text-[13px] font-normal text-foreground";
 const label="text-[12px] font-medium text-foreground";
 const swatch=(value:string)=> <button key={value} type="button" aria-label={target+" "+value} aria-pressed={value.toLowerCase()===color.toLowerCase()} title={value} onClick={()=>choose(value)} className="aspect-square min-w-0 rounded-md border border-border aria-pressed:ring-2 aria-pressed:ring-foreground aria-pressed:ring-offset-1 aria-pressed:ring-offset-background" style={{background:value}}/>;
 return <div className="flex min-w-0 flex-col gap-3 text-[13px] leading-relaxed">
   <div className="flex items-center gap-2"><div className="min-w-0 flex-1"><h3 className="text-[15px] font-semibold leading-5 text-foreground">Appearance</h3><p className="truncate text-[12px] text-muted-foreground">{session?.title||"Terminal"} · This session</p></div><button type="button" aria-label="Close appearance" onClick={onDone} className="rounded-full p-1.5 hover:bg-muted"><X size={16}/></button></div>
   <div className="grid gap-1"><div className="flex items-center justify-between"><span className={label}>Profile</span><button type="button" className="flex items-center gap-1 rounded-lg px-2 py-1 text-[12px] hover:bg-muted" onClick={()=>setAdding(v=>!v)}><Plus size={14}/> Add</button></div><AppearanceSelect label="Terminal profile" value={savedId||appearance.profileId} onChange={v=>{if(savedProfiles.some(p=>p.id===v)){applySaved(sessionId,v);setSavedId(v)}else{setProfile(sessionId,v as (typeof TERMINAL_PROFILES)[number]["id"]);setSavedId("")}}} options={[...TERMINAL_PROFILES.map(p=>({value:p.id,label:p.label})),...savedProfiles.map(p=>({value:p.id,label:p.name}))]}/>
   {adding&&<form className="flex gap-2" onSubmit={e=>{e.preventDefault();const id=saveProfile(sessionId,name);if(id){setSavedId(id);setAdding(false);setName("")}}}><Input aria-label="Profile name" placeholder="Name this profile" maxLength={60} value={name} onChange={e=>setName(e.target.value)} className="h-8 min-w-0 text-[13px]"/><Button type="submit" size="sm" disabled={!name.trim()}>Save</Button></form>}</div>
   <div className="rounded-lg border border-border px-3 py-2 font-mono" style={{background:appearance.theme.background,color:appearance.theme.foreground,fontFamily:appearance.fontFamily,fontSize:appearance.fontSize,fontWeight:appearance.fontWeight,lineHeight:appearance.lineHeight}}><div>❯ agentsam</div><div>Ready for your next instruction.</div></div>
   <div className="grid grid-cols-2 gap-2">
     {(["background","foreground"] as const).map(k=><button key={k} type="button" aria-expanded={paletteOpen&&target===k} onClick={()=>{setPaletteOpen(target!==k||!paletteOpen);setTarget(k)}} className="flex min-w-0 items-center gap-2 rounded-lg border border-border p-2 text-left hover:bg-muted aria-expanded:bg-muted"><span className="size-6 shrink-0 rounded-md border border-border" style={{background:appearance.theme[k]}}/><span className="min-w-0"><span className="block font-medium">{k==="background"?"Background":"Text color"}</span><span className="block truncate font-sans tabular-nums text-[11px] tracking-wide text-muted-foreground">{appearance.theme[k].toUpperCase()}</span></span><ChevronDown size={12} className="ml-auto shrink-0 opacity-60"/></button>)}
   </div>
   {paletteOpen&&<div className="grid gap-2 rounded-xl border border-border bg-muted/30 p-2.5">
      <div className="flex items-center justify-between"><span className={label}>{target==="background"?"Background":"Text"} color</span><button type="button" onClick={()=>setCustomOpen(v=>!v)} aria-expanded={customOpen} className="flex items-center gap-1 rounded-md px-1.5 py-1 text-[12px] hover:bg-muted"><Plus size={14}/> Custom</button></div>
      <div className="grid grid-cols-9 gap-1">{COLOR_ROWS.flat().map(swatch)}</div>
      {customOpen&&<div className="flex items-center gap-2"><input type="color" aria-label="Custom color" value={normalizeHex(color)||"#000000"} onChange={e=>choose(e.target.value)} className="h-8 w-9 shrink-0 cursor-pointer rounded border border-border bg-background"/><Input className="h-8 min-w-0 font-mono text-[13px]" aria-label="Color hex" value={hex} onChange={e=>{setHex(e.target.value);const v=normalizeHex(e.target.value);if(v)choose(v)}}/></div>}
   </div>}
   <div className="border-t border-border pt-3"><h4 className="mb-2 text-[13px] font-semibold">Typography</h4><label className="grid gap-1"><span className={label}>Font family</span><AppearanceSelect label="Font family" value={appearance.fontId} onChange={v=>patch(sessionId,{fontId:v as TerminalFontId})} options={TERMINAL_FONTS.map(f=>({value:f.id,label:f.label}))}/></label>
   <div className="mt-2 grid grid-cols-2 gap-2"><label className="grid gap-1"><span className={label}>Weight</span><AppearanceSelect label="Font weight" value={String(appearance.fontWeight)} onChange={v=>patch(sessionId,{fontWeight:Number(v) as TerminalFontWeight})} options={TERMINAL_FONT_WEIGHTS.map((w,i)=>({value:String(w),label:["Light","Regular","Medium","Semibold","Bold"][i]}))}/></label><label className="grid gap-1"><span className={label}>Size (px)</span><input className={control} type="number" min={FONT_SIZE_RANGE.min} max={FONT_SIZE_RANGE.max} step={0.5} value={appearance.fontSize} onChange={e=>{if(e.target.value!=="")patch(sessionId,{fontSize:Number(e.target.value)})}}/></label></div>
   <label className="mt-2 grid gap-1"><span className="flex justify-between"><span className={label}>Line height</span><span className="tabular-nums text-muted-foreground">{appearance.lineHeight.toFixed(2)}</span></span><input type="range" min={LINE_HEIGHT_RANGE.min} max={LINE_HEIGHT_RANGE.max} step={0.05} value={appearance.lineHeight} onChange={e=>patch(sessionId,{lineHeight:Number(e.target.value)})} className="w-full accent-primary"/></label></div>
   <div className="flex flex-wrap items-center justify-between gap-1 border-t border-border pt-2"><Button type="button" variant="ghost" size="icon-sm" aria-label="Reset appearance" title="Reset appearance" onClick={()=>{reset(sessionId);setSavedId("")}}><RotateCcw size={16}/></Button><Button type="button" variant="ghost" size="sm" onClick={()=>{setDefaultProfile(appearance.profileId);setDefaultFont(appearance.fontId)}}>Default profile &amp; font</Button><Button type="button" size="sm" variant="outline" className="rounded-full px-4 font-medium" onClick={onDone}><Check size={14}/> Done</Button></div>
 </div>
}

function AppearanceForm({ sessionId, onDone, compact = false }: { sessionId: string; onDone: () => void; compact?: boolean }) {
  const session = useTerminalSessionStore((s) => s.sessions.find((x) => x.id === sessionId));
  const appearance = useSessionAppearance(sessionId);
  const defaultProfileId = useTerminalAppearanceStore((s) => s.defaultProfileId);
  const defaultFontId = useTerminalAppearanceStore((s) => s.defaultFontId);
  const setDefaultFont = useTerminalAppearanceStore((s) => s.setDefaultFont);
  const patch = useTerminalAppearanceStore((s) => s.patchSession);
  const reset = useTerminalAppearanceStore((s) => s.resetSession);
  const setProfile = useTerminalAppearanceStore((s) => s.setProfile);
  const setDefaultProfile = useTerminalAppearanceStore((s) => s.setDefaultProfile);
  const [hexDraft, setHexDraft] = useState(appearance.theme.background);
  useEffect(() => setHexDraft(appearance.theme.background), [appearance.theme.background]);
  const lowContrast = appearance.contrast < MIN_CONTRAST_RATIO;
  const label = `${session?.title ?? "Terminal"}${session?.cwd ? ` · ${session.cwd}` : ""}`;

  return (
    <div className={compact ? "flex min-w-0 flex-col gap-3" : "flex flex-col gap-4"}>
      <div className="min-w-0">
        {compact ? <><h3 className="text-sm font-medium">Appearance</h3><p className="truncate text-xs text-muted-foreground" title={label}>{label} · this session</p></> : <><DialogTitle>Terminal Appearance</DialogTitle><DialogDescription>{label}. Changes apply to this terminal only.</DialogDescription></>}
      </div>

      <label className="flex flex-col gap-1 text-xs text-muted-foreground">
        Profile
        <select
          className="h-9 rounded-md bg-muted px-2 text-sm text-foreground"
          value={appearance.profileId}
          onChange={(e) => setProfile(sessionId, e.target.value as (typeof TERMINAL_PROFILES)[number]["id"])}
        >
          {TERMINAL_PROFILES.map((profile) => (
            <option key={profile.id} value={profile.id}>
              {profile.label}{profile.id === defaultProfileId ? " (default)" : ""} — {profile.hint}
            </option>
          ))}
        </select>
      </label>

      <div className="flex items-end gap-2">
        {!compact && <label className="flex flex-col gap-1 text-xs text-muted-foreground">
          Background
          <input
            type="color"
            aria-label="Background color"
            className="h-9 w-14 cursor-pointer rounded-md bg-muted p-1"
            value={appearance.theme.background}
            onChange={(e) => patch(sessionId, { background: e.target.value })}
          />
        </label>}
        <label className="flex flex-1 flex-col gap-1 text-xs text-muted-foreground">
          Hex
          <Input
            aria-label="Background hex"
            className="h-9 font-mono"
            value={hexDraft}
            onChange={(e) => {
              setHexDraft(e.target.value);
              const hex = normalizeHex(e.target.value);
              if (hex) patch(sessionId, { background: hex });
            }}
          />
        </label>
        <div
          aria-hidden
          className="grid h-9 min-w-24 place-items-center rounded-md font-mono text-xs"
          style={{ background: appearance.theme.background, color: appearance.theme.foreground }}
        >
          $ ls
        </div>
      </div>
      {compact && <div className="flex flex-wrap gap-1.5" aria-label="Background presets">
        {["#161616","#242424","#3e3e3e","#505050","#e6e6e6","#ffffff"].map(color=><button key={color} type="button" aria-label={"Background "+color} aria-pressed={appearance.theme.background.toLowerCase()===color} onClick={()=>patch(sessionId,{background:color})} className="size-6 rounded-full border border-border aria-pressed:ring-2 aria-pressed:ring-primary" style={{background:color}}/>)}
      </div>}
      <p role="status" className={lowContrast ? "text-xs text-destructive" : "text-xs text-muted-foreground"}>
        Text contrast {appearance.contrast.toFixed(1)}:1
        {lowContrast ? ` — below ${MIN_CONTRAST_RATIO}:1; the terminal raises low-contrast cells automatically.` : " — meets WCAG AA."}
      </p>

      <label className="flex flex-col gap-1 text-xs text-muted-foreground">
        Font
        <select
          aria-label="Terminal font"
          className="h-9 rounded-md border border-border bg-background px-2 text-sm text-foreground"
          value={appearance.fontId}
          onChange={(e) => patch(sessionId, { fontId: e.target.value as TerminalFontId })}
        >
          {TERMINAL_FONTS.map((font) => (
            <option key={font.id} value={font.id}>
              {font.label}{font.id === defaultFontId ? " (default)" : ""}
            </option>
          ))}
        </select>
        <span className="text-[11px]">Optional fonts use your device's installed version or fall back to System Mono.</span>
      </label>
      <div className="grid grid-cols-2 gap-3">
        <label className="flex flex-col gap-1 text-xs text-muted-foreground">
          Font size · {appearance.fontSize}px
          <input
            type="range"
            min={FONT_SIZE_RANGE.min}
            max={FONT_SIZE_RANGE.max}
            step={0.5}
            value={appearance.fontSize}
            onChange={(e) => patch(sessionId, { fontSize: Number(e.target.value) })}
          />
        </label>
        <label className="flex flex-col gap-1 text-xs text-muted-foreground">
          Line height · {appearance.lineHeight.toFixed(2)}
          <input
            type="range"
            min={LINE_HEIGHT_RANGE.min}
            max={LINE_HEIGHT_RANGE.max}
            step={0.05}
            value={appearance.lineHeight}
            onChange={(e) => patch(sessionId, { lineHeight: Number(e.target.value) })}
          />
        </label>
      </div>

      <div className="flex flex-wrap justify-between gap-2">
        <div className="flex flex-wrap gap-1">
          <Button type="button" variant="ghost" size="sm" onClick={() => reset(sessionId)}>Reset</Button>
          <Button
            type="button"
            variant="ghost"
            size="sm"
            onClick={() => setDefaultProfile(resolveSessionAppearance(sessionId).profileId)}
          >
            {compact ? "Default profile" : "Use profile as default"}
          </Button>
          <Button type="button" variant="ghost" size="sm" onClick={() => setDefaultFont(appearance.fontId)}>
            {compact ? "Default font" : "Use font as default"}
          </Button>
        </div>
        <Button type="button" size="sm" onClick={onDone}>Done</Button>
      </div>
    </div>
  );
}
