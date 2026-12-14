import { createFileRoute } from "@tanstack/react-router";
import { OperationsControlPlanePage } from "@/components/operations/OperationsControlPlanePage";

export const Route = createFileRoute("/(apps)/admin/operations")({
  component: OperationsPage,
});

function OperationsPage() {
  return <OperationsControlPlanePage />;
}
