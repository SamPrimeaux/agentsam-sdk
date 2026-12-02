import { createFileRoute, Outlet, useRouterState } from "@tanstack/react-router";
import { UnifiedLibraryPage } from "@/components/media/UnifiedLibraryPage";

export const Route = createFileRoute("/(apps)/media")({ component: MediaRoute });

function MediaRoute() {
  const atIndex = useRouterState({ select: state =>
    state.location.pathname === "/media" || state.location.pathname === "/media/" });
  return atIndex ? <UnifiedLibraryPage view="media" /> : <Outlet />;
}
