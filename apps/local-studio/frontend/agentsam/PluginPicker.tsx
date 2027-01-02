import "@/components/ui/popup.css";
import { IconAction } from "@/components/ui/icon-action";
import { useCurrentUserState } from '@/lib/auth/use-current-user';
import { AddKeyModal } from "@/components/settings/AddKeyModal";
import { useEffect, useId, useRef, useState, type CSSProperties, type KeyboardEvent, type ReactNode } from 'react';
import { Camera, Image, ListTodo, Bot, Box, Check, ChevronRight, Command as CommandIcon, Database, FileCode, Film, Folder, Globe, KeyRound, Layers, Library, Plug, Plus, Search, Settings2, ShieldCheck, Sparkles, Target, Upload, Users, Wrench, X } from 'lucide-react';
import { TerminalAppIcon } from "@/lib/icons/terminal-icon";
import type { AgentRunMode } from '@inneranimalmedia/agentsam-contracts';
import { COMPOSER_GROUPS, filterComposerCatalog, projectComposerCatalog, type ComposerCatalogEntry } from '@inneranimalmedia/agentsam-workbench/capabilities';
import { loadComposerCatalog, loadComposerSkills, projectComposerSkills } from './plugins';
import { capabilityReference, type ComposerCapabilityReference } from '@/lib/work/composer-capability-reference';
import { sideStageComposerWidgets, sideStageRegistrySnapshot } from './side-stage-actions';
import { useWorkStore } from '@/lib/work/store';
import { openBrowserSideStage } from '@/lib/work/open-browser-side-stage';
import { SETTINGS_CATALOG_CHANGED_EVENT } from '@/lib/desktop/connection-deep-link';
import { resolveComposerPopoverLayout } from './composer-popover-layout';
import { COMMANDS, runCommand } from '@/lib/commands/native-commands';
import { toast } from 'sonner';
import { announceModelInventoryChanged } from '@/lib/work/model-inventory';
import { openConnectionFix } from '@/lib/work/connection-fix';

/** A single compact capability/context picker for both + and typed @. */
function PlusMenuRow({ icon, title, hint, onClick, meta, desktopOnly = false, chevron = false, iconImage = false }: { icon: ReactNode; title: string; hint: string; onClick: () => void; meta?: string; desktopOnly?: boolean; chevron?: boolean; iconImage?: boolean }) {
  return <button type="button" className="agentsam-plugin-row agentsam-plugin-row--compact" data-desktop-only={desktopOnly || undefined} onClick={onClick}>
    <span className={iconImage ? "agentsam-plus-action-icon agentsam-plus-action-icon--image" : "agentsam-plus-action-icon"}>{icon}</span>
    <span className="agentsam-plugin-row-copy"><strong>{title}</strong><small>{hint}</small></span>
    {meta ? <small className="agentsam-plugin-row-meta">{meta}</small> : null}
    {chevron ? <ChevronRight className="agentsam-plugin-row-chevron" size={16} aria-hidden="true"/> : null}
  </button>;
}

