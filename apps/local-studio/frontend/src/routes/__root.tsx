import { createRootRoute, HeadContent, Outlet, Scripts, useRouterState } from "@tanstack/react-router";
import { AgentSamShell } from "../../agentsam/AgentSamShell";
import { AuthProvider } from "@/lib/auth/provider";
import { TooltipProvider } from "@/components/ui/tooltip";
import { PreviewHostBridge } from "@/components/preview-host-bridge";
import { ConnectionDeepLinkBridge } from "@/components/desktop/ConnectionDeepLinkBridge";
import { OpenWorkspaceDeepLinkBridge } from "@/components/desktop/OpenWorkspaceDeepLinkBridge";
import { usesIntegratedDesktopChrome } from "@/lib/desktop/tauri";
import { NativeCommandBridge } from "@/components/desktop/NativeCommandBridge";
import appCss from "../styles.css?url";
import { isStudioShellAdminPath } from "../../../shared/studio-admin-routes.mjs";
import { FIRST_PAINT_BOOTSTRAP_SCRIPT } from "../../../shared/shell-appearance.mjs";

const APP_NAME = "AgentSam";

export const Route = createRootRoute({
  head: () => ({
    meta: [
      { charSet: "utf-8" },
      {
        name: "viewport",
        content: "width=device-width, initial-scale=1, viewport-fit=cover, maximum-scale=1",
      },
      { title: APP_NAME },
      { name: "theme-color", content: "#070708" },
      { name: "apple-mobile-web-app-capable", content: "yes" },
      { name: "apple-mobile-web-app-status-bar-style", content: "black-translucent" },
      { name: "mobile-web-app-capable", content: "yes" },
      {
        name: "description",
        content:
          "InnerAnimalMedia — brand, product, and AgentSam on the edge.",
      },
    ],
    links: [
      { rel: "icon", type: "image/svg+xml", href: "/favicon.svg" },
      { rel: "stylesheet", href: appCss },
      { rel: "manifest", href: "/__agentsam/pwa/manifest.webmanifest" },
      { rel: "apple-touch-icon", href: "/__agentsam/pwa/icon-180.png" },
      { rel: "preconnect", href: "https://fonts.googleapis.com" },
      { rel: "preconnect", href: "https://fonts.gstatic.com", crossOrigin: "anonymous" },
      {
        rel: "stylesheet",
        href: "https://fonts.googleapis.com/css2?family=IBM+Plex+Mono:wght@400;500&family=Instrument+Sans:ital,wght@0,400;0,500;0,600;1,400&family=Instrument+Serif:ital@0;1&display=swap",
      },
    ],
    scripts: [{ children: FIRST_PAINT_BOOTSTRAP_SCRIPT }],
  }),
  component: RootDocument,
});

function RootDocument() {
  // Top-level providers must cover route-level bridges as well as the
  // AgentSamShell. Nested and independently mounted routes may render tooltip
  // controls before the shell has committed.
  const content = (
    <TooltipProvider>
      <PreviewHostBridge />
      <ConnectionDeepLinkBridge />
      <OpenWorkspaceDeepLinkBridge />
      <NativeCommandBridge />
      <AuthProvider>
        <ApplicationOutlet />
      </AuthProvider>
    </TooltipProvider>
  );
  const desktop =
    typeof window !== "undefined" &&
    Boolean((window as Window & { __AGENTSAM_DESKTOP__?: boolean }).__AGENTSAM_DESKTOP__);

  // The packaged desktop build is a real client-only SPA mounted into #root.
  // The hosted TanStack Start build still owns the document and hydrates it.
  if (desktop) return content;

  return (
    <html lang="en" className="dark antialiased" suppressHydrationWarning>
      <head>
        <HeadContent />
      </head>
      <body className="bg-background font-sans text-foreground">
        {content}
        <Scripts />
      </body>
    </html>
  );
}

function ApplicationOutlet() {
  const pathname = useRouterState({ select: (state) => state.location.pathname });
  if (pathname === "/admin/home") {
    // The React AgentSam shell owns global navigation and the application frame.
    // The legacy Home content remains an embedded product surface, not a shell host.
    return <AgentSamShell />;
  }
  const isApp = pathname === "/" || /^\/(agentsam|chats|cms|sites|store|content|media|cad|samsketch|samspeaks|samsculpt|database|projects|artifacts|mail|tickets|collaborate|files|browse|cli|ship|widgets|goalguru|ideas|library|settings|docs|help)(\/|$)/.test(pathname);
  if (isApp || isStudioShellAdminPath(pathname)) return <AgentSamShell />;
  if (usesIntegratedDesktopChrome()) return <div style={{height:"100dvh",display:"flex",flexDirection:"column",overflow:"hidden"}}><div data-tauri-drag-region="" style={{height:44,flexShrink:0,background:"var(--background)"}}/><div style={{flex:1,minHeight:0,overflow:"auto"}}><Outlet /></div></div>;
  return <Outlet />;
}
