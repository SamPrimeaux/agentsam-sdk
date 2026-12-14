import { Bot, Menu, Package, Search, ShoppingBag, BookOpen, Clock3, Files, House, Images, Lightbulb, MessageCircle, SquareCheckBig, UserRound, Users } from 'lucide-react';
import { Nav, NavMoreGlyph, useNav } from '@inneranimalmedia/agentsam-nav';
import { useNavigate } from '@tanstack/react-router';
import { useWorkStore } from '@/lib/work/store';

/**
 * The shell owns which navigation profile applies; agentsam-nav owns the
 * single floating dock. Work surfaces and global destinations never stack.
 */
export function AgentSamLaunchDock() {
  const { data, isMobile, open, setOpen, theme } = useNav();
  const navigate = useNavigate();
  const setSideOpen = useWorkStore((state) => state.setSideOpen);
  const sideOpen = useWorkStore(state => state.sideOpen);
  const [path, routeSearch = ''] = (data.pathname ?? '').split('?');
  const installedAdminPage = path === '/admin/apps/ecommerce-cms-agentsam' ? new URLSearchParams(routeSearch).get('page') : null;
  const isMediaRoute = path === '/media' || path.startsWith('/media/') || path === '/admin/media' || path.startsWith('/admin/media/');
  const libraryActive = path === '/admin/library' || isMediaRoute || path === '/admin/artifacts';
  // Only landing, Library and merchant surfaces opt into this dock.
  // Chat/Work stays in the conversation header; Code stays in global navigation.
  const launchRoute = path === '/admin/home' || path === '/admin/ideas' || path === '/admin/goalguru' || path === '/goalguru';
  const conversationRoute = path === '/admin/agentsam' || path.startsWith('/admin/chats');
  const libraryRoute = path === '/admin/library' || path === '/admin/artifacts' || isMediaRoute;
  const libraryView = new URLSearchParams(routeSearch).get('view') || 'all';
  const storePath = installedAdminPage?.split('?')[0] || path;
  const storeRoute = ['/admin/store','/admin/pages','/admin/preferences','/admin/products','/admin/orders'].includes(storePath);
  // Phones use the global three-icon bar. Keep merchant-specific navigation
  // and desktop/tablet contextual docks intact.
  if (isMobile && !storeRoute) {
    // Compact previews are modal and already obscure the shell. A remembered
    // desktop Side Stage must not hide the phone's only global navigation.
    if (open) return null;
    const select = (href: string) => {
      setOpen(false); setSideOpen(false);
      if (href === '/admin/agentsam') useWorkStore.getState().setActiveApplication('agentsam');
      data.onNavigate?.(href);
    };
    const product = data.productSwitcher?.options.find(item=>item.id==='agentsam');
    const logo = theme==='light' ? product?.lightLogo ?? product?.logo : product?.logo;
    return <Nav.LaunchDock label="Primary mobile navigation" items={[
      {id:'home',label:'Home',icon:<House/>,active:path==='/admin/home',onSelect:()=>select('/admin/home')},
      {id:'agentsam',label:'AgentSam',icon:logo ? <img src={logo} alt=""/> : <MessageCircle/>,active:conversationRoute,onSelect:()=>select('/admin/agentsam')},
      {id:'more',label:'More',icon:<NavMoreGlyph/>,active:path!=='/admin/home'&&!conversationRoute,onSelect:()=>{data.onMobileNavigationSectionChange?.('more');setOpen(true);}},
    ]}/>;
  }
  // Conversation controls already live in the AgentSam header; do not create
  // a second Chat/Code switcher in the launch dock.
  if (conversationRoute) return null;
  // The sidebar drawer takes precedence. Editors and creative apps keep their
  // own contextual chrome; only opted-in surfaces render the floating dock.
  if ((isMobile && open && storeRoute) || sideOpen || (!launchRoute && !libraryRoute && !storeRoute)) return null;
  const showPage = (path: string) => {
    setOpen(false);
    // A dedicated route must not open a second SideStage over itself.
    setSideOpen(false);
    if (path === '/admin/agentsam') useWorkStore.getState().setActiveApplication('agentsam');
    data.onNavigate?.(path);
  };

  if (storeRoute) {
    if (!isMobile) return null;
    const siteId = new URLSearchParams(routeSearch).get('site_id');
    const scoped=(href:string)=>siteId?href+'?site_id='+encodeURIComponent(siteId):href;
    // Keep the Ecommerce manifest's Home, Products, Orders, More and AgentSam
    // actions. Search invokes the existing host command palette.
    return <Nav.LaunchDock coverage="tablet" label="Merchant navigation" items={[
      {id:'search',label:'Search',icon:<Search/>,onSelect:()=>data.onSearch?.()},
      {id:'home',label:'Home',icon:<House/>,onSelect:()=>showPage('/admin/home')},
      {id:'orders',label:'Orders',icon:<ShoppingBag/>,active:storePath==='/admin/orders',onSelect:()=>showPage(scoped('/admin/orders'))},
      {id:'products',label:'Products',icon:<Package/>,active:storePath==='/admin/products',onSelect:()=>showPage(scoped('/admin/products'))},
      {id:'menu',label:'More',icon:<Menu/>,active:['/admin/store','/admin/pages','/admin/preferences'].includes(storePath),onSelect:()=>setOpen(true)},
      {id:'agent',label:'AgentSam',icon:<Bot/>,onSelect:()=>window.dispatchEvent(new Event('agentsam:assistant:activate'))},
    ]}/>;
  }

  if (libraryRoute) {
    const showArtifacts = (view: 'all' | 'yours' | 'shared' | 'recent') => {
      setOpen(false);
      setSideOpen(false);
      void navigate({ to: '/admin/library', search: view === 'all' ? {} : { view } } as never);
    };
    return <Nav.LaunchDock coverage="tablet" label="Library navigation" items={[
      { id: 'artifacts', label: 'Artifacts', icon: <Files />, active: !isMediaRoute && libraryView === 'all', onSelect: () => showArtifacts('all') },
      { id: 'yours', label: 'Yours', icon: <UserRound />, active: !isMediaRoute && libraryView === 'yours', onSelect: () => showArtifacts('yours') },
      { id: 'shared', label: 'Shared', icon: <Users />, active: !isMediaRoute && libraryView === 'shared', onSelect: () => showArtifacts('shared') },
      { id: 'recent', label: 'Recent', icon: <Clock3 />, active: !isMediaRoute && libraryView === 'recent', onSelect: () => showArtifacts('recent') },
      { id: 'media', label: 'Media', icon: <Images />, active: isMediaRoute, onSelect: () => showPage('/media') },
    ]} />;
  }

  return <Nav.LaunchDock coverage="tablet" items={[
    {
      id: 'chats', label: 'Chats', icon: <MessageCircle />,
      onSelect: () => showPage('/admin/agentsam'),
    },
    {
      id: 'home', label: 'Home', icon: <House />,
      active: path === '/admin/home' || installedAdminPage === '/admin/home',
      // / is the public product site, not this signed-in destination.
      onSelect: () => showPage('/admin/home'),
    },
    {
      id: 'ideas', label: 'Ideas', icon: <Lightbulb />,
      active: path === '/admin/ideas',
      onSelect: () => showPage('/admin/ideas'),
    },
    {
      id: 'goals', label: 'Goals', icon: <SquareCheckBig />,
      active: path === '/admin/goalguru',
      onSelect: () => showPage('/admin/goalguru'),
    },
    {
      id: 'library', label: 'Library', icon: <BookOpen />,
      active: libraryActive,
      onSelect: () => showPage('/admin/library'),
    },
  ]} />;
}
