import { createFileRoute } from "@tanstack/react-router";
import { DatabasePage } from "@/components/workbench/deferred-surfaces";

export const Route = createFileRoute("/(apps)/admin/database")({
  component: DatabasePage,
});
