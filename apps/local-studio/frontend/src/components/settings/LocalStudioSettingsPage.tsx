import { SecurityIdentitySettings } from "./SecurityIdentitySettings";
import { ConnectionsSettings } from "./ConnectionsSettings";
import "@inneranimalmedia/agentsam-settings/frontend/styles.css";
import { useCallback, useEffect } from "react";
import { useNavigate, useRouter, useRouterState } from "@tanstack/react-router";
import "@inneranimalmedia/agentsam-workbench/widgets/widgets.css";
import { toast } from "sonner";
import { SettingsProductPage, type SettingsUnitId } from "@inneranimalmedia/agentsam-settings";
import { localStudioSettingsManifest } from "./localStudioSettingsManifest";
import { localStudioSettingsHost } from "./localStudioSettingsHost";
import { SettingsKeysPage } from "@inneranimalmedia/agentsam-key-manager/SettingsKeysPage";
import { LiveKeysSettingsPage } from "./LiveKeysSettingsPage";
import { AppsManagementPage } from "./AppsManagementPage";
import { BrowserSettings } from "./BrowserSettings";
import { RuntimeManagerPage } from "@/components/runtime/RuntimeManagerPage";
import { PlatformNavigationSettings } from "./PlatformNavigationSettings";
import { HooksManagementPage } from "./HooksManagementPage";
import { OperationsControlPlanePage } from "@/components/operations/OperationsControlPlanePage";
import { GitHubAppSettingsPage } from "./GitHubAppSettingsPage";

export function LocalStudioSettingsPage({
  unitId,
  requestedView: requestedViewProp,
  connectedPluginKey,
  githubAppStatus,
  connectionCode,
  initialPluginKey,
  embedded = false,
}: {
  unitId: SettingsUnitId;
  requestedView?: string;
  connectedPluginKey?: string;
  githubAppStatus?: string;
  /** One-time code from a scanned Connections QR code. */
  connectionCode?: string;
  initialPluginKey?: string;
  /** Embedded surfaces do not read or write the browser address. */
  embedded?: boolean;
}) {
  const navigate = useNavigate();
  const pathname = useRouterState({ select: (state) => state.location.pathname });
  const href = useRouterState({ select: (state) => state.location.href });
  const router = useRouter();
  const requestedView = unitId === "customize" && requestedViewProp === "panels" ? "apps" : requestedViewProp;
  const settingsHost = localStudioSettingsHost;
  // Drop a scanned code from the address once it is in use.
  const clearConnectionCode = useCallback(() => {
    if (embedded) return;
    void navigate({
      to: pathname as never,
      search: (previous: Record<string, unknown>) => ({ ...previous, code: undefined, view: "computers" }) as never,
      replace: true,
    } as never);
  }, [embedded, navigate, pathname]);

  useEffect(() => {
    if (unitId !== "customize" || !connectedPluginKey) return;
    let cancelled = false;
    void localStudioSettingsHost.snapshot().then((snapshot) => {
      if (cancelled) return;
      const plugin = snapshot.plugins.find(item =>
        item.pluginKey === connectedPluginKey && ["connected", "disabled"].includes(item.setupStatus));
      if (plugin) toast.success(plugin.enabled ? `${plugin.name} authorized` : `${plugin.name} is disabled`, {
        description: plugin.enabled ? "Permissions saved. Check the connection to verify available tools."
          : "Permissions saved. Enable the plugin to use its tools.",
      });
      else toast.error("Plugin connection needs attention", {
        description: "The installation has not been confirmed as connected. Try again from Plugins.",
      });
    }).catch(() => {
      if (!cancelled) toast.error("Couldn't verify the plugin connection");
    }).finally(() => {
      if (cancelled || embedded) return;
      void navigate({
        to: pathname as never,
        search: (previous: Record<string, unknown>) => ({ ...previous, connected: undefined }) as never,
        replace: true,
      } as never);
    });
    return () => { cancelled = true; };
  }, [unitId, connectedPluginKey, embedded, navigate, pathname]);

  useEffect(() => {
    if (embedded || unitId !== "customize" || !githubAppStatus) return;
    toast.info(githubAppStatus === "verified" ? "GitHub App verified"
      : githubAppStatus === "installation_return" ? "Returned from GitHub installation" : "GitHub App not verified", {
      description: githubAppStatus === "verified"
        ? "The App installation and its repository grants are ready."
        : githubAppStatus === "installation_return"
          ? "Return to the existing GitHub plugin and connect or sync your GitHub identity to verify App access."
          : "The GitHub account grant is separate. Check the App installation and its repository access.",
      action: {
        label: "Open GitHub plugin",
        onClick: () => void navigate({
          to: "/admin/settings/$unit",
          params: { unit: "customize" },
          search: { view: "plugins", plugin: "github" },
        }),
      },
    });
    void navigate({
      to: pathname as never,
      search: (previous: Record<string, unknown>) => ({ ...previous, github_app_status: undefined }) as never,
      replace: true,
    } as never);
  }, [embedded, unitId, githubAppStatus, navigate, pathname]);

  return (
    <SettingsProductPage
      manifest={localStudioSettingsManifest}
      host={settingsHost}
      unitId={unitId}
      requestedView={requestedView}
      initialPluginKey={initialPluginKey}
      agentsLocation={embedded ? undefined : { href, navigate: (next) => router.history.push(next) }}
      renderPluginDetail={(plugin, onChanged) => plugin.providerKey === "github"
        ? <GitHubAppSettingsPage embedded connectionId={plugin.connectionRef} onUpdated={onChanged} /> : null}
      onViewChange={(view) => {
        if (embedded || typeof window === "undefined") return;
        void navigate({
          to: pathname as never,
          search: (previous: Record<string, unknown>) => ({ ...previous, view }) as never,
          replace: true,
        } as never);
      }}
      renderCustomView={(unit, view) => {
        if (unit === "general" && view === "security") return <SecurityIdentitySettings />;
        if (unit === "keys" && view === "services") return <SettingsKeysPage view={view} host={settingsHost} />;
        if (unit === "keys") return <LiveKeysSettingsPage view={view} embedded />;
        if (unit === "connections") return <ConnectionsSettings view={view} code={connectionCode} onCodeHandled={clearConnectionCode} />;
        if (unit === "runtime") return <RuntimeManagerPage embedded />;
        if (unit === "operations") return <OperationsControlPlanePage />;
        if (unit === "themes" && view === "navigation") return <PlatformNavigationSettings />;
        if (unit === "customize" && view === "apps") return <AppsManagementPage />;
        if (unit === "customize" && view === "hooks") return <HooksManagementPage />;
        if (unit === "network" && view === "browser") return <BrowserSettings />;
        return null;
      }}
    />
  );
}
