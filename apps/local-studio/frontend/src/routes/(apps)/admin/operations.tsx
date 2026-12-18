import { createFileRoute } from "@tanstack/react-router";
import { LocalStudioSettingsSurface } from "@/components/settings/LocalStudioSettingsSurface";

export const Route = createFileRoute("/(apps)/admin/operations")({
  component: OperationsPage,
});

function OperationsPage() {
  return <LocalStudioSettingsSurface unitId="operations" />;
}
