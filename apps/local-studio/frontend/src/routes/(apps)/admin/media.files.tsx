import { createFileRoute, Navigate } from "@tanstack/react-router";

export const Route = createFileRoute("/(apps)/admin/media/files")({
  component: () => <Navigate to="/media/files" search={true} replace />,
});
