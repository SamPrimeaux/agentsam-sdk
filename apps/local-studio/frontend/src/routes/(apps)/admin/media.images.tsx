import { createFileRoute, Navigate } from "@tanstack/react-router";

export const Route = createFileRoute("/(apps)/admin/media/images")({
  component: () => <Navigate to="/media/images" search={true} replace />,
});
