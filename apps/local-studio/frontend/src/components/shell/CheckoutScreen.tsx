import { useEffect, useState } from "react";
import { CheckoutPage } from "@inneranimalmedia/agentsam-settings/checkout";
import { AGENTSAM_PLANS } from "@inneranimalmedia/agentsam-settings/contracts";
import { useCurrentUserState } from "@/lib/auth/use-current-user";

const planParam = (value: string | null) => AGENTSAM_PLANS.find(plan => plan.id === value)?.id;

/** One checkout for visitors (/checkout) and signed-in accounts (/admin/checkout). */
export function CheckoutScreen() {
  const { user, isPending } = useCurrentUserState();
  // The HTML shell is pre-rendered without a query string, so read it after mount.
  const [planId, setPlanId] = useState<string>(AGENTSAM_PLANS[0].id);
  useEffect(() => {
    const requested = planParam(new URLSearchParams(window.location.search).get("plan"));
    if (requested) setPlanId(requested);
  }, []);
  if (isPending) return <p role="status" className="grid h-dvh place-items-center text-sm text-muted-foreground">Loading checkout…</p>;

  const next = encodeURIComponent(`/admin/checkout?plan=${planId}`);
  return <CheckoutPage
    planId={planId}
    onPlanChange={id => {
      setPlanId(id);
      window.history.replaceState(window.history.state, "", `${window.location.pathname}?plan=${id}`);
    }}
    account={user ? { email: user.primaryEmail ?? null } : null}
    signUpHref={`/auth/signup?next=${next}`}
    signInHref={`/auth/login?next=${next}`}
    pricingHref="/pricing"
  />;
}
