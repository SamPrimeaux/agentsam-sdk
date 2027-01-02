import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  BarChart3, BookOpen, Box, CircleHelp, Database, Files, Film, Folder, Globe, Home,
  Layers3, Mail, MessageSquare, Package, Settings, ShoppingBag, Store, Tag, Ticket,
  TrendingUp, Users, Workflow,
} from 'lucide-react';
import type { NavDestination } from '@inneranimalmedia/agentsam-nav';
import { isSafeAppHref } from '@/lib/apps-account';
import { dedupeAppNavigation } from '../../shared/dedupe-app-navigation.mjs';

export type StudioNavigationNode = {
  id: string;
  label: string;
  href?: string;
  icon?: string;
  hidden?: boolean;
  host_core?: boolean;
  app_id?: string;
  screen_id?: string;
  source?: string;
  pluginKey?: string;
  onSelect?: () => void;
  children?: StudioNavigationNode[];
};

export type StudioNavigationProjection = {
  primary?: StudioNavigationNode[];
  work?: StudioNavigationNode[];
  channels?: StudioNavigationNode[];
  apps?: StudioNavigationNode[];
  utilities?: StudioNavigationNode[];
};

export const PRIME_TECH_PATH = '/admin/canvas?workspace=creative';

export function isPrimeTechDestination(node: StudioNavigationNode) {
  const path = node.href?.split(/[?#]/, 1)[0].replace(/\/$/, '');
  return ['primetech', 'design-canvas'].includes(node.id)
    || ['/admin/canvas', '/admin/design-canvas', '/design-canvas', '/primetech'].includes(path || '');
}

const navigationIcons = {
  home: Home,
  products: Package,
  orders: ShoppingBag,
  discounts: Tag,
  content: Files,
  analytics: BarChart3,
  projects: Folder,
  library: BookOpen,
  tickets: Ticket,
  store: Store,
  'online-store': Store,
  customers: Users,
  audience: Users,
  help: CircleHelp,
  settings: Settings,
  messageSquare: MessageSquare,
  box: Box,
  cad: Box,
  film: Film,
  moviemode: Film,
  globe: Globe,
  growth: TrendingUp,
  apps: Layers3,
  layers: Layers3,
  samsketch: Layers3,
  forms: Files,
  goalguru: Ticket,
  canvas: Layers3,
  workflow: Workflow,
  cms: Store,
  mail: Mail,
  database: Database,
  'folder-kanban': Folder,
  'chart-no-axes-combined': BarChart3,
  'file-text': Files,
  network: Layers3,
  'file-input': Files,
  'message-square': MessageSquare,
  ticket: Ticket,
} as const;

export function getStudioNavigationIcon(icon?: string) {
  return icon ? navigationIcons[icon as keyof typeof navigationIcons] : undefined;
}

export function toNavDestination(item: StudioNavigationNode): NavDestination {
  // An icon name this shell does not ship still gets the generic app mark.
  const Icon = getStudioNavigationIcon(item.icon) ?? (item.icon ? Layers3 : undefined);
  return {
    ...item,
    icon: Icon ? <Icon /> : undefined,
    children: item.children?.map(toNavDestination),
  };
}

/**
 * Loads the authenticated host navigation projection and owns its refresh
 * lifecycle. App destinations are normalized here so the shell only composes
 * navigation; it does not own API transport or installation filtering.
 */
export function useStudioNavigation() {
  const [navigation, setNavigation] = useState<StudioNavigationProjection>({});
  const [navigationLoaded, setNavigationLoaded] = useState(false);
  const [navigationError, setNavigationError] = useState(false);
  const [navigationRevision, setNavigationRevision] = useState(0);

  const retryNavigation = useCallback(() => {
    setNavigationLoaded(false);
    setNavigationError(false);
    setNavigationRevision(revision => revision + 1);
  }, []);

  useEffect(() => {
    const controller = new AbortController();
    let request = 0;

    const loadNavigation = async () => {
      const currentRequest = ++request;
      try {
        const response = await fetch('/api/studio/navigation', {
          credentials: 'same-origin',
          signal: controller.signal,
        });
        if (!response.ok) throw new Error('Application navigation unavailable');

        const projection = await response.json() as StudioNavigationProjection & {
          schema?: string;
          apps?: unknown[];
        };
        if (projection.schema !== 'agentsam.host-navigation.v1' || !Array.isArray(projection.apps)) {
          throw new Error('Application navigation invalid');
        }

        if (!controller.signal.aborted && currentRequest === request) {
          setNavigation({
            ...projection,
            apps: dedupeAppNavigation(projection.apps as Array<Record<string, unknown>>) as StudioNavigationNode[],
          });
          setNavigationError(false);
          setNavigationLoaded(true);
        }
      } catch {
        if (!controller.signal.aborted && currentRequest === request) {
          setNavigationError(true);
          setNavigationLoaded(true);
        }
      }
    };

    void loadNavigation();
    window.addEventListener('agentsam:navigation-changed', loadNavigation);
    window.addEventListener('agentsam:plugins-changed', loadNavigation);
    window.addEventListener('agentsam:apps-changed', loadNavigation);
    return () => {
      controller.abort();
      window.removeEventListener('agentsam:navigation-changed', loadNavigation);
      window.removeEventListener('agentsam:plugins-changed', loadNavigation);
      window.removeEventListener('agentsam:apps-changed', loadNavigation);
    };
  }, [navigationRevision]);

  const installedAppNodes = useMemo(() => (navigation.apps || [])
    .filter(app => !isPrimeTechDestination(app)
      && app.hidden !== true
      && typeof app.href === 'string'
      && isSafeAppHref(app.href))
    .map(app => ({
      id: app.id,
      label: app.label,
      href: app.href,
      icon: app.icon || 'apps',
      source: app.source,
      pluginKey: app.pluginKey,
    })), [navigation.apps]);

  const installedAppChildren = useMemo(() => navigationLoaded && !navigationError
    ? installedAppNodes
    : [{
      id: 'apps-verification',
      label: navigationError ? 'Apps unavailable' : 'Verifying installed Apps…',
      icon: 'apps',
    }], [installedAppNodes, navigationLoaded, navigationError]);

  return {
    navigation,
    navigationLoaded,
    navigationError,
    retryNavigation,
    installedAppNodes,
    installedAppChildren,
  };
}