export function PluginPicker({ targetChatId, value, onChange, onAttach, onLibrary, onImage, onWebSearch, onProject, activeMode, onModeChange, contextLabel, codeMode, onCamera, onPhotos, onGoal, onCapabilitySelect, children }: {
  targetChatId?: string;
  value: string;
  onChange: (value: string) => void;
  onAttach?: () => void;
  onLibrary?: () => void;
  onImage?: () => void;
  onWebSearch?: () => void;
  onProject?: () => void;
  activeMode?: AgentRunMode;
  onModeChange?: (mode: AgentRunMode) => void;
  contextLabel?: string;
  codeMode?: boolean;
  onCamera?: () => void;
  onPhotos?: () => void;
  onGoal?: () => void;
  onCapabilitySelect?: (reference: ComposerCapabilityReference) => void;
  children: (controls: {
    trigger: ReactNode;
    onKeyDown: (event: KeyboardEvent<HTMLTextAreaElement>) => void;
    onSelect: (position: number) => void;
    openPlugins: () => void;
  }) => ReactNode;
}) {
  const root = useRef<HTMLDivElement>(null);
  const { user } = useCurrentUserState();
  const id = useId();
  // Real mounted SideStage tabs are usable even while OAuth discovery loads.
  const [entries,setEntries] = useState<ComposerCatalogEntry[]>(() =>
    projectComposerCatalog({widgets:sideStageComposerWidgets()}));
  const [error,setError] = useState('');
  const [loading,setLoading] = useState(false);
  const [open,setOpen] = useState(false);
  const [cursor,setCursor] = useState(value.length);
  const [active,setActive] = useState(0);
  const [revision,setRevision] = useState(0);
  const [section,setSection] = useState<'mention'|'skills'|'modes'|'browser-tabs'|'commands'|'credentials'|'more'>('mention');
  const [placement,setPlacement] = useState<'above'|'below'>('above');
  const [menuMaxHeight,setMenuMaxHeight] = useState(0);
  const [menuPosition,setMenuPosition] = useState<{left:number;top:number|null;bottom:number|null;width:number}|null>(null);
  const [browserTabs,setBrowserTabs] = useState<Array<{id:string;title:string;url:string}>>([]);
  const [query,setQuery] = useState('');
  const [mentionFromComposer,setMentionFromComposer] = useState(false);
  const [commandFromComposer,setCommandFromComposer] = useState(false);
  const [addProviderSecretOpen,setAddProviderSecretOpen] = useState(false);
  const [skills,setSkills] = useState<Array<{id:string;name:string;trigger:string;description?:string;icon?:string}>>([]);
  const [skillsError,setSkillsError] = useState('');
  const [skillsLoading,setSkillsLoading] = useState(false);
  useEffect(()=>{setSkills([]);setEntries(projectComposerCatalog({widgets:sideStageComposerWidgets()}));setRevision(n=>n+1);setOpen(false);},[user?.id]);
  useEffect(() => {
    const openForChat = (event: Event) => {
      if (!targetChatId || (event as CustomEvent).detail?.chatId !== targetChatId) return;
      setOpen(true); setMentionFromComposer(false); setCommandFromComposer(false); setSection('mention'); setQuery(''); setActive(0); setRevision(n=>n+1);
    };
    window.addEventListener('agentsam:conversation-plugins', openForChat);
    return () => window.removeEventListener('agentsam:conversation-plugins', openForChat);
  }, [targetChatId]);
  useEffect(() => {
    if (!user?.id || !open || (section !== 'skills' && section !== 'mention')) return;
    const controller = new AbortController();
    setSkillsLoading(true); setSkillsError('');
    loadComposerSkills(controller.signal).then(items=>{if(!controller.signal.aborted)setSkills(items);})
      .catch(error => {if(!controller.signal.aborted){setSkills([]);setSkillsError(error.message);}})
      .finally(() => {if(!controller.signal.aborted)setSkillsLoading(false);});
    return () => controller.abort();
  }, [open,section,revision,user?.id]);
  const match=mentionFromComposer ? value.slice(0,cursor).match(/(?:^|\s)@([\w.-]*)$/) : null;
  const commandMatch=commandFromComposer ? value.slice(0,cursor).match(/(?:^|\s)\/([\w-]*)$/) : null;
  // Built-in actions are callbacks, while plugins and skills are entirely catalog-driven.
  const actions = [
    {id:'files',label:'Add photos & files',description:'Upload from device',icon:'files',run:onAttach},
    {id:'library',label:'Add from Library',description:'Browse saved media and files',icon:'library',run:onLibrary},
    {id:'photos',label:'Photos',description:'Choose images',icon:'image',run:onPhotos},
    {id:'camera',label:'Camera',description:'Capture an image',icon:'camera',run:onCamera},
    {id:'create-image',label:'Create image',description:'Visualize anything',icon:'image',run:onImage},
    {id:'browser-tabs',label:'Add browser tabs',description:'Use open browser tabs',icon:'browser',run:openBrowserTabPicker},
    {id:'web-search',label:'Web search',description:'Find current information',icon:'globe',run:onWebSearch},
    {id:'project',label:'Work in a project',description:'Start or continue work in a project',icon:'folder',run:onProject},
    {id:'plan',label:'Plan mode',description:'Switch between agent and plan mode',icon:'plan',run:codeMode&&onModeChange?()=>onModeChange(activeMode==='plan'?'agent':'plan'):undefined},
    {id:'goal',label:'Pursue goal',description:'Create a goal for this workspace',icon:'target',run:codeMode?onGoal:undefined},
    {id:'more',label:'More',description:'Commands, skills, modes and settings',icon:'settings',run:()=>{setOpen(true);setSection('more');setQuery('');}},
  ].filter(action=>typeof action.run==='function');
  const localActions: ComposerCatalogEntry[] = actions.map(action=> ({
    id:'action:'+action.id,kind:'action',label:action.label,description:action.description,
    mention:'@'+action.id,ready:true,status:'available',icon:action.icon,action:{type:'local-action'},
  }));
  const filtered=filterComposerCatalog([...localActions,...entries,...projectComposerSkills(skills)],match ? match[1] : query);
  const hasSearch=Boolean((match ? match[1] : query).trim());
  // The results pane is height-limited and scrollable; do not silently hide installed plugins after an arbitrary first page.
  const ordered=hasSearch ? filtered : [...filtered].sort((a,b)=>Number(b.ready)-Number(a.ready));
  const shownGroups=COMPOSER_GROUPS.map(group=>({
    ...group,
    entries:ordered.filter(entry=>entry.kind===group.kind),
  })).filter(group=>group.entries.length>0);
  // Keyboard navigation follows the displayed groups, not the unsorted catalog.
  const shown=shownGroups.flatMap(group=>group.entries);
  const shownIndexes=new Map(shown.map((entry,index)=>[entry.id,index]));
  useEffect(() => {
    if (!open || section !== 'mention') return;
    const list=root.current?.querySelector<HTMLElement>('.agentsam-plugin-results');
    const row=list?.querySelector<HTMLElement>('[data-active="true"]');
    if(list&&row){const viewport=list.getBoundingClientRect();const item=row.getBoundingClientRect();if(item.top<viewport.top)list.scrollTop+=item.top-viewport.top;else if(item.bottom>viewport.bottom)list.scrollTop+=item.bottom-viewport.bottom;}
  }, [open,section,active,query,match?.[1]]);
  useEffect(() => {
    if (section==='mention') setActive(index=>Math.max(0,Math.min(shown.length-1,index)));
  }, [section,shown.length]);
  const commandQuery=(commandMatch?.[1] ?? query).toLowerCase();
  const shownCommands=COMMANDS.filter(command=>command.palette && (command.title+' '+command.group+' '+command.id).toLowerCase().includes(commandQuery)).slice(0,60);

  useEffect(() => {
    if(!user?.id)return;
    let cancelled=false;
    setLoading(true); setError('');
    const controller=new AbortController();
    loadComposerCatalog(controller.signal).then(items => {
      if(!cancelled) setEntries(items);
    }).catch((e:Error)=>{
      if(!cancelled) {
        // Do not fabricate connections when OAuth/MCP discovery fails.
        setEntries(projectComposerCatalog({widgets:sideStageComposerWidgets()}));
        setError(e.message||'Connections unavailable');
      }
    }).finally(()=>{ if(!cancelled)setLoading(false); });
    return ()=>{cancelled=true;controller.abort();};
  },[revision,user?.id]);
  useEffect(() => {
    const refresh = () => setRevision(n => n + 1);
    window.addEventListener(SETTINGS_CATALOG_CHANGED_EVENT, refresh);
    return () => window.removeEventListener(SETTINGS_CATALOG_CHANGED_EVENT, refresh);
  }, []);
  useEffect(() => {
    const close=(event:PointerEvent)=>{
      if(!root.current?.contains(event.target as Node))setOpen(false);
    };
    const escape=(event:globalThis.KeyboardEvent)=>{ if(event.key==='Escape') setOpen(false); };
    document.addEventListener('pointerdown',close);
    document.addEventListener('keydown',escape);
    return ()=>{ document.removeEventListener('pointerdown',close); document.removeEventListener('keydown',escape); };
  },[]);
  useEffect(() => {
    if (!open) return;
    const updatePlacement = () => {
      const host = root.current;
      if (!host) return;
      const hostRect = host.getBoundingClientRect();
      // The host can span the full 1120px composer column while the visible
      // composer is narrower (especially in Work/Code). Anchor to the actual
      // composer surface so + and @ menus follow the control users clicked.
      const anchor = host.querySelector<HTMLElement>('.agentsam-composer-surface, .as-code-composer-surface, .mini-agentsam-composer') ?? host;
      const rect = anchor.getBoundingClientRect();
      const visual = window.visualViewport;
      const themeTokens = getComputedStyle(document.documentElement);
      const menuRows = Number.parseInt(themeTokens.getPropertyValue('--menu-rows'), 10) || 7;
      const configuredRowHeight = Number.parseFloat(themeTokens.getPropertyValue('--menu-row-h')) || 36;
      const rowHeight = window.matchMedia('(pointer: coarse)').matches ? Math.max(44, configuredRowHeight) : configuredRowHeight;
      const { placement: nextPlacement, maxHeight } = resolveComposerPopoverLayout({
        gap: 8,
        anchorTop: rect.top,
        anchorBottom: rect.bottom,
        visibleTop: (visual?.offsetTop ?? 0) + 64,
        visibleBottom: (visual ? visual.offsetTop + visual.height : window.innerHeight) - 12,
        menuRows,
        rowHeight,
        chromeHeight: section === 'mention' ? 76 : 84,
      });
      const viewportLeft = visual?.offsetLeft ?? 0;
      const viewportWidth = visual?.width ?? window.innerWidth;
      const maxWidth = Math.max(0, viewportWidth - 24);
      // The + and @ menus are extensions of the composer, so their width
      // tracks its measured surface instead of fixed 276/440/520px presets.
      const width = Math.min(rect.width, maxWidth);
      const desiredLeft = rect.left - hostRect.left;
      const minLeft = Math.max(0, viewportLeft - hostRect.left + 12);
      const maxLeft = Math.max(minLeft, viewportLeft + viewportWidth - width - 12 - hostRect.left);
      const left = Math.max(minLeft, Math.min(desiredLeft, maxLeft));
      setPlacement(nextPlacement);
      setMenuMaxHeight(maxHeight);
      setMenuPosition({
        left,
        top: nextPlacement === 'below' ? Math.max(0, rect.bottom - hostRect.top + 8) : null,
        bottom: nextPlacement === 'above' ? Math.max(0, hostRect.bottom - rect.top + 8) : null,
        width,
      });
    };
    updatePlacement();
    const frame = requestAnimationFrame(updatePlacement);
    const observer = typeof ResizeObserver !== 'undefined' ? new ResizeObserver(updatePlacement) : null;
    if (root.current) {
      observer?.observe(root.current);
      const anchor = root.current.querySelector<HTMLElement>('.agentsam-composer-surface, .as-code-composer-surface, .mini-agentsam-composer');
      if (anchor) observer?.observe(anchor);
    }
    window.addEventListener('resize', updatePlacement);
    window.addEventListener('scroll', updatePlacement, true);
    window.visualViewport?.addEventListener('resize', updatePlacement);
    window.visualViewport?.addEventListener('scroll', updatePlacement);
    return () => {
      cancelAnimationFrame(frame);
      observer?.disconnect();
      window.removeEventListener('resize', updatePlacement);
      window.removeEventListener('scroll', updatePlacement, true);
      window.visualViewport?.removeEventListener('resize', updatePlacement);
      window.visualViewport?.removeEventListener('scroll', updatePlacement);
    };
  }, [open, section, codeMode]);

  function replaceMention(entry:ComposerCatalogEntry, insert:boolean, restoreFocus=true) {
    if(!match)return;
    const start=cursor-match[1].length-1;
    const end=cursor;
    const left=value.slice(0,start);
    const right=value.slice(end);
    const replacement=insert ? (left&&!/\s$/.test(left)?' ':'')+entry.mention+' ' : '';
    const updated=left+replacement+right;
    onChange(updated);
    if(restoreFocus)requestAnimationFrame(()=>{
      const textarea=root.current?.querySelector('textarea');
      textarea?.focus();
      textarea?.setSelectionRange(left.length+replacement.length,left.length+replacement.length);
    });
  }
  function choose(entry:ComposerCatalogEntry){
    if(entry.action.type==='local-action'){
      replaceMention(entry,false,false);
      setMentionFromComposer(false);
      setOpen(false);
      const action=actions.find(item=>'action:'+item.id===entry.id);
      if(action?.id==='browser-tabs'){setOpen(true);openBrowserTabPicker();}
      else action?.run?.();
      return;
    }
    const reference=capabilityReference(entry);
    if(reference){
      if(!onCapabilitySelect){toast.message('Select this capability in the main conversation to use it.');return;}
      replaceMention(entry,false);
      onCapabilitySelect(reference);
      setOpen(false);
      return;
    }
    if(entry.action.type==='open-side-stage'&&entry.ready){
      const stage = sideStageRegistrySnapshot().actions.find(item => entry.id === 'widget:' + item.id);
      // An @ reference cannot manufacture a stage that the authenticated
      // runtime catalog has not actually registered.
      if (!stage) { setOpen(false); return; }
      const work = useWorkStore.getState();
      const kind = stage.tabKind as Parameters<typeof work.openSideTab>[0];
      const existing = work.sideTabs.find(item => item.kind === kind);
      work.openSideTab(kind, {
        title: stage.label,
        pluginId: stage.renderer === "builtin" ? undefined : stage.pluginId,
        stageId: stage.renderer === "builtin" ? undefined : stage.stageId,
        ...(kind === "design" && !existing ? { url: "/admin/design-canvas/" } : {}),
        parentChatId: kind === "goal" ? work.activeChatId : null,
        ephemeral: false,
      });
      replaceMention(entry,false);
    } else if(entry.action.type==='open-side-stage'){
      window.dispatchEvent(new CustomEvent('agentsam:navigate', { detail: { to: '/admin/settings/customize?view=apps' } }));
      replaceMention(entry,false);
    } else if(entry.action.type==='setup'||!entry.ready){
      // Never a dead end or a settings redirect: modal with one-click repair.
      replaceMention(entry,false,false);
      openConnectionFix({
        kind:'plugin',
        title:(entry.status==='reconnect'?'Reconnect ':'Connect ')+entry.label,
        description:entry.status==='reconnect'
          ? entry.label+' needs to be reconnected before the agent can use it. Reconnecting takes you through the provider sign-in and back.'
          : entry.status==='enable'
            ? entry.label+' is installed but switched off. Open connection settings to enable it.'
            : entry.label+' is not connected yet. Connect it so the agent can use it in this conversation.',
        setupUrl:entry.setupUrl,
        actionLabel:entry.setupUrl?(entry.status==='reconnect'?'Reconnect':'Connect'):undefined,
      });
    } else {
      const start=match?cursor-match[1].length-1:value.length;
      const end=match?cursor:value.length;
      const left=value.slice(0,start);
      const right=value.slice(end);
      const replacement=(left&&!/\s$/.test(left)?' ':'')+entry.mention+' ';
      const updated=left+replacement+right;
      onChange(updated);
      requestAnimationFrame(()=>{
        const textarea=root.current?.querySelector('textarea');
        textarea?.focus();
        textarea?.setSelectionRange(left.length+replacement.length,left.length+replacement.length);
      });
    }
    setOpen(false);
  }
  function chooseCommand(command: (typeof COMMANDS)[number]) {
    const start=commandMatch ? cursor-commandMatch[1].length-1 : cursor;
    const end=commandMatch ? cursor : cursor;
    if(commandMatch) onChange(value.slice(0,start)+value.slice(end));
    setOpen(false);
    setCommandFromComposer(false);
    requestAnimationFrame(()=>{
      if(commandMatch) {
        const textarea=root.current?.querySelector('textarea');
        textarea?.focus();
        textarea?.setSelectionRange(start,start);
      }
      void runCommand(command.id).then(result=>{
        if(result==='unhandled') toast.error(command.title+' is not available in this session.');
      }).catch(error=>toast.error(error instanceof Error?error.message:'The command could not run.'));
    });
  }
  function safeBrowserTabUrl(raw: string): string | null {
    try {
      const url = new URL(raw);
      if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password) return null;
      url.hash = '';
      for (const key of [...url.searchParams.keys()]) {
        if (/(token|secret|password|session|auth|api[_-]?key|^code$)/i.test(key)) url.searchParams.delete(key);
      }
      return url.toString();
    } catch { return null; }
  }
  function openBrowserTabPicker() {
    const tabs = useWorkStore.getState().sideTabs
      .filter(tab => tab.kind === 'browser')
      .map(tab => ({ id: tab.id, title: tab.title || tab.url, url: safeBrowserTabUrl(tab.url) }))
      .filter((tab): tab is {id:string;title:string;url:string} => Boolean(tab.url));
    setBrowserTabs(tabs);
    setActive(0);
    setSection('browser-tabs');
  }
  function chooseBrowserTab(tab: {id:string;title:string;url:string}) {
    const reference = `Browser tab: ${tab.title}\nURL: ${tab.url}`;
    onChange([value.trim(), reference].filter(Boolean).join('\n\n'));
    setOpen(false);
    requestAnimationFrame(() => root.current?.querySelector('textarea')?.focus());
  }
  function onKeyDown(event:KeyboardEvent<HTMLTextAreaElement>) {
    if(!open||event.nativeEvent.isComposing)return;
    if(section==='more'||section==='skills'||section==='modes'||section==='credentials') { if(event.key==='Escape'){event.preventDefault();setOpen(false);} return; }
    if(section==='commands') {
      if(event.key==='Escape'){event.preventDefault();event.stopPropagation();setOpen(false);}
      else if(event.key==='ArrowDown'||event.key==='ArrowUp'){event.preventDefault();setActive(index=>Math.max(0,Math.min(shownCommands.length-1,index+(event.key==='ArrowDown'?1:-1))));}
      else if(event.key==='Enter'&&shownCommands[active]){event.preventDefault();event.stopPropagation();chooseCommand(shownCommands[active]);}
      return;
    }
    if(section==='browser-tabs') {
      if(event.key==='Escape') { event.preventDefault(); event.stopPropagation(); setOpen(false); }
      else if(event.key==='ArrowDown'||event.key==='ArrowUp') {
        event.preventDefault();
        setActive(index=>Math.max(0,Math.min(browserTabs.length-1,index+(event.key==='ArrowDown'?1:-1))));
      } else if(event.key==='Enter'&&browserTabs[active]) {
        event.preventDefault(); event.stopPropagation(); chooseBrowserTab(browserTabs[active]);
      }
      return;
    }
    if(event.key==='Escape'){
      event.preventDefault();event.stopPropagation();setOpen(false);
    } else if(event.key==='ArrowDown'||event.key==='ArrowUp'){
      event.preventDefault();
      setActive(index=>Math.max(0,Math.min(shown.length-1,index+(event.key==='ArrowDown'?1:-1))));
    } else if(event.key==='Enter'){
      event.preventDefault();event.stopPropagation();if(shown[active])choose(shown[active]);
    }
  }
  const icons={
    library:Library,image:Image,camera:Camera,folder:Folder,plan:ListTodo,settings:Settings2,globe:Globe,browser:Globe,files:Upload,'file-code':FileCode,
    artifacts:Box,box:Box,ship:Upload,cad:Layers,layers:Layers,layout:Layers,
    database:Database,cli:TerminalAppIcon,terminal:TerminalAppIcon,'square-terminal':TerminalAppIcon,
    coworker:Users,users:Users,target:Target,film:Film,plug:Plug,
  };
  function rowIcon(entry:ComposerCatalogEntry){
    if(entry.iconUrl)return <span className="agentsam-plugin-icon">
      <img className="plugin-icon-light" src={entry.iconUrl} alt="" />
      <img className="plugin-icon-dark" src={entry.iconDarkUrl||entry.iconUrl} alt="" />
    </span>;
    const Component=(icons as Record<string,typeof Plug>)[entry.icon||'']||
      (icons as Record<string,typeof Plug>)[entry.id.split(':').pop()||'']||
      (entry.kind==='connection'?ShieldCheck:entry.kind==='mcp'?Wrench:entry.kind==='agent'?Bot:entry.kind==='skill'?Sparkles:Plug);
    return <Component size={17} aria-hidden="true" />;
  }

  return <div className="agentsam-plugin-host" ref={root}>
    {children({
      trigger:<IconAction type="button" className="as-nav-button" label="Add tools and plugins" hint="Add tools and plugins" aria-haspopup="dialog" aria-expanded={open} aria-controls={id}
        onClick={()=>{setOpen(!open);setMentionFromComposer(false);setCommandFromComposer(false);setSection('mention');setQuery('');setActive(0);setRevision(n=>n+1);}}><Plus size={19}/></IconAction>,
      onKeyDown,
      openPlugins:()=>{setOpen(true);setMentionFromComposer(false);setCommandFromComposer(false);setSection('mention');setQuery('');setActive(0);setRevision(n=>n+1);},
      onSelect:(position)=>{
        setCursor(position);
        setActive(0);
        const textarea=root.current?.querySelector('textarea');
        const before=textarea?.value.slice(0,position) ?? value.slice(0,position);
        const typingMention=Boolean(before.match(/(?:^|\s)@([\w.-]*)$/));
        const typingCommand=!typingMention&&Boolean(before.match(/(?:^|\s)\/([\w-]*)$/));
        if(typingMention&&!open)setRevision(n=>n+1);
        setMentionFromComposer(typingMention);
        setCommandFromComposer(typingCommand);
        if(typingMention)setSection('mention');
        else if(typingCommand)setSection('commands');
        setOpen(typingMention||typingCommand);
      },
    })}
    {open&&<div className="agentsam-popup-surface agentsam-plugin-menu" data-state="open" id={id} role="dialog" aria-label="Add to your message" data-placement={placement} data-section={section} data-code-menu={codeMode ? "true" : undefined} data-typed-mention={Boolean(match)} data-typed-command={Boolean(commandMatch)} style={{
      '--agentsam-plugin-menu-max-height':`${menuMaxHeight}px`,
      ...(menuPosition ? {
        left:`${menuPosition.left}px`,
        top:menuPosition.top === null ? 'auto' : `${menuPosition.top}px`,
        bottom:menuPosition.bottom === null ? 'auto' : `${menuPosition.bottom}px`,
        width:`${menuPosition.width}px`,
        minWidth:0,
      } : {}),
    } as CSSProperties}>
      {<div className="agentsam-plugin-heading">
        {section!=='mention' && !(section==='commands' && commandMatch) && <button type="button" className="as-nav-button" aria-label="Back to add menu" onClick={()=>{setSection('mention');setQuery('');setMentionFromComposer(false);setCommandFromComposer(false);setActive(0);}}>Back</button>}
        <strong>{section==='more'?'More':section==='skills'?'Skills':section==='commands'?'Slash commands':section==='credentials'?'Keys & secrets':section==='modes'?'Agent mode':section==='browser-tabs'?'Add browser tabs':'Plugins and tools'}</strong>
        <IconAction type="button" className="as-nav-button" label="Close capabilities" onClick={()=>setOpen(false)}><X size={16}/></IconAction>
      </div>}
      {section==='mention' && match && <div className="agentsam-plugin-mention-hint"><Search size={15} aria-hidden="true"/><span>{match[1] ? '@'+match[1] : 'Type to find a capability'}</span><kbd>↑ ↓</kbd><kbd>↵</kbd></div>}
      {section==='more' ? <div className="agentsam-plugin-sections">
        <PlusMenuRow icon={<CommandIcon size={17}/>} title="Slash commands" hint="Search actions and commands" chevron onClick={()=>{setCommandFromComposer(false);setMentionFromComposer(false);setSection('commands');setQuery('');setActive(0);}}/>
        {onModeChange&&<PlusMenuRow icon={<Bot size={17}/>} title={`Mode · ${(activeMode||'agent').replace(/^./,letter=>letter.toUpperCase())}`}
          hint="Agent, Ask, Plan, Debug or Multitask" chevron onClick={()=>setSection('modes')}/>}
        <PlusMenuRow icon={<Sparkles size={17}/>} title="Skills" hint="Private instructions and knowledge" chevron onClick={()=>setSection('skills')}/>
        <PlusMenuRow icon={<KeyRound size={17}/>} title="Keys & secrets" hint="Use saved provider credentials" chevron
          onClick={()=>{setMentionFromComposer(false);setCommandFromComposer(false);setSection('credentials');setQuery('');setActive(0);}}/>
        <PlusMenuRow icon={<Settings2 size={17}/>} title="Manage plugins" hint="Install, enable and connect plugins"
          onClick={()=>{setOpen(false);window.dispatchEvent(new CustomEvent('agentsam:navigate',{detail:{to:'/admin/settings/customize?view=plugins'}}));}}/>
      </div> : section==='modes' ? <div className="agentsam-plugin-sections" data-work-plus-menu="">
        {([['agent','Execute and open surfaces'],['plan','Design technical plans'],['debug','Inspect, prove and fix'],['multitask','Coordinate managed workflows'],['ask','Answer questions']] as const).map(([mode,description])=><button key={mode} type="button" className="agentsam-plugin-row agentsam-plugin-row--compact" aria-pressed={activeMode===mode} onClick={()=>{onModeChange?.(mode);setOpen(false);}}><Bot size={16}/><span className="agentsam-plugin-row-copy"><strong>{mode[0].toUpperCase()+mode.slice(1)}</strong><small>{description}</small></span>{activeMode===mode?<Check size={16}/>:null}</button>)}
      </div> : section==='browser-tabs' ? <div className="agentsam-plugin-sections">
        {browserTabs.length ? browserTabs.map((tab,index)=><button key={tab.id} type="button" aria-label={tab.title} className="agentsam-plugin-row agentsam-plugin-row--compact" data-active={index===active} onClick={()=>chooseBrowserTab(tab)}>
          <Globe size={17}/><span className="agentsam-plugin-row-copy">{tab.title}<small>{tab.url}</small></span>
        </button>) : <>
          <p className="agentsam-plugin-notice">There are no open browser tabs yet. Open a page in AgentSam Browser, then return here to add it to your message.</p>
          <PlusMenuRow icon={<Globe size={17}/>} title="Open Browser" hint="Open a browser workspace" onClick={()=>{setOpen(false);openBrowserSideStage();}}/>
        </>}
      </div> : <>
        {section!=='credentials' && !(section==='mention' && match) && !(section==='commands' && commandMatch) && <div className="agentsam-plugin-search-wrap">
          <Search size={16} aria-hidden="true"/>
          <input type="search" aria-label={'Search '+section} placeholder={section==='mention'?'Search actions, plugins and skills…':section==='commands'?'Search commands…':'Search '+section+'…'} value={query} autoFocus onChange={event=>{setQuery(event.target.value);setActive(0);}} className="agentsam-plugin-search" onKeyDown={event=>{
            if(event.key==='Escape'){event.preventDefault();setOpen(false);}
            if(section==='mention'&&(event.key==='ArrowDown'||event.key==='ArrowUp')){
              event.preventDefault();setActive(index=>Math.max(0,Math.min(shown.length-1,index+(event.key==='ArrowDown'?1:-1))));
            }
            if(section==='mention'&&event.key==='Enter'){
              event.preventDefault();if(shown[active])choose(shown[active]);
            }
            if(section==='commands'&&(event.key==='ArrowDown'||event.key==='ArrowUp')){
              event.preventDefault();setActive(index=>Math.max(0,Math.min(shownCommands.length-1,index+(event.key==='ArrowDown'?1:-1))));
            }
            if(section==='commands'&&event.key==='Enter'&&shownCommands[active]){
              event.preventDefault();chooseCommand(shownCommands[active]);
            }
          }}/>
        </div>}
        {section==='credentials' ? <div className="agentsam-plugin-results" aria-label="Account vault actions">
          <PlusMenuRow icon={<Plus size={17}/>} title="Add provider secret" hint="Save a BYOK credential to your account vault" onClick={()=>{setOpen(false);setAddProviderSecretOpen(true);}}/>
          <PlusMenuRow icon={<KeyRound size={17}/>} title="Manage provider secrets" hint="Review and manage saved provider credentials" onClick={()=>{setOpen(false);window.dispatchEvent(new CustomEvent('agentsam:navigate',{detail:{to:'/admin/settings/keys?view=secrets'}}));}}/>
          <PlusMenuRow icon={<ShieldCheck size={17}/>} title="Manage AgentSam keys" hint="CLI, SDK and machine credentials" onClick={()=>{setOpen(false);window.dispatchEvent(new CustomEvent('agentsam:navigate',{detail:{to:'/admin/settings/keys'}}));}}/>
        </div> : section==='commands' ? <div className="agentsam-plugin-results" role="listbox" aria-label="Slash commands">
          {!shownCommands.length&&<p className="agentsam-plugin-notice">No matching commands.</p>}
          {shownCommands.map((command,index)=><button type="button" key={command.id} role="option" aria-selected={index===active} data-active={index===active} className="agentsam-plugin-row agentsam-plugin-row--compact" onClick={()=>chooseCommand(command)}>
            <span className="agentsam-plus-action-icon"><CommandIcon size={17}/></span>
            <span className="agentsam-plugin-row-copy"><strong>{command.title}</strong><small>{command.id}</small></span>
            <small className="agentsam-plugin-row-meta">{command.group}</small>
          </button>)}
        </div> : section==='skills' ? <div className="agentsam-plugin-results" role="listbox" aria-label="Your skills">
          {skillsLoading&&<p role="status" className="agentsam-plugin-notice">Loading your skills…</p>}
          {skillsError&&<p role="alert" className="agentsam-plugin-notice">{skillsError} <button type="button" onClick={()=>setRevision(n=>n+1)}>Retry</button></p>}
          {!skillsLoading&&!skillsError&&!skills.length&&<p className="agentsam-plugin-notice">No private skills yet. Create one in Settings.</p>}
          {skills.filter(skill=>(skill.name+' '+skill.description+' '+skill.trigger).toLowerCase().includes(query.toLowerCase())).map(skill=>{
            const iconUrl=typeof skill.icon==='string'&&skill.icon.startsWith('/api/brand-assets/composer-actions/v1/')?skill.icon:null;
            return <button type="button" key={skill.id} aria-label={skill.name} className="agentsam-plugin-row agentsam-plugin-row--compact" onClick={()=>{const entry=projectComposerSkills([skill])[0];if(entry)choose(entry);}}>
              <span className={iconUrl?"agentsam-plus-action-icon agentsam-plus-action-icon--image":"agentsam-plus-action-icon"}>{iconUrl?<img className="agentsam-composer-action-image" src={iconUrl} alt="" aria-hidden="true" draggable={false}/>:<Sparkles size={17}/>}</span>
              <span className="agentsam-plugin-row-copy">{skill.name}<small>{skill.description||skill.trigger}</small></span>
            </button>;
          })}
          <a className="agentsam-plugin-row agentsam-plugin-row--compact" href="/admin/settings/skills"><Wrench size={17}/><span className="agentsam-plugin-row-copy"><strong>Manage skills</strong></span></a>
        </div> : <>
          <div className="agentsam-plugin-results" role="listbox" aria-label="Available plugins and tools">
            {error&&<p role="status" className="agentsam-plugin-notice">Some connected services couldn't be loaded. Available tools are still shown.</p>}
            {loading&&<p role="status" className="agentsam-plugin-notice">Loading your plugins and tools…</p>}
            {skillsError&&<p role="status" className="agentsam-plugin-notice">{skillsError} <button type="button" onClick={()=>setRevision(n=>n+1)}>Retry</button></p>}
            {!shown.length&&!loading&&<p className="agentsam-plugin-notice">No matching capabilities.</p>}
            {shownGroups.map(group=><section className="agentsam-plugin-group" key={group.kind}>
              <div className="agentsam-plugin-group-label">{group.label}</div>
              {group.entries.map(entry=>{
                const index=shownIndexes.get(entry.id)??0;
                return <button type="button" key={entry.id} role="option" aria-selected={index===active} className="agentsam-plugin-row agentsam-plugin-row--compact" data-active={index===active} onPointerMove={()=>setActive(index)} onClick={()=>choose(entry)}>
                  {rowIcon(entry)}<span className="agentsam-plugin-row-copy"><strong>{entry.label}</strong><small>{entry.description||entry.status}</small></span>
                  <small className="agentsam-plugin-row-meta">{entry.id.startsWith('action:')?'':!entry.ready?(entry.status==='enable'?'Enable':entry.status==='reconnect'?'Reconnect':'Connect'):entry.status==='unknown'?'Connected · check pending':entry.status==='connected'?'Connected':({action:'Action',plugin:'Plugin',connection:'Connection',mcp:'MCP',widget:'App',skill:'Skill',agent:'Agent',command:'Command'} as const)[entry.kind]}</small>
                </button>;
              })}
            </section>)}
          </div>
        </>}
      </>}
    </div>}
    <AddKeyModal open={addProviderSecretOpen} onOpenChange={setAddProviderSecretOpen}
      onSaved={announceModelInventoryChanged} />

  </div>;
}
