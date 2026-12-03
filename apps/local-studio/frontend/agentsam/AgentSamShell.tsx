import { useCallback, useEffect, useRef, useState, type CSSProperties } from 'react';
import { isStudioAdminPath, resolveLegacyContentMediaPath, canonicalStudioPath } from "../../shared/studio-admin-routes.mjs";
import { isLocalStudioEcommerceDocumentPath } from "../../shared/ecommerce-admin-routes.mjs";
import { desktopEcommerceHostDestination } from '@/lib/apps/ecommerce-routing';
import { Outlet, useNavigate, useRouterState } from '@tanstack/react-router';
import { Nav, NavShareIcon, useCompactNavigation, type NavMode, type NavValue, type NavDestination, type NavStateStore } from '@inneranimalmedia/agentsam-nav';
import { openAppsInstaller, setAppsInstallerAdapter } from '@inneranimalmedia/agentsam-nav/browser';
import { loadAccountApps, installAccountApp, removeAccountApp, setAccountAppEnabled, openAccountApp } from '@/lib/apps-account';

import { BookOpen, Folder, Globe, Settings, Files, Copy, PanelRight, LogIn, LogOut, PawPrint, Store, Plus, Check } from "lucide-react";
import { Toaster, toast } from 'sonner';
import { TooltipProvider } from '@/components/ui/tooltip';
import { CommandPalette } from '@/components/workbench/command-palette';
import { SideStage, MobileStageActions } from '@/components/workbench/side-stage';
import { CanvasConversation } from '@/components/workbench/canvas-conversation';
import { CodeWorkspace } from '@/components/workbench/code-workspace';

import { CliDrawer } from '@/components/shell/cli-drawer';
import { OfflineBanner } from '@/components/shell/offline-banner';
import { useWorkStore } from '@/lib/work/store';
// Legacy browser conversations are intentionally read-only until the
// canonical platform session migration is verified end to end.
import { listAccountChats, patchAccountChat, trashAccountChat, type AccountChat } from '@/lib/work/account-chats';
import { useCurrentUser } from '@/lib/auth/use-current-user';
import { registerOfflineShell } from '@/lib/offline/register-sw';
import { brand } from './brand';
import { Dialog, DialogContent, DialogTitle, DialogDescription } from '@/components/ui/dialog';
import './shell.css';
import './platform-console.css';
import { AnnotationHelper } from './AnnotationHelper';
import { DesktopIdentityPortal } from '@/components/desktop/DesktopIdentityPortal';
import { DesktopStartupOverlay } from '@/components/desktop/DesktopStartupOverlay';
import { ToolPermissionProvider } from '@/components/workbench/ToolPermissionProvider';
import { DesktopWindowChrome } from "@/components/desktop/DesktopWindowChrome";
import { usesIntegratedDesktopChrome, isPackagedDesktop, listenDeepLinks, emitTauriEvent, listenTauriEvent, toggleAgentSamPet } from "@/lib/desktop/tauri";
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
import { useShellAccount, accountAvatarRequest, resolveAccountAvatar, type AvatarMode, type AvatarPreference } from './use-shell-account';
import { PRIME_TECH_PATH, getStudioNavigationIcon, isPrimeTechDestination, toNavDestination, useStudioNavigation } from './use-studio-navigation';
import { useEmbeddedHomeAppearance, useShellAppearance } from './use-shell-appearance';
import { useShellSideStageLayout } from './use-shell-side-stage-layout';
import { useShellNavigationEvents, useWorkspaceNavigationBridge } from './use-shell-runtime-bridges';


