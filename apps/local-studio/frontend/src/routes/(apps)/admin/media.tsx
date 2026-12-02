import { createFileRoute, Navigate, Outlet, useRouterState } from "@tanstack/react-router";

/** Compatibility route: the canonical Media Library lives at /media. */
export const Route = createFileRoute("/(apps)/admin/media")({ component: LegacyAdminMediaRoute });

function LegacyAdminMediaRoute() {
  const atIndex = useRouterState({ select: state =>
    state.location.pathname === "/admin/media" || state.location.pathname === "/admin/media/" });
  return atIndex ? <Navigate to="/media" search={true} replace /> : <Outlet />;
}
