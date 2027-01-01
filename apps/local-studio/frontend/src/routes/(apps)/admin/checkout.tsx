import { createFileRoute } from "@tanstack/react-router";
import { CheckoutScreen } from "@/components/shell/CheckoutScreen";

export const Route = createFileRoute("/(apps)/admin/checkout")({ component: CheckoutScreen });
