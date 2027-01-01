import { AGENTSAM_PLANS, AGENTSAM_TRIAL } from "../contracts/plans";

export function PricingPage({ checkoutHref }: { checkoutHref: (planId: string) => string }) {
  return <div className="h-dvh overflow-y-auto bg-background text-foreground">
    <main className="mx-auto max-w-6xl px-5 py-12 sm:py-16">
      <header className="mx-auto max-w-2xl text-center">
        <h1 className="text-3xl font-semibold tracking-tight sm:text-4xl">Choose your AgentSam plan</h1>
        <p className="mt-3 text-sm text-muted-foreground">
          {AGENTSAM_TRIAL.trialDays} days free, then ${AGENTSAM_TRIAL.introMonthlyUsd}/month for {AGENTSAM_TRIAL.introMonths} months.
        </p>
      </header>
      <ul className="mt-10 grid gap-4 sm:grid-cols-2 lg:grid-cols-5">
        {AGENTSAM_PLANS.map(plan => <li key={plan.id} className="flex flex-col rounded-2xl border border-border bg-card p-5">
          <h2 className="text-sm font-semibold">{plan.name}</h2>
          <p className="mt-3 text-3xl font-semibold">${plan.monthlyUsd}<span className="text-sm font-normal text-muted-foreground">/month</span></p>
          <p className="mt-3 flex-1 text-sm leading-6 text-muted-foreground">{plan.blurb}</p>
          <a href={checkoutHref(plan.id)} className="mt-6 flex min-h-11 items-center justify-center rounded-full bg-foreground px-4 text-sm font-medium text-background">
            Choose {plan.name}
          </a>
        </li>)}
      </ul>
    </main>
  </div>;
}
