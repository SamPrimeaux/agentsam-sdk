import { createFileRoute } from "@tanstack/react-router";
import { CheckoutScreen } from "@/components/shell/CheckoutScreen";

export const Route = createFileRoute("/checkout")({ component: CheckoutScreen });
