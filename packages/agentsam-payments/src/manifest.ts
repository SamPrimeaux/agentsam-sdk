// AgentSam's Stripe plugin definition. No Stripe endorsement implied.
export const STRIPE_PLUGIN_MANIFEST = Object.freeze({
  pluginKey: 'stripe',
  displayName: 'Stripe',
  capabilities: Object.freeze(['payments.charges', 'payments.refunds', 'payments.customers', 'payments.disputes', 'payments.payouts', 'payments.balance'] as const),
});
