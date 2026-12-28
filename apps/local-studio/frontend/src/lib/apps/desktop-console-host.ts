import { isPackagedDesktop } from '@/lib/desktop/tauri';
import { isEcommerceAdminPath, resolveEcommerceAdminPath, resolveEcommerceAssetPath } from './ecommerce-routing';
import { toast } from 'sonner';
import { isStudioAdminPath } from '../../../../shared/studio-admin-routes.mjs';

export function consoleDestination(path: string): string | null {
  if (!path.startsWith('/') || path.startsWith('//') || /[\\#]/.test(path)) return null;
  const url = new URL(path, 'https://console.invalid');
  if (url.origin !== 'https://console.invalid') return null;
  // The platform analytics root is distinct from the installed commerce views.
  if (/^\/admin\/analytics\/?$/.test(url.pathname) && !url.search) {
    return url.pathname.replace(/\/$/, '');
  }
  // The bare analytics route is also Studio-owned when it carries one section
  // selector. The shared analytics screen normalizes unknown section values.
  // Never send this host route through the packaged Ecommerce asset resolver.
  if (/^\/admin\/analytics\/?$/.test(url.pathname)) {
    if ([...url.searchParams.keys()].some(key => key !== 'section') || url.searchParams.getAll('section').length !== 1) return null;
    return '/admin/analytics?' + new URLSearchParams({ section: url.searchParams.get('section')! }).toString();
  }
  // Ecommerce routes must win before the broad /admin shell route matcher:
  // Theme Studio and Product Studio are hosted under /admin but render from
  // the installed Ecommerce package, not the Local Studio shell fallback.
  const product = resolveEcommerceAdminPath(path);
  if (product) {
    if (/^\/admin\/(?:pages|preferences|analytics\/(?:overview|finance|health|security))$/.test(url.pathname)) return product;
    if (isPackagedDesktop() && !resolveEcommerceAssetPath(product)) return null;
    return '/apps/ecommerce-cms-agentsam?page=' + encodeURIComponent(product);
  }
  if (isEcommerceAdminPath(url.pathname)) return null;
  if (isStudioAdminPath(url.pathname) || /^\/(mail|settings|artifacts|tickets|collaborate|chats)(\/|$)/.test(url.pathname)) return path;
  return null;
}

/** Same-origin installed console adapter; native transport attaches the secured session. */
export function createDesktopConsoleHost(navigate: (path: string) => void) {
  return {
    navigate(path: string) {
      // Validate before leaving the current screen. A rejected/stale destination
      // is a contextual failure, not an empty page or a silent no-op.
      let destination: string | null = null;
      if (path.startsWith('/apps/ecommerce-cms-agentsam?')) {
        const url = new URL(path, 'https://console.invalid');
        const page = url.searchParams.get('page');
        const resolved = page && resolveEcommerceAdminPath(page);
        if (resolved) {
          destination = consoleDestination(resolved);
        }
      } else {
        destination = consoleDestination(path);
      }
      if (destination) {
        navigate(destination);
      } else {
        toast.error('This page cannot open in the current desktop app.', {
          description: 'You are still on your previous screen. Check for an app update or try another destination.',
        });
      }
    },
    activateAssistant() { navigate('/admin/agentsam'); },
    async request(request: Request): Promise<Response> {
      const url = new URL(request.url);
      if (url.protocol !== window.location.protocol || url.host !== window.location.host) {
        throw new Error('Console request outside installed application');
      }
      if (!url.pathname.startsWith('/api/')) throw new Error('Console request route is not an application API');
      // The shared desktop fetch adapter transports the authenticated request.
      // The Worker remains authoritative for route handling and authorization.
      // Reconstruct in the host realm; preserves method, body, headers,
      // credentials and AbortSignal instead of stringifying a foreign Request.
      return fetch(new Request(request));
    },
  };
}

declare global {
  interface Window { agentsamConsoleHost?: ReturnType<typeof createDesktopConsoleHost>; }
}
