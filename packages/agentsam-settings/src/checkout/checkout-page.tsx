import { useState, type ReactNode } from "react";
import { AGENTSAM_PLANS, CHECKOUT_LIVE, type AgentsamPlan } from "../contracts/plans";
import { OrderSummary } from "./plan-summary";

export type CheckoutAccount = { email: string | null };

export type CheckoutPageProps = {
  planId: string;
  onPlanChange: (planId: string) => void;
  /** null = signed out. */
  account: CheckoutAccount | null;
  signUpHref: string;
  signInHref: string;
  pricingHref: string;
  /** Provider-hosted payment fields. Card data never passes through this package. */
  payment?: ReactNode;
  onSubmit?: (plan: AgentsamPlan) => Promise<void>;
};

const card = "rounded-2xl border border-border bg-card p-6";

export function CheckoutPage({ planId, onPlanChange, account, signUpHref, signInHref, pricingHref, payment, onSubmit }: CheckoutPageProps) {
  const plan = AGENTSAM_PLANS.find(item => item.id === planId) ?? AGENTSAM_PLANS[0];
  const [notice, setNotice] = useState("");
  const [busy, setBusy] = useState(false);
  const live = CHECKOUT_LIVE && Boolean(payment && onSubmit);

  async function submit() {
    if (!live || !onSubmit) { setNotice("Payments aren't open yet. You have not been charged."); return; }
    setBusy(true); setNotice("");
    try { await onSubmit(plan); }
    catch { setNotice("We couldn't complete that. Check your billing history before trying again."); }
    finally { setBusy(false); }
  }

  return <div className="h-dvh overflow-y-auto bg-background text-foreground">
    <main className="mx-auto max-w-5xl px-5 py-8 sm:py-12">
      <a href={pricingHref} className="text-sm text-muted-foreground underline-offset-4 hover:underline">← All plans</a>
      <h1 className="mt-4 text-2xl font-semibold tracking-tight sm:text-3xl">Start your free trial</h1>
      <div className="mt-8 grid gap-6 lg:grid-cols-[minmax(0,1fr)_22rem]">
        <div className="space-y-4">
          <fieldset className={card}>
            <legend className="sr-only">Plan</legend>
            <p aria-hidden className="text-sm font-semibold">Plan</p>
            <div className="mt-3 divide-y divide-border">
              {AGENTSAM_PLANS.map(item => <label key={item.id} className="flex min-h-11 cursor-pointer items-center gap-3 py-2 text-sm">
                <input type="radio" name="plan" checked={plan.id === item.id} onChange={() => { setNotice(""); onPlanChange(item.id); }} />
                <span className="flex-1">{item.name}</span>
                <span className="text-muted-foreground">${item.monthlyUsd}/month</span>
              </label>)}
            </div>
          </fieldset>
          <section className={card} aria-label="Account">
            <h2 className="text-sm font-semibold">Account</h2>
            {account ? <p className="mt-2 text-sm text-muted-foreground">{account.email ?? "Signed in"}</p> : <>
              <p className="mt-2 text-sm text-muted-foreground">Create an account to continue. Your plan choice comes with you.</p>
              <a href={signUpHref} className="mt-4 flex min-h-11 items-center justify-center rounded-full bg-foreground px-4 text-sm font-medium text-background">Create account</a>
              <p className="mt-3 text-center text-sm text-muted-foreground">Already have one? <a href={signInHref} className="text-foreground underline underline-offset-4">Sign in</a></p>
            </>}
          </section>
          {account && <section className={card} aria-label="Payment">
            <h2 className="text-sm font-semibold">Payment</h2>
            {payment}
            <button type="button" onClick={() => void submit()} disabled={busy}
              className="mt-4 min-h-11 w-full rounded-full bg-foreground px-4 text-sm font-medium text-background disabled:opacity-60">
              {busy ? "Starting…" : "Start free trial"}
            </button>
            {notice && <p role="status" className="mt-3 text-sm text-muted-foreground">{notice}</p>}
          </section>}
        </div>
        <OrderSummary plan={plan} />
      </div>
    </main>
  </div>;
}
