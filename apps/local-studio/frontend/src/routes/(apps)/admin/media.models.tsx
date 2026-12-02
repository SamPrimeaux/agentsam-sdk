import { createFileRoute, Navigate } from "@tanstack/react-router";

export const Route = createFileRoute("/(apps)/admin/media/models")({
  component: () => <Navigate to="/media/models" search={true} replace />,
});
