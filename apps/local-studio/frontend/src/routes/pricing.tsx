import { createFileRoute } from "@tanstack/react-router";
import { PricingPage } from "@inneranimalmedia/agentsam-settings/checkout";

export const Route = createFileRoute("/pricing")({
  component: () => <PricingPage checkoutHref={plan => `/checkout?plan=${plan}`} />,
});
