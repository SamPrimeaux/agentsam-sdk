import { createFileRoute } from '@tanstack/react-router';
import { EcommerceAppView } from './apps/ecommerce-cms-agentsam';
import { themeStoreTrySelection } from '@/lib/apps/theme-store-selection';
import { ThemeStoreInstallEntry } from '@/components/store/ThemeStoreInstallEntry';
import { OnlineStorePage } from '@/components/store/OnlineStorePage';
import { useCurrentUserState } from '@/lib/auth/use-current-user';
import { RedirectToSignIn } from '@/lib/auth/gates';

/**
 * Online Store is a native page in the global shell. Only a Theme Store
 * Try/install hand-off (theme_sku, action, stock) still goes through the
 * installed Ecommerce receiver, which validates release readiness.
 */
export const Route = createFileRoute('/(apps)/admin/store')({
  validateSearch: (params: Record<string, unknown>) => ({
    view: params.view === 'themes' ? 'themes' as const : undefined,
    site_id: typeof params.site_id === 'string' ? params.site_id : undefined,
    theme_sku: typeof params.theme_sku === 'string' ? params.theme_sku : undefined,
    theme_version: typeof params.theme_version === 'string' ? params.theme_version : undefined,
    action: params.action === 'try' ? 'try' as const : undefined,
    stock: typeof params.stock === 'string' && /^platform\/[a-z0-9-]{1,70}$/.test(params.stock)
      ? params.stock : undefined,
  }),
  component: function InstalledOnlineStore() {
    const search = Route.useSearch();
    const { user, isPending } = useCurrentUserState();
    if (isPending) return <p role="status" className="p-8 text-sm text-muted-foreground">Checking your AgentSam account…</p>;
    if (!user) return <RedirectToSignIn />;
    const selected = themeStoreTrySelection(search);
    // Never mount the full embedded Ecommerce CMS for a public Add handoff.
    // The handoff executes one authenticated install request without previews.
    if (selected) return <ThemeStoreInstallEntry selection={selected} />;
    if (search.stock) return <EcommerceAppView search={{ ...search, page: '/admin/store' }} />;
    return <OnlineStorePage siteId={search.site_id} view={search.view} />;
  },
});
