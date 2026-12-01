import { useEffect, useRef, useState, type CSSProperties } from 'react';
import { isStudioAdminPath, resolveLegacyContentMediaPath, canonicalStudioPath } from "../../shared/studio-admin-routes.mjs";
import { isLocalStudioEcommerceDocumentPath } from "../../shared/ecommerce-admin-routes.mjs";
import { desktopEcommerceHostDestination } from '@/lib/apps/ecommerce-routing';
import { Outlet, useNavigate, useRouterState } from '@tanstack/react-router';
import { Nav, NavShareIcon, type NavMode, type NavTheme, type NavValue, type NavDestination, type NavTokens, type NavStateStore } from '@inneranimalmedia/agentsam-nav';
import { openAppsInstaller, setAppsInstallerAdapter } from '@inneranimalmedia/agentsam-nav/browser';
import { loadAccountApps, installAccountApp, removeAccountApp, setAccountAppEnabled, openAccountApp, useAccountApps, invalidateAccountApps, reloadAccountApps, isSafeAppHref } from '@/lib/apps-account';
import { dedupeAppNavigation } from '../../shared/dedupe-app-navigation.mjs';
import {
  projectStudioShellAppearance,
  applyStudioShellAppearance,
  bootstrapStudioAppearanceFromCache,
  writeStudioAppearanceCache,
  clearStudioAppearanceCache,
} from '../../shared/shell-appearance.mjs';
import { MessageSquare as MessageSquareIcon, BookOpen, Film, Database, Folder, Globe, Home, Layers3, Settings, Files, Copy, PanelRight, LogIn, LogOut, PawPrint, Box, ShoppingBag, Package, Store, Tag, Ticket, TrendingUp, BarChart3, Users, Mail, CircleHelp, Plus, Check, Code2, ChevronDown } from "lucide-react";
import { Toaster, toast } from 'sonner';
import { TooltipProvider } from '@/components/ui/tooltip';
import { CommandPalette } from '@/components/workbench/command-palette';
import { SideStage, MobileStageActions } from '@/components/workbench/side-stage';
import { CodeWorkspace } from '@/components/workbench/code-workspace';
import { SplitHandle } from '@/components/shell/split-handle';
import { CliDrawer } from '@/components/shell/cli-drawer';
import { OfflineBanner } from '@/components/shell/offline-banner';
import { useWorkStore } from '@/lib/work/store';
// Legacy browser conversations are intentionally read-only until the
// canonical platform session migration is verified end to end.
import { listAccountChats, patchAccountChat, trashAccountChat, type AccountChat } from '@/lib/work/account-chats';
import { useCurrentUser } from '@/lib/auth/use-current-user';
import { studioAccountHost } from '@/lib/account/account-host';
import type { SettingsAccountProfile } from '@inneranimalmedia/agentsam-settings/contracts';
import { registerOfflineShell } from '@/lib/offline/register-sw';
import { brand } from './brand';
import { Dialog, DialogContent, DialogTitle, DialogDescription } from '@/components/ui/dialog';
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuLabel, DropdownMenuTrigger } from '@/components/ui/dropdown-menu';
import './shell.css';
import './platform-console.css';
import { AnnotationHelper } from './AnnotationHelper';
import { DesktopIdentityPortal } from '@/components/desktop/DesktopIdentityPortal';
import { DesktopStartupOverlay } from '@/components/desktop/DesktopStartupOverlay';
import { ToolPermissionProvider } from '@/components/workbench/ToolPermissionProvider';
import { isPackagedDesktop, listenDeepLinks, emitTauriEvent, listenTauriEvent, toggleAgentSamPet } from "@/lib/desktop/tauri";
import { formatChromeTabShare, parseChromeTabShare, type ChromeTabShare } from '@/lib/desktop/chrome-share';
import { AgentSamStatusBuddy } from './AgentSamStatusBuddy';
import { AgentSamDuoHandoff } from './AgentSamDuoHandoff';
import { emitCompanionStatus } from './companion-events';
import { AgentSamLaunchDock } from './AgentSamLaunchDock';
import { CompanionProvider } from './CompanionContext';
import { NotificationsMenu } from './NotificationsMenu';
import { ChatShareDialog } from './ChatShareDialog';
import { shareAttachmentMetadata } from '@/lib/content/share-attachment-metadata';
import { signOut } from '@/lib/auth/client';
import { hasGateSessionMarker } from '@/lib/auth/gate-session-marker';
import { applyActiveStudioTheme } from '@/lib/themes/inventory';
import { THEME_PROJECTS_CHANGED } from '@/lib/themes/projects';
import { forgetHostedAccountId, knownHostedAccountId, resolveHostedAccountId } from '@/lib/themes/hosted-account';

type AvatarMode = 'auto' | 'photo' | 'companion' | 'initials';
type AvatarPreference = { avatar_url: string | null; mode: AvatarMode; companion_url: string | null };
function resolveAccountAvatar(pref: AvatarPreference | null, authImage?: string | null) {
  if (pref?.mode === 'initials') return undefined;
  if (pref?.mode === 'companion') return pref.companion_url || undefined;
  return pref?.avatar_url || authImage || (pref?.mode !== 'photo' ? pref?.companion_url : null) || undefined;
}
async function accountAvatarRequest(options: RequestInit = {}) {
  return fetch('/api/settings/account-avatar', { credentials: 'same-origin', ...options });
}

