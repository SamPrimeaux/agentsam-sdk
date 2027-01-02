import { createFileRoute, Navigate } from "@tanstack/react-router";

export const Route = createFileRoute("/(apps)/workflows")({
  component: () => <Navigate to="/admin/workflows" search={true} replace />,
});