type MerchantStore = { id: string; name?: string; slug?: string; page_count?: number };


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
  const { hostedAccountId, hostedAccountProfile, avatarPreference, setAvatarPreference } = useShellAccount(user);
  const [mode, setMode] = useState<NavMode>('work');
  useEffect(() => {
    const onModeRequest = (event: Event) => {
      const requested = (event as CustomEvent<NavMode>).detail;
      if (requested === "work" || requested === "chat") setMode(requested);
    };
    window.addEventListener("agentsam:set-mode", onModeRequest);
    return () => window.removeEventListener("agentsam:set-mode", onModeRequest);
  }, []);
  const { theme, accent, navTokens } = useShellAppearance(
    hostedAccountId,
    String(user?.id || '') + ':' + String(Boolean(user?.isDevFallback)),
  );
  const embeddedHomeFrame = useRef<HTMLIFrameElement>(null);
  useEmbeddedHomeAppearance(embeddedHomeFrame, pathname, theme, accent, navTokens);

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
  const compactViewport = useCompactNavigation(901);
  const { stageRef, sideStageWidth, globalAssistantFocused, stageSeparator, toggleSideStageFocus } =
    useShellSideStageLayout(compactViewport);
  const hydratedRef = useRef(state.hydrated);
  const pendingChromeShares = useRef<ChromeTabShare[]>([]);
  hydratedRef.current = state.hydrated;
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
      .then(result => {if (!controller.signal.aborted) setAccountChats(Array.isArray(result.chats) ? result.chats : []);})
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
  useEffect(() => {
    if (pathname !== '/admin/agentsam' || !state.hydrated) return;
    const application = new URLSearchParams(searchStr).get('application');
    if (application === 'agentsam' || application === 'code') state.setActiveApplication(application);
  }, [pathname, searchStr, state.hydrated, state.setActiveApplication]);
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
  const { navigation, navigationError, retryNavigation, installedAppNodes, installedAppChildren } = useStudioNavigation();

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
  const go = useCallback(function go(to: string): void {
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
  }, [navigate]);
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


  const openIdentity = useCallback(() => setIdentityOpen(true), []);
  useShellNavigationEvents({ navigate, go, onIdentityOpen: openIdentity });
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
      const Icon = getStudioNavigationIcon(active?.icon);
      if (active?.id === 'agentsam') return { ...brand, name: 'AgentSam' };
      return active ? { ...brand, name: active.label, icon: Icon ? <Icon /> : undefined } : brand;
    })(),
    productSwitcher: {
      active: isCodeApplication ? 'code' : 'agentsam',
      options: [
        { id: 'agentsam', label: 'AgentSam', description: 'Chat, plan, and work', logo: brand.logo, lightLogo: brand.lightLogo },
        { id: 'code', label: 'Code', description: 'Build, debug, and ship', logo: '/brand/agentsam-code.svg' },
      ],
      onSelect: id => { if (id === 'agentsam' || id === 'code') selectProduct(id); },
    },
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
      {id:'primetech',label:'PrimeTech',icon:'canvas',href:PRIME_TECH_PATH},
      ...(navigationError ? [{ id:'navigation-retry', label:'Navigation unavailable — retry', icon:'refresh-cw', onSelect:retryNavigation }] : []),
      // Render the platform-owned business destinations first. These are the
      // canonical primary entries from the same host projection as installed apps.
      ...(navigation.primary || []).filter(item => !isPrimeTechDestination(item)),
      ...(navigation.work?.length ? [{id:'work',label:'Work',icon:'folder-kanban',children:navigation.work.filter(item => !isPrimeTechDestination(item))}] : []),
      ...(navigation.channels?.length ? [{id:'sales-channels',label:'Sales channels',icon:'store',children:navigation.channels}] : []),
      {id:'installed-apps',label:'Apps',icon:'apps',children:installedAppChildren},
      ...(navigation.utilities || []),
    ].map(toNavDestination).map(withProductDestination).map(item => item.id === 'code' ? {
      ...item, active: isCodeApplication, icon: <img src="/brand/agentsam-code.svg" alt="" className="size-5" />, onSelect: () => { state.setActiveApplication('code'); go('/admin/agentsam'); },
    } : item.id === 'primetech' ? {
      ...item, icon: <span className="as-primetech-mark" aria-hidden="true"/>, onSelect: () => { state.setSideOpen(false); go(PRIME_TECH_PATH); },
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
  useWorkspaceNavigationBridge(value, {
    pathname,
    activeApplication: state.activeApplication,
    activeChatId: state.activeChatId,
    activeProjectId: state.activeProjectId,
    chats: state.chats,
    workProjects,
    historyStatus,
  });
  // The React shell is the desktop host. Release the startup overlay only after
  // the actual shell has committed and had an opportunity to paint.
  useEffect(() => {
    if (embedded || !isPackagedDesktop()) return;
    let signaled = false;
    let secondFrame = 0;
    const ready = () => {
      if (signaled || !document.querySelector('[data-agentsam-app-shell="local-studio"]')) return;
      signaled = true;
      window.dispatchEvent(new Event('agentsam:desktop-shell-ready'));
    };
    const firstFrame = requestAnimationFrame(() => {
      secondFrame = requestAnimationFrame(ready);
    });
    // Background or occluded native windows may throttle animation frames.
    // The effect is already post-commit; retain a bounded task fallback.
    const fallback = window.setTimeout(ready, 250);
    return () => {
      window.clearTimeout(fallback);
      cancelAnimationFrame(firstFrame);
      if (secondFrame) cancelAnimationFrame(secondFrame);
    };
  }, [embedded]);
  const desktopChrome = !embedded && usesIntegratedDesktopChrome();
  return <CompanionProvider accountKey={hostedAccountId || user?.id || "anonymous"}><ToolPermissionProvider><TooltipProvider><Nav.Provider value={value} theme={theme} accentColor={accent} tokens={navTokens} defaultOpen={false} mobileBreakpoint={901} resizable stateStore={navigationStore} storageKey={navigationStore ? undefined : "agentsam-nav:" + (hostedAccountId || (user && !user.isDevFallback ? user.id : "local"))}>
    <Nav.Scope className="agentsam-shell platform-console" data-agentsam-app-shell="local-studio" data-side-stage={state.sideOpen && !compactViewport ? "open" : "closed"} data-side-dock={resolvedSideDock} style={{ "--platform-assistant-width": sideStageWidth + "px" } as CSSProperties} data-platform-console="true" data-desktop-chrome={desktopChrome || undefined} data-conversation={isConversation ? "true" : "false"} data-application-context={isCanvasRoute ? 'primetech' : isCodeApplication ? 'code' : isConversation ? 'agentsam' : 'apps'} data-embedded={embedded ? "true" : undefined}>
      {!embedded && isPackagedDesktop() && <DesktopWindowChrome visible={desktopChrome} sideOpen={state.sideOpen} onSideToggle={toggleSharedSideStage} showAgentSamControls={isConversation} />}
      <Nav.Sidenav />
      <div className="agentsam-main">
        {isConversation && !desktopChrome ? (
          <Nav.Topbar className="platform-console-topbar" data-global-header="true">
            <div className="as-nav-topbar-leading">
              <div className="agentsam-mobile-brand-controls agentsam-nav-compact-only">
                <Nav.TopbarLogo toggle />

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
            </div>
            <Nav.TopbarSpacer />
          </Nav.Topbar>
        )}
        <OfflineBanner />
        <div ref={stageRef} className="platform-console-stage" style={{ "--platform-assistant-width": sideStageWidth + "px" } as CSSProperties} data-code-context={isCodeApplication ? "true" : "false"} data-side-dock={resolvedSideDock} data-side-open={state.sideOpen ? "true" : "false"} data-assistant-focused={globalAssistantFocused && state.sideOpen ? "true" : "false"}>
          {isCodeApplication ? <div className="platform-console-code-controls">
            <div className="platform-console-code-mobile-menu agentsam-mobile-brand-controls">
              <Nav.TopbarLogo toggle />

            </div>
            {!compactViewport && !desktopChrome && <SidePanelToggle />}
          </div> : null}
          {state.sideOpen && !compactViewport && resolvedSideDock === 'left' ? <>
            <aside id="agentsam-side-stage" className="platform-console-assistant" aria-label="Shared Side Stage" style={{ "--platform-assistant-width": sideStageWidth + "px" } as CSSProperties}>
              <SideStage workFocused={globalAssistantFocused} onFocusToggle={toggleSideStageFocus} sideDock="left" onDockChange={state.setSideDock}
                primaryChat={isCanvasRoute ? <CanvasConversation onClose={() => state.setSideOpen(false)} /> : undefined} />
            </aside>
            {stageSeparator('left')}
          </> : null}
          <main className="agentsam-route" hidden={isCodeApplication}>{pathname === '/admin/home'
            ? <iframe ref={embeddedHomeFrame} title="AgentSam admin home" src="/ecommerce-cms-agentsam/admin/home.html?__agentsamEmbedded=1"
                className="agentsam-embedded-home-frame h-full min-h-0 w-full flex-1 border-0" />
            : <Outlet />}</main>
          {codeVisited ? <div className="agentsam-code-route" hidden={!isCodeApplication}><CodeWorkspace active={isCodeApplication} /></div> : null}
          {state.sideOpen && !compactViewport && resolvedSideDock === 'right' ? <>
            {stageSeparator('right')}
            <aside id="agentsam-side-stage" className="platform-console-assistant" aria-label="Shared Side Stage" style={{ "--platform-assistant-width": sideStageWidth + "px" } as CSSProperties}>
              <SideStage workFocused={globalAssistantFocused} onFocusToggle={toggleSideStageFocus} sideDock="right" onDockChange={state.setSideDock}
                primaryChat={isCanvasRoute ? <CanvasConversation onClose={() => state.setSideOpen(false)} /> : undefined} />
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

function toggleSharedSideStage() {
    const state = useWorkStore.getState();
    if (window.matchMedia('(max-width: 767px)').matches) return;
    if (state.sideOpen) {
      state.setSideOpen(false);
      return;
    }
    if (state.activeApplication === "code") {
      const activeTab = state.sideTabs.find(tab => tab.id === state.activeSideTabId);
      const filesTab = state.sideTabs.find(tab => tab.kind === "files" && !tab.url?.startsWith("/template-draft?"));
      if (activeTab?.kind === "newtab" && !filesTab) {
        state.convertSideTab(activeTab.id, "files", { title: "Files", ephemeral: false });
      } else if (filesTab && (!activeTab || activeTab.kind === "newtab")) {
        state.setActiveSideTab(filesTab.id);
      } else if (activeTab) {
        state.setSideOpen(true);
      } else if (filesTab) {
        state.setActiveSideTab(filesTab.id);
      } else {
        state.openSideTab("files", { title: "Files", ephemeral: false });
      }
      return;
    }
    if (state.sideTabs.length) state.setSideOpen(true);
    else state.openSideTab('browser');
}
export function SidePanelToggle() {
  const open = useWorkStore((state) => state.sideOpen);
  return <button type="button" className="as-nav-button" aria-label={open ? "Close Side Stage" : "Open Side Stage"} aria-pressed={open} title={open ? "Close Side Stage" : "Open Side Stage"} onClick={toggleSharedSideStage}><PanelRight size={18} /></button>;
}
