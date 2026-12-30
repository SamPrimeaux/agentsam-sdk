import assert from "node:assert/strict";
import test from "node:test";
import { AGENTSAM_PLANS, AGENTSAM_TRIAL, CHECKOUT_LIVE } from "../src/contracts/plans.ts";

test("plan catalog aligns to live Stripe baseline", () => {
  assert.deepEqual(AGENTSAM_PLANS.map(p => p.monthlyUsd), [29, 50, 150, 299, 1000]);
  assert.ok(AGENTSAM_PLANS.every(p => p.stripePriceId.startsWith("price_") && p.introCouponId));
  assert.deepEqual({ ...AGENTSAM_TRIAL }, { trialDays: 3, introMonthlyUsd: 1, introMonths: 3 });
  assert.equal(CHECKOUT_LIVE, false);
});
