import { createFileRoute, Navigate } from "@tanstack/react-router";

export const Route = createFileRoute("/(apps)/admin/media/videos")({
  component: () => <Navigate to="/media/videos" search={true} replace />,
});
