import { createContext, useCallback, useContext, useEffect, useMemo, useState, useSyncExternalStore, type PropsWithChildren } from 'react';
import type { NavTheme, NavValue, NavTokens } from './contracts.js';
import { resolveNavDestinations, navBreadcrumbs } from './utils.js';
import { createNavState, stabilizeNavStateStore, type NavStateStore } from './state.js';

export type NavContextValue = {
  data: NavValue;
  tokens: NavTokens;
  theme: NavTheme;
  accentColor: string;
  menu: string | null;
  setMenu: (menu: string | null) => void;
  open: boolean;
  isMobile: boolean;
  isPeeking: boolean;
  peekable: boolean;
  resizable: boolean;
  width: number;
  mobileBreakpoint: number;
  storageKey?: string;
  stateStore: NavStateStore;
  setOpen: (open: boolean) => void;
  toggle: () => void;
  close: () => void;
  setPeeking: (peeking: boolean) => void;
  setWidth: (width: number) => void;
  scrollToItem: (itemId: string) => void;
};

const NavContext = createContext<NavContextValue | null>(null);

/** One viewport contract, including webviews that emit resize rather than media changes. */
export function useCompactNavigation(breakpoint = 901, serverCompact = false): boolean {
  const read = useCallback(() => window.matchMedia(`(max-width: ${breakpoint - 1}px)`).matches, [breakpoint]);
  const subscribe = useCallback((notify: () => void) => {
    const query = window.matchMedia(`(max-width: ${breakpoint - 1}px)`);
    if (query.addEventListener) query.addEventListener('change', notify);
    else query.addListener(notify);
    window.addEventListener('resize', notify);
    window.visualViewport?.addEventListener('resize', notify);
    return () => {
      if (query.removeEventListener) query.removeEventListener('change', notify);
      else query.removeListener(notify);
      window.removeEventListener('resize', notify);
      window.visualViewport?.removeEventListener('resize', notify);
    };
  }, [breakpoint]);
  return useSyncExternalStore(subscribe, read, () => serverCompact);
}


export type NavProviderProps = PropsWithChildren<{
  value?: NavValue;
  tokens?: NavTokens;
  theme?: NavTheme;
  accentColor?: string;
  defaultOpen?: boolean;
  mobileBreakpoint?: number;
  peekable?: boolean;
  resizable?: boolean;
  /** Installation/account scoped key. Omit to keep shell preferences in memory. */
  storageKey?: string;
  /** Pass the same store to independently mounted surfaces; no global singleton. */
  stateStore?: NavStateStore;
}>;

export function NavProvider({
  children,
  value: input = {},
  tokens = {},
  theme = 'dark',
  accentColor = '#8B5CF6',
  defaultOpen = true,
  mobileBreakpoint = 768,
  peekable = false,
  resizable = false,
  storageKey,
  stateStore: suppliedStore,
}: NavProviderProps) {
  const data = useMemo(() => {
    const destinations = resolveNavDestinations(input.destinations ?? [], input.pathname);
    return { ...input, destinations, breadcrumbs: input.breadcrumbs ?? navBreadcrumbs(destinations) };
  }, [input]);
  const [ownedStore] = useState(() => createNavState({
    desktopOpen: defaultOpen && (typeof window === 'undefined' || window.innerWidth >= 1024),
    isMobile: typeof window !== 'undefined' && window.innerWidth < mobileBreakpoint,
  }));
  // Hosted Ecommerce navigation is a separately bundled React root. Normalize
  // external snapshots once per store identity before subscribing to them.
  const stateStore = useMemo(() => suppliedStore ? stabilizeNavStateStore(suppliedStore) : ownedStore, [suppliedStore, ownedStore]);
  const getServerSnapshot = useMemo(() => createNavState({ desktopOpen: defaultOpen }).getSnapshot, [defaultOpen]);
  const isMobile = useCompactNavigation(mobileBreakpoint, suppliedStore?.getSnapshot().isMobile ?? false);
  const { menu, desktopOpen, mobileOpen, isPeeking, width } = useSyncExternalStore(stateStore.subscribe, stateStore.getSnapshot, getServerSnapshot);
  const setMenu = useCallback((menu: string | null) => stateStore.setState({ menu }), [stateStore]);
  const setPeeking = useCallback((isPeeking: boolean) => stateStore.setState({ isPeeking }), [stateStore]);
  const [loadedKey, setLoadedKey] = useState<string | undefined>();
  useEffect(() => {
    if (!storageKey) { setLoadedKey(undefined); return; }
    const initial = { desktopOpen: defaultOpen && window.innerWidth >= 1024, width: 264 };
    try {
      const saved = JSON.parse(window.localStorage.getItem(storageKey) ?? 'null');
      if (typeof saved?.open === 'boolean') initial.desktopOpen = saved.open;
      if (Number.isFinite(saved?.width)) initial.width = saved.width;
    } catch { /* Unavailable or malformed preferences never prevent navigation. */ }
    stateStore.setState(initial);
    setLoadedKey(storageKey);
  }, [storageKey, defaultOpen, stateStore]);
  useEffect(() => {
    if (!storageKey || loadedKey !== storageKey) return;
    try { window.localStorage.setItem(storageKey, JSON.stringify({ open: desktopOpen, width })); } catch { /* Private browsing / full storage. */ }
  }, [storageKey, loadedKey, desktopOpen, width]);

  useEffect(() => {
    if (stateStore.getSnapshot().isMobile !== isMobile) {
      stateStore.setState(isMobile ? { isMobile, mobileOpen: false, isPeeking: false } : { isMobile, isPeeking: false });
    }
  }, [isMobile, stateStore]);

  const open = isMobile ? mobileOpen : desktopOpen;
  const setOpen = useCallback((next: boolean) => {
    stateStore.setState(isMobile ? { mobileOpen: next } : { desktopOpen: next });
  }, [stateStore, isMobile]);
  const close = useCallback(() => setOpen(false), [setOpen]);
  const toggle = useCallback(() => stateStore.setState(state => isMobile ? { mobileOpen: !state.mobileOpen } : { desktopOpen: !state.desktopOpen }), [stateStore, isMobile]);
  const setWidth = useCallback((next: number) => {
    if (Number.isFinite(next)) stateStore.setState({ width: next });
  }, [stateStore]);

  useEffect(() => {
    if (!isMobile || !open) return undefined;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') close();
    };
    document.addEventListener('keydown', onKeyDown);
    return () => document.removeEventListener('keydown', onKeyDown);
  }, [close, isMobile, open]);

  const scrollToItem = useCallback((itemId: string) => {
    document.querySelector<HTMLElement>(`[data-nav-item-id="${CSS.escape(itemId)}"]`)
      ?.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
  }, []);

  const value = useMemo<NavContextValue>(() => ({
    data, tokens, theme, accentColor, menu, setMenu,
    open,
    isMobile,
    isPeeking,
    peekable,
    resizable,
    width,
    mobileBreakpoint,
    storageKey,
    stateStore,
    setOpen,
    toggle,
    close,
    setPeeking,
    setWidth,
    scrollToItem,
  }), [data, tokens, theme, accentColor, menu, close, isMobile, isPeeking, mobileBreakpoint, open, peekable, resizable, scrollToItem, setMenu, setOpen, setPeeking, setWidth, stateStore, storageKey, toggle, width]);

  return <NavContext.Provider value={value}>{children}</NavContext.Provider>;
}

export function useNav() {
  const context = useContext(NavContext);
  if (!context) throw new Error('useNav must be used inside Nav.Provider');
  return context;
}