type MerchantStore = { id: string; name?: string; slug?: string; page_count?: number };
type StudioNavigationNode = {id:string;label:string;href?:string;icon?:string;hidden?:boolean;host_core?:boolean;app_id?:string;screen_id?:string;source?:string;pluginKey?:string;children?:StudioNavigationNode[]};
type StudioNavigationProjection = {primary?:StudioNavigationNode[];work?:StudioNavigationNode[];channels?:StudioNavigationNode[];apps?:StudioNavigationNode[];utilities?:StudioNavigationNode[]};
const primeTechPath = '/admin/canvas?workspace=creative';
function isPrimeTechDestination(node: StudioNavigationNode) {
  const path = node.href?.split(/[?#]/, 1)[0].replace(/\/$/, '');
  return ['primetech', 'design-canvas'].includes(node.id) || ['/admin/canvas', '/admin/design-canvas', '/design-canvas', '/primetech'].includes(path || '');
}
const navigationIcons = {home:Home,products:Package,orders:ShoppingBag,discounts:Tag,content:Files,analytics:BarChart3,projects:Folder,library:BookOpen,tickets:Ticket,store:Store,'online-store':Store,customers:Users,audience:Users,help:CircleHelp,settings:Settings,messageSquare:MessageSquareIcon,box:Box,cad:Box,film:Film,moviemode:Film,globe:Globe,growth:TrendingUp,apps:Layers3,layers:Layers3,samsketch:Layers3,forms:Files,goalguru:Ticket,canvas:Layers3,cms:Store,mail:Mail,database:Database,'folder-kanban':Folder,'chart-no-axes-combined':BarChart3,'file-text':Files,network:Layers3,'file-input':Files,'message-square':MessageSquareIcon,ticket:Ticket};

type AgentSamProduct = 'agentsam' | 'code';

function AgentSamProductMark({ product }: { product: AgentSamProduct }) {
  if (product === 'code') {
    return <img className="as-nav-product-mark as-nav-product-mark--code" src="/brand/agentsam-code.svg" alt="" />;
  }
  return <>
    <img className="as-nav-logo-dark as-nav-product-mark" src={brand.logo!} alt="" />
    <img className="as-nav-logo-light as-nav-product-mark" src={brand.lightLogo ?? brand.logo!} alt="" />
  </>;
}

function AgentSamProductSwitcher({ active, onSelect }: {
  active: AgentSamProduct;
  onSelect: (product: AgentSamProduct) => void;
}) {
  const activeLabel = active === 'code' ? 'Code' : 'AgentSam';
  return <div className="as-nav-product-switcher">
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <button type="button" className="as-nav-product-switcher__trigger" aria-label={'Switch app. Current app: ' + activeLabel}>
          <span className="as-nav-product-switcher__label">{activeLabel}</span>
          <ChevronDown className="as-nav-product-switcher__chevron" aria-hidden="true" />
        </button>
      </DropdownMenuTrigger>
      <DropdownMenuContent side="bottom" align="start" className="min-w-[248px] p-1.5">
        <DropdownMenuLabel className="px-2.5 py-1.5 text-[11px] font-medium text-muted-foreground">Switch app</DropdownMenuLabel>
        <DropdownMenuItem className="min-h-[54px] gap-3 rounded-lg px-2.5 py-2" onSelect={() => onSelect('agentsam')}>
          <span className="as-nav-product-switcher__option-mark"><AgentSamProductMark product="agentsam" /></span>
          <span className="as-nav-product-switcher__option-copy">
            <strong>AgentSam</strong>
            <small>Chat, plan, and work</small>
          </span>
          {active === 'agentsam' ? <Check className="ml-auto size-4 shrink-0" aria-label="Selected" /> : null}
        </DropdownMenuItem>
        <DropdownMenuItem className="min-h-[54px] gap-3 rounded-lg px-2.5 py-2" onSelect={() => onSelect('code')}>
          <span className="as-nav-product-switcher__option-mark"><AgentSamProductMark product="code" /></span>
          <span className="as-nav-product-switcher__option-copy">
            <strong>Code</strong>
            <small>Build, debug, and ship</small>
          </span>
          {active === 'code' ? <Check className="ml-auto size-4 shrink-0" aria-label="Selected" /> : null}
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  </div>;
}
function destination(item:StudioNavigationNode):NavDestination {
  const Icon = navigationIcons[item.icon as keyof typeof navigationIcons];
  return {...item,icon:Icon ? <Icon /> : undefined,children:item.children?.map(destination)};
}

const accents = ['#8B5CF6', '#2563EB', '#0D9488', '#BE185D'];

let bootstrappedAppearance: ReturnType<typeof bootstrapStudioAppearanceFromCache> | undefined;
function initialCachedAppearance() {
  if (typeof window === 'undefined') return null;
  if (bootstrappedAppearance === undefined) {
    bootstrappedAppearance = bootstrapStudioAppearanceFromCache(undefined, document.documentElement);
  }
  return bootstrappedAppearance;
}

/** App adapter: routing, persistence and business state stay out of agentsam-nav. */
export function AgentSamShell({ embedded = false }: { embedded?: boolean } = {}) {
  useEffect(() => {
    setAppsInstallerAdapter({
      loadApps: loadAccountApps, installApp: installAccountApp, removeApp: removeAccountApp,
      updateApp: setAccountAppEnabled, onOpenApp: openAccountApp,
    });
    return () => setAppsInstallerAdapter(null);
  }, []);
  const navigate = useNavigate();
  const pathname = useRouterState({ select: (state) => state.location.pathname });
  const searchStr = useRouterState({ select: (state) => state.location.searchStr });
  const state = useWorkStore();
  const user = useCurrentUser();
  const accountApps = useAccountApps();
  const [hostedAccountId, setHostedAccountId] = useState<string | null>(() => knownHostedAccountId());
  const [hostedAccountProfile, setHostedAccountProfile] = useState<SettingsAccountProfile | null>(null);
  useEffect(() => {
    if (isPackagedDesktop()) {
      setHostedAccountId(user && !user.isDevFallback ? user.id : null);
      return;
    }
    let active = true;
    void resolveHostedAccountId(true).then(id => { if (active) setHostedAccountId(id); });
    return () => { active = false; };
  }, [user?.id, user?.isDevFallback]);
  useEffect(() => {
    invalidateAccountApps();
    if (hostedAccountId) void reloadAccountApps();
  }, [hostedAccountId]);
  useEffect(() => {
    const shell = window as Window & {__agentsamSignOut?:() => Promise<void>};
    const action = async () => {
      try {
        clearStudioAppearanceCache(hostedAccountId);
        clearStudioAppearanceCache(user && !user.isDevFallback ? user.id : null);
        forgetHostedAccountId();
        setHostedAccountId(null);
        await signOut();
      } catch { toast.error('Sign out could not be completed. Please try again.'); }
    };
    shell.__agentsamSignOut=action;
    return () => {if(shell.__agentsamSignOut===action) delete shell.__agentsamSignOut;};
  }, [user?.id, hostedAccountId]);
  const [mode, setMode] = useState<NavMode>('work');
  useEffect(() => {
    const onModeRequest = (event: Event) => {
      const requested = (event as CustomEvent<NavMode>).detail;
      if (requested === "work" || requested === "chat") setMode(requested);
    };
    window.addEventListener("agentsam:set-mode", onModeRequest);
    return () => window.removeEventListener("agentsam:set-mode", onModeRequest);
  }, []);
  const [theme, setTheme] = useState<NavTheme>(() => initialCachedAppearance()?.theme || 'dark');
  const [accent, setAccent] = useState(() => initialCachedAppearance()?.accentColor || accents[0]);
  const [navTokens, setNavTokens] = useState<NavTokens>(() => initialCachedAppearance()?.tokens || {});
  const embeddedHomeFrame = useRef<HTMLIFrameElement>(null);
  // The packaged commerce Home runs in its own same-origin document. Project
  // the live account appearance into that document without copying its UI.
  useEffect(() => {
    const frame = embeddedHomeFrame.current;
    if (!frame) return;
    const sync = () => {
      let doc: Document | null = null;
      try { doc = frame.contentDocument; } catch { return; }
      if (!doc?.documentElement) return;
      doc.documentElement.dataset.theme = theme;
      const host = frame.closest('.agentsam-shell') ?? document.documentElement;
      const computed = getComputedStyle(host);
      const roles = {
        bg: 'canvas', surface: 'surface', 'surface-2': 'hover',
        ink: 'text', 'ink-2': 'muted', muted: 'muted',
        line: 'border', hover: 'hover', focus: 'accent',
        accent: 'accent',
      } as const;
      for (const [role, token] of Object.entries(roles)) {
        const color = computed.getPropertyValue('--nav-' + token).trim();
        if (color) doc.documentElement.style.setProperty('--c-' + role, color);
      }
      const foreground = computed.getPropertyValue('--nav-text').trim();
      if (foreground) doc.documentElement.style.setProperty('--c-accent-ink',
        computed.getPropertyValue('--nav-canvas').trim() || (theme === 'dark' ? '#101719' : '#ffffff'));
    };
    frame.addEventListener('load', sync);
    sync();
    return () => frame.removeEventListener('load', sync);
  }, [pathname, theme, accent, navTokens]);

  const [navigationStore, setNavigationStore] = useState<NavStateStore | undefined>(() =>
    typeof window === 'undefined' ? undefined : (window as Window & { __agentsamNavigationStore?: NavStateStore }).__agentsamNavigationStore);
  useEffect(() => {
    const connect = () => setNavigationStore((window as Window & { __agentsamNavigationStore?: NavStateStore }).__agentsamNavigationStore);
    connect();
    window.addEventListener('agentsam:navigation-ready', connect);
    return () => window.removeEventListener('agentsam:navigation-ready', connect);
  }, []);
  const [sharing, setSharing] = useState(false);
  const [identityOpen, setIdentityOpen] = useState(false);
  const [avatarPreference, setAvatarPreference] = useState<AvatarPreference | null>(null);
  const accountAvatarUrl = avatarPreference?.avatar_url;
  const [avatarMode, setAvatarMode] = useState<AvatarMode>('auto');
  const [avatarDialogOpen, setAvatarDialogOpen] = useState(false);
  const [avatarDraft, setAvatarDraft] = useState('');
  const [avatarSaving, setAvatarSaving] = useState(false);
  const [merchantStores, setMerchantStores] = useState<MerchantStore[]>([]);
  const [selectedMerchantStoreId, setSelectedMerchantStoreId] = useState<string | null>(null);
  useEffect(() => {
    const controller = new AbortController();
    void fetch('/api/cms/sites', { credentials: 'same-origin', signal: controller.signal })
      .then(async response => {
        if (!response.ok) throw new Error('Store inventory unavailable');
        return response.json() as Promise<{sites?:MerchantStore[];default_site_id?:string}>;
      }).then(data => {
        if (controller.signal.aborted) return;
        const stores = Array.isArray(data.sites) ? data.sites : [];
        setMerchantStores(stores);
        let cached: string | null = null;
        try { cached = sessionStorage.getItem('agentsam.cms.selected-site.v1'); } catch {}
        const requested = new URLSearchParams(window.location.search).get('site_id');
        const eligible = (id: string | null) => !!id && stores.some(store => store.id === id);
        setSelectedMerchantStoreId([requested, cached, data.default_site_id ?? null, stores[0]?.id ?? null]
          .find(id => eligible(id ?? null)) ?? null);
      }).catch(() => { if (!controller.signal.aborted) setMerchantStores([]); });
    return () => controller.abort();
  }, [user?.id]);
  const selectMerchantStore = (id: string) => {
    if (!merchantStores.some(store => store.id === id)) return;
    try { sessionStorage.setItem('agentsam.cms.selected-site.v1', id); } catch {}
    try { localStorage.setItem('agentsam.cms.selected-site.v1', id); } catch {}
    setSelectedMerchantStoreId(id);
    window.dispatchEvent(new CustomEvent('agentsam:cms-site-changed', { detail: { site_id: id } }));
    go('/admin/store?site_id=' + encodeURIComponent(id));
  };
  const [globalAssistantWidth, setGlobalAssistantWidth] = useState(() => {
    if (typeof window === 'undefined') return 390;
    try { const stored = Number(localStorage.getItem('agentsam.studio.agentPanelWidth')); return Number.isFinite(stored) && stored >= 260 && stored <= 5120 ? stored : 390; } catch { return 390; }
  });
  const [compactViewport, setCompactViewport] = useState(false);
  useEffect(() => {
    const query = window.matchMedia?.('(max-width: 767px)');
    if (!query) return;
    const sync = () => setCompactViewport(query.matches);
    sync();
    query.addEventListener('change', sync);
    return () => query.removeEventListener('change', sync);
  }, []);
  const previousCompactViewport = useRef(false);
  useEffect(() => {
    if (compactViewport && !previousCompactViewport.current && state.sideOpen) state.setSideOpen(false);
    previousCompactViewport.current = compactViewport;
  }, [compactViewport, state.sideOpen]);
  useEffect(() => {
    if (!compactViewport) return;
    if (state.workSurface !== 'chat') state.setWorkSurface('chat');
  }, [compactViewport, state.workSurface]);
  useEffect(() => { try { localStorage.setItem('agentsam.studio.agentPanelWidth', String(globalAssistantWidth)); } catch {} }, [globalAssistantWidth]);
  const globalAssistantFocused = state.sideFocused;
  const stageRef = useRef<HTMLDivElement>(null);
  const requestedStageWidth = useRef<number | undefined>(undefined);
  const splitMax = () => Math.max(260, (stageRef.current?.clientWidth ?? 900) - 344);
  const resizeSideStage = (delta: number) => {
    const max = splitMax();
    if (useWorkStore.getState().sideFocused) {
      if (delta >= 0) return;
      useWorkStore.getState().setSideFocused(false);
      requestedStageWidth.current = max;
    }
    const requested = Math.max(260, (requestedStageWidth.current ?? Math.min(globalAssistantWidth, max)) + delta);
    requestedStageWidth.current = requested;
    setGlobalAssistantWidth(Math.min(max, requested));
  };
  const finishSideStageResize = () => {
    const requested = requestedStageWidth.current;
    requestedStageWidth.current = undefined;
    if (requested !== undefined && requested > splitMax() + 36) state.setSideFocused(true);
  };
  const toggleSideStageFocus = () => {
    requestedStageWidth.current = undefined;
    if (globalAssistantFocused) setGlobalAssistantWidth(width => Math.min(width, splitMax()));
    state.setSideFocused(!globalAssistantFocused);
  };
  const stageSeparator = (dock: 'left' | 'right') => <SplitHandle
    label={globalAssistantFocused ? 'Restore layout' : 'Resize Side Stage'}
    value={globalAssistantFocused ? undefined : globalAssistantWidth} min={260} max={splitMax()}
    onDrag={delta => resizeSideStage(dock === 'left' ? delta : -delta)}
    onDragEnd={finishSideStageResize} onDoubleClick={toggleSideStageFocus} />;
  const hydratedRef = useRef(state.hydrated);
  const pendingChromeShares = useRef<ChromeTabShare[]>([]);
  hydratedRef.current = state.hydrated;
  useEffect(() => {
    setHostedAccountProfile(null);
    setAvatarPreference(null);
    if (!hostedAccountId || isPackagedDesktop()) return;
    let active = true;
    let controller: AbortController | undefined;
    const refresh = () => {
      controller?.abort();
      const request = controller = new AbortController();
      void Promise.all([
        studioAccountHost.readAccount().catch(() => null),
        accountAvatarRequest({ signal: request.signal })
          .then(async res => res.ok ? res.json() as Promise<AvatarPreference> : null)
          .catch(() => null),
      ]).then(([overview, preference]) => {
        if (!active || request.signal.aborted) return;
        if (overview?.profile?.id === hostedAccountId) setHostedAccountProfile(overview.profile);
        if (preference) setAvatarPreference(preference);
      });
    };
    refresh();
    window.addEventListener('agentsam:companions-changed', refresh);
    window.addEventListener('agentsam:account-avatar-changed', refresh);
    window.addEventListener('agentsam:account-profile-changed', refresh);
    return () => {
      active = false;
      controller?.abort();
      window.removeEventListener('agentsam:companions-changed', refresh);
      window.removeEventListener('agentsam:account-avatar-changed', refresh);
      window.removeEventListener('agentsam:account-profile-changed', refresh);
    };
  }, [hostedAccountId]);
  const chat = state.chats.find((item) => item.id === state.activeChatId);
  // The store can hold a placeholder New chat before the user sends a message.
  const hasStartedConversation = Boolean(chat?.messages.some(message => message.role === 'user'));
  const conversationOutputFiles = chat
    ? [...(chat.files ?? []), ...((state.projects.find(item => item.id === state.activeProjectId)?.files ?? [])
        .filter(file => file.chatId === chat.id))]
        .filter((file, index, rows) => rows.findIndex(other => other.path === file.path) === index)
    : [];
  const shareableChat = Boolean(chat?.messages.some(message => message.role !== 'system' &&
    message.id !== 'welcome-msg' && (message.content.trim() ||
      (Array.isArray(message.metadata?.attachments) && message.metadata.attachments.length > 0)))
    || conversationOutputFiles.length);
  const [workProjects,setWorkProjects] = useState<import('@inneranimalmedia/agentsam-work/contracts').WorkProject[]>([]);
  const [pinnedResources,setPinnedResources] = useState<Array<{id:string;title:string;kind:string;open?:string|null}>>([]);
  const [historyStatus,setHistoryStatus] = useState<'loading'|'error'|'ready'>('loading');
  const [historyRevision,setHistoryRevision] = useState(0);
  const [accountChats, setAccountChats] = useState<AccountChat[]>([]);
  const [chatRevision, setChatRevision] = useState(0);
  useEffect(() => {
    if (!hostedAccountId || isPackagedDesktop()) return;
    const controller = new AbortController();
    void listAccountChats({limit:100},controller.signal)
      .then(result => {if (!controller.signal.aborted) setAccountChats(result.chats);})
      .catch(() => { /* Local unsynced messages remain accessible. */ });
    const refresh = () => setChatRevision(revision => revision + 1);
    window.addEventListener('agentsam:chats-changed',refresh);
    return () => {controller.abort();window.removeEventListener('agentsam:chats-changed',refresh);};
  }, [hostedAccountId,chatRevision]);
  const project = workProjects.find(item => item.id === chat?.workProjectId);
  useEffect(() => {
    let cancelled=false;
    setHistoryStatus('loading');
    import('@/components/work/LocalStudioWorkPage').then(({sharedLiveWorkHost}) => sharedLiveWorkHost().snapshot({surface:'projects'})).then(snapshot => {
      if (!cancelled) {
        setWorkProjects(snapshot.projects);
        setPinnedResources(snapshot.artifacts.filter(item=>item.starred && !item.deleted).map(item=>({
          id:item.id,title:item.name,kind:item.kind,open:item.open||item.preview,
        })).slice(0,30));
        setHistoryStatus('ready');
      }
    }).catch(() => {if(!cancelled)setHistoryStatus('error');});
    const refresh=()=>setHistoryRevision(value=>value+1);
    window.addEventListener('agentsam:projects-changed',refresh);
    return () => {cancelled=true;window.removeEventListener('agentsam:projects-changed',refresh);};
  },[historyRevision,user?.id]);
  useEffect(() => {
    if (!state.hydrated || pathname !== '/admin/agentsam' || !['localhost','127.0.0.1','::1'].includes(location.hostname)) return;
    const url = new URL(location.href);
    const nonce = url.searchParams.get('workflowChat');
    if (!nonce || !/^[a-f0-9-]{36}$/.test(nonce)) return;
    url.searchParams.delete('workflowChat');
    history.replaceState(history.state, '', url);
    const key = 'agentsam:workflow-chat:' + nonce;
    try {
      const raw = sessionStorage.getItem(key);
      sessionStorage.removeItem(key);
      if (!raw) return;
      const { title, comment } = JSON.parse(raw);
      if (typeof title !== 'string') return;
      const work = useWorkStore.getState();
      work.setActiveApplication('agentsam');
      work.setWorkSurface('chat');
      setMode('work');
      const id = work.startChat();
      const previousDraft = useWorkStore.getState().drafts[id];
      work.renameChat(id, title.slice(0, 160) || 'Workflow discussion');
      work.setDraft(id, [previousDraft, 'Workflow: ' + title.slice(0, 160), typeof comment === 'string' ? comment.slice(0, 6000) : ''].filter(Boolean).join('\n\n'));
    } catch {
      toast.error('Could not open the workflow chat draft.');
    }
  }, [pathname, state.hydrated]);
  const isCodeApplication = pathname === '/admin/agentsam' && state.activeApplication === 'code';
  const isAgentSamHome = pathname === '/admin/agentsam' && state.activeApplication === 'agentsam';
  const [codeVisited, setCodeVisited] = useState(isCodeApplication);
  useEffect(() => { if (isCodeApplication) setCodeVisited(true); }, [isCodeApplication]);
  const isConversation = isAgentSamHome || pathname.startsWith('/admin/chats');
  const resolvedSideDock = state.sideDock === 'auto' ? 'right' : state.sideDock;
  useEffect(() => { if (pathname.startsWith('/admin/chats') && state.activeApplication !== 'agentsam') state.setActiveApplication('agentsam'); }, [pathname, state.activeApplication, state.setActiveApplication]);
  const isMerchantRoute = /^\/admin\/(?:home|products|collections|inventory|orders|discounts|store|themes|pages|preferences|sites|analytics|subscribers|growth)(?:\/|$)/.test(pathname);
  const isCadRoute = pathname === '/admin/cad' || pathname.startsWith('/admin/cad/');
  const isSamSketchRoute = pathname === '/admin/samsketch' || pathname.startsWith('/admin/samsketch/');
  const isSamSculptRoute = pathname === '/samsculpt' || pathname.startsWith('/samsculpt/');
  const isSettings = pathname === '/admin/settings' || pathname.startsWith('/admin/settings/');
  const isCanvasRoute = pathname === '/admin/canvas' || pathname.startsWith('/admin/canvas/');
  const [navigation, setNavigation] = useState<StudioNavigationProjection>({});
  const [navigationLoaded, setNavigationLoaded] = useState(false);
  const [navigationError, setNavigationError] = useState(false);
  useEffect(() => {
    const controller = new AbortController();
    const loadNavigation = async () => {
      try {
        const response = await fetch('/api/studio/navigation', { credentials: 'same-origin', signal: controller.signal });
        if (!response.ok) throw new Error('Application navigation unavailable');
        const projection = await response.json();
        if (projection.schema !== 'agentsam.host-navigation.v1' || !Array.isArray(projection.apps)) {
          throw new Error('Application navigation invalid');
        }
        if (!controller.signal.aborted) {
          setNavigation({ ...projection, apps: dedupeAppNavigation(projection.apps) });
          setNavigationError(false);
          setNavigationLoaded(true);
        }
      } catch {
        if (!controller.signal.aborted) {
          setNavigationError(true);
          setNavigationLoaded(true);
        }
      }
    };
    void loadNavigation();
    window.addEventListener('agentsam:navigation-changed', loadNavigation);
    window.addEventListener('agentsam:plugins-changed', loadNavigation);
    window.addEventListener('agentsam:apps-changed', loadNavigation);
    return () => { controller.abort(); window.removeEventListener('agentsam:navigation-changed', loadNavigation); window.removeEventListener('agentsam:plugins-changed', loadNavigation); window.removeEventListener('agentsam:apps-changed', loadNavigation); };
  }, []);
  // The authenticated navigation projection is the single source for Apps,
  // including installed plugins and per-account visibility/order overrides.
  const installedAppNodes: StudioNavigationNode[] = (navigation.apps || [])
    // host_core controls installation requirements, not whether a destination
    // is visible. The host's own AgentSam screen belongs in the Apps group too.
    .filter(app => !isPrimeTechDestination(app) && app.hidden !== true && typeof app.href === 'string' && isSafeAppHref(app.href))
    .map(app => ({ id: app.id, label: app.label, href: app.href, icon: app.icon || 'apps', source: app.source, pluginKey: app.pluginKey }));
  const installedAppChildren: StudioNavigationNode[] = navigationLoaded && !navigationError
    ? installedAppNodes
    : [{ id: 'apps-verification', label: navigationError ? 'Apps unavailable — retry' : 'Verifying installed Apps…', icon: 'apps' }];

  const isMovieModeRoute = pathname === '/admin/moviemode' || pathname.startsWith('/admin/moviemode/');
  // When a SideStage preview becomes the dedicated editor, close only its
  // duplicate pane. Keep tabs and terminal/browser sessions for later reopening.
  useEffect(() => {
    if (!isCadRoute && !isMovieModeRoute && !isSamSketchRoute && !isSamSculptRoute) return;
    const workspace = useWorkStore.getState();
    const active = workspace.sideTabs.find(tab => tab.id === workspace.activeSideTabId);
    if (
      ((isCadRoute || isSamSketchRoute || isSamSculptRoute) && active?.kind === 'app')
      || (isMovieModeRoute && active?.kind === 'media')
    ) {
      workspace.setSideOpen(false);
    }
  }, [pathname, isCadRoute, isMovieModeRoute, isSamSketchRoute, isSamSculptRoute]);
  // Local Studio owns canonical /admin paths. Packaged Ecommerce documents
  // are top-level documents, not a nested ?page= app route or an extra iframe.
  const go = (to: string) => {
    const [pathOnly, query = ''] = to.split('?');
    // Normalize server-owned legacy paths before both TanStack navigation and
    // Tauri hash routing. Existing D1 installs may still use an old launch URL.
    const canonical = canonicalStudioPath(pathOnly);
    if (canonical && canonical !== pathOnly) {
      go(canonical + (query ? '?' + query : ''));
      return;
    }
    const legacyMedia = resolveLegacyContentMediaPath(pathOnly, new URLSearchParams(query));
    if (legacyMedia) {
      go(legacyMedia);
      return;
    }
    if (pathOnly === '/docs' || pathOnly.startsWith('/docs/') || pathOnly === '/admin/docs' || pathOnly.startsWith('/admin/docs/')) {
      go('/admin/settings/docs');
      return;
    }
    if (pathOnly === '/admin/products/help/artwork' || pathOnly.startsWith('/admin/products/help/artwork')) {
      go('/admin/settings/docs?topic=artwork');
      return;
    }
    if (isLocalStudioEcommerceDocumentPath(pathOnly)) {
      if (isPackagedDesktop()) {
        const hostDestination = desktopEcommerceHostDestination(to);
        if (hostDestination) window.location.hash = '#' + hostDestination;
      } else {
        window.location.assign(to);
      }
      return;
    }
    if (pathOnly.startsWith('/admin/') && !isStudioAdminPath(pathOnly)) {
      if (isPackagedDesktop()) {
        window.location.hash = '#/admin/apps/ecommerce-cms-agentsam?page=' + encodeURIComponent(to);
        return;
      }
      // Keep the real registered SPA route in the address bar. Replacing it
      // with an unregistered /admin/* URL makes TanStack render Not Found on
      // subsequent navigation despite a valid packaged server-side document.
      void navigate({ to: '/admin/apps/ecommerce-cms-agentsam', search: { page: to } } as never);
      return;
    }
    if (isPackagedDesktop()) {
      const normalized = to.startsWith('/') ? to : '/' + to;
      const nextHash = '#' + normalized;
      if (window.location.hash !== nextHash) window.location.hash = nextHash;
      return;
    }
    // Store management is a native route; search state must survive the
    // menu/Manage all themes transition rather than become part of pathname.
    if(pathOnly==='/admin/store'){
      const search=Object.fromEntries(new URLSearchParams(query));
      void navigate({to:'/admin/store',search} as never);
      return;
    }
    const search = Object.fromEntries(new URLSearchParams(query));
    void navigate({ to: pathOnly, ...(query ? { search } : {}) } as never);
  };
  const flushChromeShares = () => {
    if (!hydratedRef.current) return;
    const store = useWorkStore.getState();
    const shares = pendingChromeShares.current.splice(0);
    if (!shares.length) return;
    const chatId = store.activeChatId || store.startChat();
    const context = shares.map(formatChromeTabShare).join('\n\n');
    store.setDraft(chatId, [store.drafts[chatId]?.trimEnd(), context].filter(Boolean).join('\n\n'));
    // User-approved Chrome handoffs also become restorable browser sessions.
    // Keep the current chat and draft; do not pretend to mirror native Chrome tabs.
    for (const share of shares) {
      if (useWorkStore.getState().sideTabs.some(tab => tab.kind === 'browser' && tab.url === share.url)) continue;
      const browserTabId = store.openSideTab('browser', { ephemeral: false });
      store.setTabUrl(browserTabId, share.url);
    }
    store.setSideOpen(false);
    window.location.hash = '#/admin/agentsam';
    const first = shares[0];
    toast(`Added ${shares.length > 1 ? `${shares.length} pages` : `“${first.title || new URL(first.url).hostname}”`} to the draft`);
  };

  useEffect(() => {
    void useWorkStore.persist.rehydrate();
    registerOfflineShell();
    const stop = useWorkStore.persist.onFinishHydration(() => useWorkStore.getState().setHydrated(true));
    if (useWorkStore.persist.hasHydrated()) useWorkStore.getState().setHydrated(true);
    return stop;
  }, []);

  useEffect(() => {
    if (!isPackagedDesktop()) return;
    let active = true;
    let dispose: (() => void) | undefined;
    void listenDeepLinks((raw) => {
      if (!active) return;
      const share = parseChromeTabShare(raw);
      if (!share) return;
      pendingChromeShares.current.push(share);
      flushChromeShares();
    }).then((unlisten) => {
      if (active) dispose = unlisten;
      else unlisten();
    }).catch(() => {
      // Hosted/browser surfaces have no native deep-link transport.
    });
    return () => { active = false; dispose?.(); };
  }, []);

  // Shared assistant entrypoint: the native PET, shell icon, and contextual tools
  // activate the existing composer without navigating away from the active work.
  useEffect(() => {
    const activate = () => {
      if (pathname === '/admin/agentsam' || pathname.startsWith('/admin/chats')) {
        window.requestAnimationFrame(() =>
          document.querySelector<HTMLTextAreaElement>('.agentsam-conversation-dock textarea')?.focus());
        return;
      }
      const work = useWorkStore.getState();
      work.openSideTab('chat');
      work.setSideOpen(true);
    };
    window.addEventListener('agentsam:assistant:activate', activate);
    let active = true;
    let dispose: (() => void) | undefined;
    if (isPackagedDesktop()) {
      void listenTauriEvent("agentsam:pet:activate", () => {
        if (active) activate();
      }).then((unlisten) => {
        if (active) dispose = unlisten || undefined;
        else unlisten?.();
      }).catch(() => {});
    }
    return () => {
      active = false;
      dispose?.();
      window.removeEventListener('agentsam:assistant:activate', activate);
    };
  }, [pathname]);

  const petState = state.activeChatId && state.streamingIds.includes(state.activeChatId) ? "working" : "idle";
  useEffect(() => {
    emitCompanionStatus({ type: petState === 'working' ? 'work-started' : 'runtime-idle' });
    if (!isPackagedDesktop()) return;
    void emitTauriEvent("agentsam:pet:state", { state: petState }).catch(() => {});
  }, [petState]);

  useEffect(() => {
    flushChromeShares();
  }, [state.hydrated]);

  useEffect(() => {
    let themeSyncRevision = 0;
    // Registered AgentSam shell theme is the sole appearance authority.
    // Cache paints first; registry reconciles and updates the account-scoped cache.
    // The hosted Worker already authenticated this document; useCurrentUser() is the
    // sandbox dev fallback in the shipped bundle, so the account is resolved from IAM.
    const sessionAccountId = hostedAccountId;
    const paint = (appearance: ReturnType<typeof projectStudioShellAppearance>, accountId: string | null) => {
      applyStudioShellAppearance(appearance, document.documentElement);
      setNavTokens(appearance.tokens);
      setAccent(appearance.accentColor);
      setTheme(appearance.theme);
      if (accountId) writeStudioAppearanceCache(accountId, appearance);
      window.dispatchEvent(new CustomEvent('agentsam:theme-applied', { detail: appearance }));
    };
    const syncRegistryTheme = async () => {
      const revision = ++themeSyncRevision;
      // Cache paints first (account key when known, otherwise the last-account pointer
      // that the head bootstrap already used).
      const cached = bootstrapStudioAppearanceFromCache(sessionAccountId || knownHostedAccountId() || undefined, document.documentElement);
      if (cached && revision === themeSyncRevision) {
        setNavTokens(cached.tokens);
        setAccent(cached.accentColor);
        setTheme(cached.theme);
      }
      const fallbackAccent = cached?.accentColor || accents[0];
      const systemTheme = cached?.theme || (typeof window.matchMedia === 'function'
        && window.matchMedia('(prefers-color-scheme: light)').matches ? 'light' : 'dark');
      try {
        const accountId = sessionAccountId || await resolveHostedAccountId();
        if (revision !== themeSyncRevision) return;
        const activeTheme = accountId ? await applyActiveStudioTheme() : null;
        if (revision !== themeSyncRevision) return;
        paint(projectStudioShellAppearance(activeTheme, {
          theme: systemTheme,
          accentColor: fallbackAccent,
        }), accountId);
      } catch (error) {
        if (revision !== themeSyncRevision) return;
        // Keep last-known-good cache on registry failure — do not flash unrelated defaults.
        if (cached) {
          paint(cached, null);
          console.warn('[agentsam/theme-registry]', error);
          return;
        }
        paint(projectStudioShellAppearance(null, { theme: systemTheme, accentColor: fallbackAccent }), null);
        console.warn('[agentsam/theme-registry]', error);
      }
    };

    void syncRegistryTheme();
    const onRegistryThemeChanged = () => { void syncRegistryTheme(); };
    window.addEventListener(THEME_PROJECTS_CHANGED, onRegistryThemeChanged);
    window.addEventListener('agentsam:theme-registry-changed', onRegistryThemeChanged);
    return () => {
      themeSyncRevision += 1;
      window.removeEventListener(THEME_PROJECTS_CHANGED, onRegistryThemeChanged);
      window.removeEventListener('agentsam:theme-registry-changed', onRegistryThemeChanged);
    };
  }, [hostedAccountId, user?.id, user?.isDevFallback]);
  useEffect(() => {
    const onNavigate = (event: Event) => {
      const detail = (event as CustomEvent<{ to?: string; params?: Record<string, string> }>).detail;
      if (!detail?.to) return;
      if (!detail.params) { go(detail.to); return; }
      void navigate({ to: detail.to, params: detail.params } as never);
    };
    const onIdentityOpen = () => setIdentityOpen(true);
    const onKey = (event: KeyboardEvent) => {
      if (!(event.metaKey || event.ctrlKey)) return;
      if (event.key === '`') { event.preventDefault(); useWorkStore.getState().toggleTerminal(); }
      // New Chat (mod+n) is the shared `chat.new` command: see NativeCommandBridge.
    };
    const online = () => { void useWorkStore.getState().flushOfflineQueue(); };
    window.addEventListener('agentsam:navigate', onNavigate);
    window.addEventListener('agentsam:identity-open', onIdentityOpen);
    window.addEventListener('keydown', onKey);
    window.addEventListener('online', online);
    if (navigator.onLine) online();
    return () => {
      window.removeEventListener('agentsam:navigate', onNavigate);
      window.removeEventListener('agentsam:identity-open', onIdentityOpen);
      window.removeEventListener('keydown', onKey);
      window.removeEventListener('online', online);
    };
  }, [navigate]);
  // Legacy settingsOpen callers → real Settings product routes (no jank dialog).
  useEffect(() => {
    if (!state.settingsOpen) return;
    state.setSettingsOpen(false);
    void navigate({ to: '/admin/settings/general' as never });
  }, [state.settingsOpen, state, navigate]);

  const navPathname = pathname === '/admin/apps/ecommerce-cms-agentsam'
    ? new URLSearchParams(searchStr).get('page') || pathname
    : pathname + searchStr;
  const selectProduct = (product: AgentSamProduct) => {
    state.setActiveApplication(product);
    go('/admin/agentsam');
  };
  const withProductDestination = (item: NavDestination): NavDestination => {
    const children = item.children?.map(withProductDestination);
    if (item.id !== 'agentsam') return { ...item, children };
    return {
      ...item,
      icon: <AgentSamProductMark product="agentsam" />,
      active: !isCodeApplication && isConversation,
      onSelect: () => { state.setActiveApplication('agentsam'); go('/admin/agentsam'); },
      children,
    };
  };
  const value: NavValue = {
    brand: isCanvasRoute ? { ...brand, name: 'PrimeTech', icon: <span className="as-primetech-mark" aria-hidden="true"/> } : isCodeApplication ? { ...brand, name: 'Code', icon: <AgentSamProductMark product="code" /> } : (() => {
      const active = installedAppNodes.find(app => app.href &&
        (app.href.includes('?')
          ? navPathname === app.href
          : navPathname.split('?')[0] === app.href || navPathname.startsWith(app.href + '/')));
      const Icon = navigationIcons[active?.icon as keyof typeof navigationIcons];
      if (active?.id === 'agentsam') return { ...brand, name: 'AgentSam' };
      return active ? { ...brand, name: active.label, icon: Icon ? <Icon /> : undefined } : brand;
    })(),
    sidebarBrandSlot: <AgentSamProductSwitcher active={isCodeApplication ? 'code' : 'agentsam'} onSelect={selectProduct} />,
    mode, onModeChange: setMode, pathname: navPathname,
    project: project ? { id: project.id, name: project.name } : undefined,
    conversation: hasStartedConversation && chat ? { id: chat.id, title: chat.title, pinned: chat.pinned, projectId: chat.workProjectId } : undefined,
    pinnedResources,
    onOpenResource: item => {
      if(item.open && (item.open.startsWith('/') && !item.open.startsWith('//') || item.open.startsWith('https://'))) {
        window.open(item.open,'_blank','noopener,noreferrer');
      } else go('/admin/artifacts?view=starred');
    },
    projects: isCodeApplication ? state.projects.map(item => ({id:item.id,name:item.name,pinned:item.pinned,updatedAt:item.updatedAt})) : workProjects.map(item => ({id:item.id,name:item.name,pinned:item.starred,updatedAt:item.updatedAt ? Date.parse(item.updatedAt) : undefined})),
    historyStatus,onRetryHistory:()=>setHistoryRevision(value=>value+1),
    conversations: isCodeApplication ? state.chats.filter(item => state.codeSessionIds.includes(item.id)).map(item => ({id:item.id,title:item.title,projectId:item.projectId || undefined,pinned:item.pinned,updatedAt:item.updatedAt})) : [
      ...accountChats.filter(chat => !state.codeSessionIds.includes(chat.id)).map(chat => ({id:chat.id,title:chat.title,projectId:chat.projectId || undefined,pinned:chat.pinned,updatedAt:chat.updatedAt * 1000})),
      ...state.chats.filter(item => item.id !== 'chat-studio' && !state.codeSessionIds.includes(item.id) && item.messages.some(message => message.role === 'user')
        && !accountChats.some(chat => chat.id === item.id))
        .map(item => ({id:item.id,title:item.title,projectId:item.workProjectId,pinned:item.pinned,updatedAt:item.updatedAt})),
    ],
    account: hostedAccountId ? { id: hostedAccountId, name: hostedAccountProfile?.displayName?.trim() || hostedAccountProfile?.email?.split('@')[0] || (user && !user.isDevFallback ? user.displayName ?? 'Account' : 'AgentSam'), avatar: resolveAccountAvatar(avatarPreference, hostedAccountProfile?.avatarUrl ?? user?.profileImageUrl) } : user && !user.isDevFallback ? { id: user.id, name: user.displayName ?? 'Account', avatar: resolveAccountAvatar(avatarPreference, user.profileImageUrl) } : undefined,
    showSidebarHeader: true,
    // New conversation is the first entry; product destinations follow below.
    showHistory: true,
    mobileNavigationPresentation: 'drawer',
    destinations: [
      {id:'code',label:'Code',icon:'code'},
      {id:'primetech',label:'PrimeTech',icon:'canvas',href:primeTechPath},
      // Render the platform-owned business destinations first. These are the
      // canonical primary entries from the same host projection as installed apps.
      ...(navigation.primary || []).filter(item => !isPrimeTechDestination(item)),
      ...(navigation.work?.length ? [{id:'work',label:'Work',icon:'folder-kanban',children:navigation.work.filter(item => !isPrimeTechDestination(item))}] : []),
      ...(navigation.channels?.length ? [{id:'sales-channels',label:'Sales channels',icon:'store',children:navigation.channels}] : []),
      {id:'installed-apps',label:'Apps',icon:'apps',children:installedAppChildren},
      ...(navigation.utilities || []),
    ].map(destination).map(withProductDestination).map(item => item.id === 'code' ? {
      ...item, active: isCodeApplication, icon: <img src="/brand/agentsam-code.svg" alt="" className="size-5" />, onSelect: () => { state.setActiveApplication('code'); go('/admin/agentsam'); },
    } : item.id === 'primetech' ? {
      ...item, icon: <span className="as-primetech-mark" aria-hidden="true"/>, onSelect: () => { state.setSideOpen(false); go(primeTechPath); },
    } : item.id === 'installed-apps' ? {
      ...item,
      action: { label: 'Install apps', onSelect: openAppsInstaller },
      onSelect: openAppsInstaller,
    } : item),
    onNavigate: go,
    onSearch: () => window.dispatchEvent(new Event('agentsam:open-command-palette')),
    onCreateConversation: () => { if (isCodeApplication) { state.createCodeSession(); return; } state.setActiveApplication('agentsam'); state.setWorkSurface('chat'); setMode('chat'); state.startChat(); go('/admin/agentsam'); },
    onSelectConversation: (id) => {
      if (isCodeApplication && state.codeSessionIds.includes(id)) { state.setActiveCodeSession(id); return; }
      state.setActiveApplication('agentsam');
      if (state.chats.some(item => item.id === id)) state.setActiveChat(id);
      go('/admin/chats/' + encodeURIComponent(id));
    },
    onSelectProject: (id) => { if (isCodeApplication) state.setActiveCodeProject(id); else go('/admin/projects/'+encodeURIComponent(id)); },
    onPinProject: (id) => {
      if (isCodeApplication) { state.pinProject(id); return; }
      const selected=workProjects.find(item=>item.id===id);
      if (!selected) return;
      void import('@/components/work/LocalStudioWorkPage').then(async ({sharedLiveWorkHost}) => {
        const host=sharedLiveWorkHost();if(!host.updateProject) throw new Error('Project pinning unavailable');
        const updated=await host.updateProject(id,{starred:!selected.starred});
        setWorkProjects(items=>items.map(item=>item.id===id?updated:item));
      }).catch(()=>toast.error('Project pin could not be saved.'));
    },
    onRenameProject: (id, name) => {
      if (isCodeApplication) { state.renameProject(id, name); return; }
      const normalized = name.trim();
      if (!normalized) return;
      void import('@/components/work/LocalStudioWorkPage').then(async ({sharedLiveWorkHost}) => {
        const host=sharedLiveWorkHost();if(!host.updateProject) throw new Error('Project rename unavailable');
        const updated=await host.updateProject(id,{name:normalized});
        setWorkProjects(items=>items.map(item=>item.id===id?updated:item));
      }).catch(()=>toast.error('Project name could not be saved.'));
    },
    onPinConversation: (id) => {
      const chat = accountChats.find(item => item.id === id);
      if (chat) {
        void patchAccountChat(id,{pinned:!chat.pinned})
          .then(() => {if(state.chats.some(item=>item.id===id))state.pinChat(id);setChatRevision(value=>value+1);})
          .catch(()=>toast.error('Could not update conversation.'));
      } else state.pinChat(id);
    },
    onRenameConversation: (id,title) => {
      const chat = accountChats.find(item=>item.id===id);
      if(chat) {
        void patchAccountChat(id,{title}).then(()=>{
          if(state.chats.some(item=>item.id===id))state.renameChat(id,title);
          setChatRevision(value=>value+1);
        }).catch(()=>toast.error('Could not rename conversation.'));
      } else state.renameChat(id,title);
    },
    onArchiveConversation: accountChats.some(item => item.id === chat?.id) ? (id) => {
      void patchAccountChat(id, { state: 'archived' })
        .then(() => {
          if (state.chats.some(item => item.id === id)) state.deleteChat(id);
          setChatRevision(value => value + 1);
          toast.success('Conversation archived');
          go('/admin/chats');
        })
        .catch(() => toast.error('Could not archive conversation.'));
    } : undefined,
    onDeleteConversation: (id) => {
      const chat=accountChats.find(item=>item.id===id);
      if(chat) {
        void trashAccountChat(id).then(()=>{
          if(state.chats.some(item=>item.id===id))state.deleteChat(id);
          setChatRevision(value=>value+1);
        }).catch(()=>toast.error('Could not delete conversation.'));
      } else state.deleteChat(id);
    },
    onAssignConversationToProject: (id, projectId) => {
      const accountChat = accountChats.find(item => item.id === id);
      if (accountChat) {
        void patchAccountChat(id, { projectId }).then(() => {
          if (state.chats.some(item => item.id === id)) state.assignChatToWorkProject(id, projectId);
          setChatRevision(value => value + 1);
        }).catch(() => toast.error('Could not move conversation to project.'));
      } else {
        void import('@/components/work/LocalStudioWorkPage')
          .then(({ sharedLiveWorkHost }) => {
            const host = sharedLiveWorkHost();
            if (!host.assignProjectChat) throw new Error('Project linking unavailable');
            return host.assignProjectChat(id, projectId);
          })
          .then(() => window.dispatchEvent(new Event('agentsam:projects-changed')))
          .catch(() => toast.error('Could not move conversation to project.'));
      }
    },
    onShare: shareableChat ? () => setSharing(true) : undefined,
    accountActions: [
      {id:'stores',label:'Stores',icon:<Store />,children:[
        ...merchantStores.map(store => ({ id:'store-' + store.id,
          label:(store.name || store.slug || 'Store') + (store.id === selectedMerchantStoreId ? ' · Current' : ''),
          icon:store.id === selectedMerchantStoreId ? <Check /> : <Store />,
          onSelect:() => selectMerchantStore(store.id),
        })),
        {id:'store-create',label:'Create store',icon:<Plus />,separatorBefore:merchantStores.length > 0,
          onSelect:() => window.location.assign('/start')},
      ]},
      {id:'profile-image',label:'Profile appearance',icon:<PawPrint />,onSelect:() => { setAvatarDraft(accountAvatarUrl || ''); setAvatarMode(avatarPreference?.mode || 'auto'); setAvatarDialogOpen(true); }},
      {id:'settings',label:'Settings',icon:<Settings />,onSelect:() => go('/admin/settings/general')},
      ...(isPackagedDesktop() ? [{id:'desktop-pet',label:'Desktop pet',icon:<PawPrint />,onSelect:() => { void toggleAgentSamPet().then((visible) => toast.success(visible ? 'AgentSam pet is on your desktop' : 'AgentSam pet hidden')).catch(() => toast.error('Desktop pet could not be opened')); }}] : []),
      ...(!hostedAccountId ? [{id:'sign-in',label:'Sign in',icon:<LogIn />,onSelect:() => isPackagedDesktop() ? setIdentityOpen(true) : go('/auth/login')}] : hasGateSessionMarker() ? [] : [{id:'sign-out',label:'Sign out',icon:<LogOut />,onSelect:() => { const shell = window as Window & {__agentsamSignOut?:() => Promise<void>}; void (shell.__agentsamSignOut?.() ?? signOut()).catch(() => toast.error('Sign out could not be completed. Please try again.')); }}]),
    ],
    projectActions: [
      { id: 'home', label: 'Project home', icon: <Folder />, onSelect: () => go('/admin/projects') },
      { id: 'files', label: 'Project files', icon: <Files />, onSelect: () => { state.setActiveApplication('code'); go('/admin/agentsam'); } },
    ],
    // Conversation actions are about the conversation, not a second app or panel launcher.
    // Installed apps and native Side Stage surfaces live in the Side Stage + menu.
    conversationActions: hasStartedConversation && chat ? [
      { id: 'copy', label: 'Copy conversation', icon: <Copy />, onSelect: () => { void navigator.clipboard.writeText(chat.messages.map(item => item.role + '\n' + item.content).join('\n\n')).then(() => toast('Conversation copied'), () => toast('Could not copy conversation')); } },
    ] : [],
    pinnedSummary: hasStartedConversation && chat ? {
      subagents: state.sideTabs.filter(tab => tab.kind === 'chat' && tab.parentChatId === chat.id).map(tab => ({
        id: tab.id, label: tab.title || 'Co-worker',
        status: state.streamingIds.includes(tab.id) ? 'Working' : 'Idle',
        onSelect: () => { state.setActiveSideTab(tab.id); state.setSideOpen(true); },
      })),
      outputs: conversationOutputFiles.map(file => ({
        id: file.id, label: file.title || file.path, kind: file.kind || 'File',
        onSelect: () => { state.openSideTab('artifacts', { fileId: file.id, ephemeral: false }); state.setSideOpen(true); },
      })),
      sources: chat.messages.flatMap(message => shareAttachmentMetadata(message).map((file, index) => ({
        id: message.id + ':' + index, label: file.name, kind: 'Attachment',
        onSelect: () => {
          const source = document.querySelector<HTMLElement>('[data-chat-message-id="' + CSS.escape(message.id) + '"]');
          if (!source) { toast.error('The source message is not visible in this conversation.'); return; }
          source.scrollIntoView({ behavior: 'smooth', block: 'center' });
          source.focus({ preventScroll: true });
        },
      }))),
      outputActions: [
        { id: 'open-artifacts', label: 'Open artifacts', icon: <BookOpen />, onSelect: () => { state.openSideTab('artifacts', { ephemeral: false }); state.setSideOpen(true); } },
        { id: 'edit-site', label: 'Create or edit a site', icon: <Globe />, onSelect: () => go('/admin/sites') },
      ],
      sourceActions: [
        { id: 'browse-files', label: 'Browse files', icon: <Files />, onSelect: () => { state.setActiveApplication('code'); go('/admin/agentsam'); } },
        { id: 'open-files-library', label: 'Open file library', icon: <Folder />, onSelect: () => { state.setActiveApplication('code'); go('/admin/agentsam'); } },
      ],
    } : undefined,
    resourceActions: [
      { id: 'outputs', label: 'Outputs', icon: <BookOpen />, onSelect: () => state.openSideTab('artifacts') },
      { id: 'files', label: 'Files & sources', icon: <Files />, onSelect: () => { state.setActiveApplication('code'); go('/admin/agentsam'); } },
      { id: 'site', label: 'Create or edit a site', icon: <Globe />, onSelect: () => go('/admin/cms') },
    ],
  };
  useEffect(() => {
    const projection = {codeDestination:value.destinations?.find(item=>item.id==='code'),onCreateConversation:value.onCreateConversation,projects:value.projects,conversations:value.conversations,project:value.project,conversation:value.conversation,historyStatus:value.historyStatus,onRetryHistory:value.onRetryHistory,onSelectConversation:value.onSelectConversation,onSelectProject:value.onSelectProject,onPinConversation:value.onPinConversation,onAssignConversationToProject:value.onAssignConversationToProject,onDeleteConversation:value.onDeleteConversation,onShare:value.onShare,conversationActions:value.conversationActions,onPinProject:value.onPinProject,onRenameConversation:value.onRenameConversation,onRenameProject:value.onRenameProject};
    const host=window as Window & {__agentsamWorkspaceNavigation?:typeof projection};
    host.__agentsamWorkspaceNavigation=projection;
    window.dispatchEvent(new Event('agentsam:workspace-navigation'));
    return () => {if(host.__agentsamWorkspaceNavigation===projection)delete host.__agentsamWorkspaceNavigation;};
  },[state.chats,state.activeChatId,workProjects,historyStatus]);
  return <CompanionProvider accountKey={hostedAccountId || user?.id || "anonymous"}><ToolPermissionProvider><TooltipProvider><Nav.Provider value={value} theme={theme} accentColor={accent} tokens={navTokens} defaultOpen={false} mobileBreakpoint={901} resizable stateStore={navigationStore} storageKey={navigationStore ? undefined : "agentsam-nav:" + (hostedAccountId || (user && !user.isDevFallback ? user.id : "local"))}>
    <Nav.Scope className="agentsam-shell platform-console" data-agentsam-app-shell="local-studio" data-side-stage={state.sideOpen && !isCanvasRoute && !compactViewport ? "open" : "closed"} data-side-dock={resolvedSideDock} style={{ "--platform-assistant-width": globalAssistantWidth + "px" } as CSSProperties} data-platform-console="true" data-conversation={isConversation ? "true" : "false"} data-application-context={isCanvasRoute ? 'primetech' : isCodeApplication ? 'code' : isConversation ? 'agentsam' : 'apps'} data-embedded={embedded ? "true" : undefined}>
      <Nav.Sidenav />
      <div className="agentsam-main">
        {isConversation ? (
          <Nav.Topbar className="platform-console-topbar" data-global-header="true">
            <div className="as-nav-topbar-leading">
              <div className="agentsam-mobile-brand-controls agentsam-nav-compact-only">
                <Nav.TopbarLogo toggle />
                <AgentSamProductSwitcher active="agentsam" onSelect={selectProduct} />
              </div>
              <div id="agentsam-chat-header-context-slot" />
            </div>
            <div id="agentsam-chat-header-mode-slot" className="agentsam-global-mode-slot" />
            <Nav.TopbarSpacer />
            <div className="as-nav-topbar-actions">
              <div id="agentsam-chat-header-actions-slot" />
            </div>
          </Nav.Topbar>
        ) : isCodeApplication || (isCanvasRoute && !compactViewport) ? null : (
          <Nav.Topbar className="platform-console-topbar agentsam-nav-compact-only" data-global-header="true">
            <div className="as-nav-topbar-leading agentsam-mobile-brand-controls">
              <Nav.TopbarLogo toggle />
              <AgentSamProductSwitcher active={isCodeApplication ? 'code' : 'agentsam'} onSelect={selectProduct} />
            </div>
            <Nav.TopbarSpacer />
          </Nav.Topbar>
        )}
        <OfflineBanner />
        <div ref={stageRef} className="platform-console-stage" style={{ "--platform-assistant-width": globalAssistantWidth + "px" } as CSSProperties} data-code-context={isCodeApplication ? "true" : "false"} data-side-dock={resolvedSideDock} data-side-open={state.sideOpen ? "true" : "false"} data-assistant-focused={globalAssistantFocused && state.sideOpen ? "true" : "false"}>
          {isCodeApplication ? <div className="platform-console-code-controls">
            <div className="platform-console-code-mobile-menu agentsam-mobile-brand-controls">
              <Nav.TopbarLogo toggle />
              <AgentSamProductSwitcher active="code" onSelect={selectProduct} />
            </div>
            <SidePanelToggle />
          </div> : null}
          <Dialog open={compactViewport && state.sideOpen && !isCanvasRoute} onOpenChange={open => state.setSideOpen(open)}>
            <DialogContent className="agentsam-mobile-tool-sheet">
              <DialogTitle className="sr-only">Workspace tools</DialogTitle>
              <div className="agentsam-mobile-tool-sheet__stage">
                <aside id="agentsam-side-stage" className="platform-console-assistant" aria-label="Workspace tools">
                  <SideStage workFocused={state.sideFocused} onFocusToggle={() => state.setSideFocused(!state.sideFocused)} sideDock="right" onDockChange={state.setSideDock} />
                </aside>
              </div>
            </DialogContent>
          </Dialog>
          {state.sideOpen && !isCanvasRoute && !compactViewport && resolvedSideDock === 'left' ? <>
            <aside id="agentsam-side-stage" className="platform-console-assistant" aria-label="Shared Side Stage" style={{ "--platform-assistant-width": globalAssistantWidth + "px" } as CSSProperties}>
              <SideStage workFocused={globalAssistantFocused} onFocusToggle={toggleSideStageFocus} sideDock="left" onDockChange={state.setSideDock} />
            </aside>
            {stageSeparator('left')}
          </> : null}
          <main className="agentsam-route" hidden={isCodeApplication}>{pathname === '/admin/home'
            ? <iframe ref={embeddedHomeFrame} title="AgentSam admin home" src="/ecommerce-cms-agentsam/admin/home.html?__agentsamEmbedded=1"
                className="agentsam-embedded-home-frame h-full min-h-0 w-full flex-1 border-0" />
            : <Outlet />}</main>
          {codeVisited ? <div className="agentsam-code-route" hidden={!isCodeApplication}><CodeWorkspace active={isCodeApplication} /></div> : null}
          {state.sideOpen && !isCanvasRoute && !compactViewport && resolvedSideDock === 'right' ? <>
            {stageSeparator('right')}
            <aside id="agentsam-side-stage" className="platform-console-assistant" aria-label="Shared Side Stage" style={{ "--platform-assistant-width": globalAssistantWidth + "px" } as CSSProperties}>
              <SideStage workFocused={globalAssistantFocused} onFocusToggle={toggleSideStageFocus} sideDock="right" onDockChange={state.setSideDock} />
            </aside>
          </> : null}
        </div>
        {!(compactViewport && isConversation) && !isCodeApplication ? <AgentSamLaunchDock /> : null}
      </div><CliDrawer /><CommandPalette />
      <ChatShareDialog open={sharing} onOpenChange={setSharing} chat={chat ?? null} />
      <Dialog open={avatarDialogOpen} onOpenChange={setAvatarDialogOpen}><DialogContent>
        <DialogTitle>Profile appearance</DialogTitle>
        <DialogDescription>Choose how your account appears. Your selected companion continues to animate in the header independently.</DialogDescription>
        <label className="flex flex-col gap-1 text-sm">Avatar source
          <select value={avatarMode} onChange={event => setAvatarMode(event.target.value as AvatarMode)} className="rounded border border-border bg-background px-3 py-2">
            <option value="auto">Profile image or active companion</option>
            <option value="photo">My profile image</option>
            <option value="companion">Active companion</option>
            <option value="initials">My initials</option>
          </select>
        </label>
        {(avatarMode === 'auto' || avatarMode === 'photo') && <label className="flex flex-col gap-1 text-sm">Image URL
          <input type="text" value={avatarDraft} onChange={event => setAvatarDraft(event.target.value)}
            className="rounded border border-border bg-background px-3 py-2" placeholder="/brand/... or https://..." />
        </label>}
        <button type="button" className="as-nav-button" disabled={avatarSaving} onClick={() => {
          setAvatarSaving(true);
          void accountAvatarRequest({
            method: 'PUT', credentials: 'same-origin',
            headers: { 'content-type': 'application/json' }, body: JSON.stringify({ avatar_url: avatarDraft.trim() || null, mode: avatarMode }),
          }).then(async response => {
            if (!response.ok) throw Error('Could not save profile image');
            const data = await response.json() as AvatarPreference;
            setAvatarPreference(data);
            window.dispatchEvent(new Event('agentsam:account-avatar-changed'));
            setAvatarDialogOpen(false);
            toast.success('Profile appearance saved');
          }).catch(() => toast.error('Profile image could not be saved')).finally(() => setAvatarSaving(false));
        }}>{avatarSaving ? 'Saving…' : 'Save profile appearance'}</button>
      </DialogContent></Dialog>
      <DesktopIdentityPortal open={identityOpen} onOpenChange={setIdentityOpen} />
      <DesktopStartupOverlay />
      {isAgentSamHome ? <AgentSamStatusBuddy /> : null}
      {isAgentSamHome ? <AgentSamDuoHandoff /> : null}
      <AnnotationHelper key={JSON.stringify([pathname, state.activeChatId, state.activeCodeSessionId, state.activeApplication, state.activeSideTabId, state.sideOpen, state.sideFocused, state.workSurface])} />
      <Toaster theme={theme === 'light' ? 'light' : 'dark'} position="bottom-center" />
    </Nav.Scope>
  </Nav.Provider></TooltipProvider></ToolPermissionProvider></CompanionProvider>;
}

export function SidePanelToggle() {
  const open = useWorkStore((state) => state.sideOpen);
  const toggle = () => {
    const state = useWorkStore.getState();
    if (window.matchMedia('(max-width: 767px)').matches) return;
    if (state.sideOpen) state.setSideOpen(false);
    else if (state.activeApplication === "code" && !state.sideTabs.some(tab => tab.kind !== "files")) state.openSideTab('newtab', { title: 'New tab', ephemeral: false });
    else if (state.sideTabs.length) state.setSideOpen(true);
    else state.openSideTab('browser');
  };
  return <button type="button" className="as-nav-button" aria-label={open ? "Close Side Stage" : "Open Side Stage"} aria-pressed={open} title={open ? "Close Side Stage" : "Open Side Stage"} onClick={toggle}><PanelRight size={18} /></button>;
}
