import { createFileRoute } from "@tanstack/react-router";
import { LocalStudioSettingsSurface } from "@/components/settings/LocalStudioSettingsSurface";

/** Every Agents URL resolves here; the console reads the tab or resource from the address. */
export const Route = createFileRoute("/(apps)/admin/settings/agents/$")({
  component: () => <LocalStudioSettingsSurface unitId="agents" />,
});
