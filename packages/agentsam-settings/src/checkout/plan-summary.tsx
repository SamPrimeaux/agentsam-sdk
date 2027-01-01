import { AGENTSAM_TRIAL, AI_USAGE_MARKUP_PERCENT, type AgentsamPlan } from "../contracts/plans";

export function OrderSummary({ plan }: { plan: AgentsamPlan }) {
  const rows: [string, string][] = [
    [`First ${AGENTSAM_TRIAL.trialDays} days`, "Free"],
    [`Next ${AGENTSAM_TRIAL.introMonths} months`, `$${AGENTSAM_TRIAL.introMonthlyUsd}/month`],
    ["After that", `$${plan.monthlyUsd}/month`],
    ["Tax", "Calculated at payment"],
  ];
  return <aside aria-label="Order summary" className="h-fit rounded-2xl border border-border bg-card p-6 lg:sticky lg:top-8">
    <h2 className="text-sm font-semibold text-foreground">AgentSam {plan.name}</h2>
    <p className="mt-1 text-sm text-muted-foreground">{plan.blurb}</p>
    <dl className="mt-5 space-y-3 text-sm">
      {rows.map(([label, value]) => <div key={label} className="flex justify-between gap-4">
        <dt className="text-muted-foreground">{label}</dt><dd className="text-right text-foreground">{value}</dd>
      </div>)}
    </dl>
    <div className="mt-5 flex justify-between border-t border-border pt-4 text-base font-semibold text-foreground">
      <span>Due today</span><span>$0</span>
    </div>
    <p className="mt-3 text-xs leading-5 text-muted-foreground">AI usage is billed at provider cost plus {AI_USAGE_MARKUP_PERCENT}%.</p>
  </aside>;
}
