/** AgentSam plan catalog aligned to live Stripe products created 2026-12-24.
 * Baseline numbers fluctuate by Sam's ruling; Stripe price IDs are the truth.
 * Checkout is NOT wired yet — UI must say so, never fake a charge. */
export type AgentsamPlan = {
  id: "basic" | "grow" | "advanced" | "global" | "plus";
  name: string;
  monthlyUsd: number;
  stripeProductId: string;
  stripePriceId: string;
  introCouponId: string;
  blurb: string;
};
export const AGENTSAM_PLANS: AgentsamPlan[] = [
  { id: "basic", name: "Basic", monthlyUsd: 29, stripeProductId: "prod_Vs7W5DbRiyrBa4", stripePriceId: "price_1UqNMvEyHG1Eu2alyQAfHdmL", introCouponId: "nJ1vlprs", blurb: "Full AgentSam for one person getting started." },
  { id: "grow", name: "Grow", monthlyUsd: 50, stripeProductId: "prod_Vs7cUwhTpcjMsg", stripePriceId: "price_1UqNN9EyHG1Eu2alb5MaaPeB", introCouponId: "bbE0DouS", blurb: "More room for daily work and customers." },
  { id: "advanced", name: "Advanced", monthlyUsd: 150, stripeProductId: "prod_Vs7cmEpaKVCdFD", stripePriceId: "price_1UqNOHEyHG1Eu2al17vBGPmS", introCouponId: "Ds9PEF29", blurb: "Heavy agent work, higher limits." },
  { id: "global", name: "Global", monthlyUsd: 299, stripeProductId: "prod_Vs7ex9KFdwsQlt", stripePriceId: "price_1UqNPkEyHG1Eu2alf3HWOuDh", introCouponId: "heZ4kNS4", blurb: "Teams and serious production use." },
  { id: "plus", name: "Plus", monthlyUsd: 1000, stripeProductId: "prod_Vs7fhmxUvPttIi", stripePriceId: "price_1UqNQ2EyHG1Eu2altc4uQcAS", introCouponId: "hJI19a03", blurb: "Maximum capacity and priority." },
];
export const AGENTSAM_TRIAL = { trialDays: 3, introMonthlyUsd: 1, introMonths: 3 } as const;
/** Token top-ups: license for additional AI usage, not stored value. Prices baseline. */
export const AGENTSAM_TOKEN_TOPUPS = [
  { id: "topup-8", usd: 8, label: "Starter top-up" },
  { id: "topup-20", usd: 20, label: "Standard top-up" },
  { id: "topup-40", usd: 40, label: "Power top-up" },
  { id: "topup-80", usd: 80, label: "Maximum top-up" },
] as const;
export const AI_USAGE_MARKUP_PERCENT = 10;
export const CHECKOUT_LIVE = false;
