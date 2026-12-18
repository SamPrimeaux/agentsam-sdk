import { createFileRoute } from "@tanstack/react-router";
import { LocalStudioSettingsPage } from "@/components/settings/LocalStudioSettingsPage";

export const Route = createFileRoute("/(apps)/admin/operations")({
  component: OperationsPage,
});

function OperationsPage() {
  return <LocalStudioSettingsPage unitId="operations" />;
}
