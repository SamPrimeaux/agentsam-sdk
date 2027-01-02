import type Stripe from 'stripe';

/** Provider-only operations. Host supplies an already-authorized Stripe client;
 * this package owns no tenant selection, ambient key, Vault, or database. */
export type StripeWebhookClient = Pick<Stripe, 'accounts' | 'webhookEndpoints'>;
export const stripeKeyMode = (key: unknown): boolean | null =>
  typeof key === 'string' && /^(?:sk|rk)_live_/.test(key) ? true
    : typeof key === 'string' && /^(?:sk|rk)_test_/.test(key) ? false : null;
export const validStripeSigningSecret = (value: unknown): value is string =>
  typeof value === 'string' && /^whsec_[A-Za-z0-9]{16,256}$/.test(value);
export const validStripeEndpointId = (value: unknown): value is string =>
  typeof value === 'string' && /^we_[A-Za-z0-9]{1,100}$/.test(value);

export async function stripeWebhookAccount(client: StripeWebhookClient): Promise<string> {
  const account = await client.accounts.retrieve(null);
  if (!/^acct_[A-Za-z0-9]+$/.test(account?.id || '')) throw new Error('stripe_account_unverified');
  return account.id;
}

type Endpoint = Pick<Stripe.WebhookEndpoint, 'id' | 'url' | 'livemode' | 'enabled_events' | 'status'>;
export function stripeEndpointMatches(endpoint: Endpoint | null | undefined, expected: {
  url: string; events: readonly string[]; livemode: boolean; exactEvents?: boolean;
}): boolean {
  if (!endpoint || !validStripeEndpointId(endpoint.id) || endpoint.livemode !== expected.livemode) return false;
  let actual: URL, url: URL;
  try { actual = new URL(endpoint.url); url = new URL(expected.url); } catch { return false; }
  if (actual.protocol !== 'https:' || actual.username || actual.password || actual.hash || actual.href !== url.href) return false;
  if (!Array.isArray(endpoint.enabled_events)) return false;
  const got = new Set<string>(endpoint.enabled_events);
  return expected.exactEvents === false
    ? expected.events.every(event => got.has(event) || got.has('*'))
    : got.size === new Set(expected.events).size && expected.events.every(event => got.has(event));
}

export async function createStripeManagedEndpoint(client: StripeWebhookClient, input: {
  url: string; events: readonly string[]; livemode: boolean; operationId: string;
  description: string; idempotencyKey: string;
}): Promise<Stripe.WebhookEndpoint & { secret: string }> {
  const created = await client.webhookEndpoints.create({
    url: input.url, enabled_events: [...input.events] as Stripe.WebhookEndpointCreateParams.EnabledEvent[],
    connect: false, description: input.description, metadata: { agentsam_rotation: input.operationId },
  }, { idempotencyKey: input.idempotencyKey });
  if (!stripeEndpointMatches(created, { url: input.url, events: input.events, livemode: input.livemode })
    || created.status !== 'enabled' || !validStripeSigningSecret(created.secret)) {
    throw new Error('stripe_replacement_not_proven');
  }
  return created as Stripe.WebhookEndpoint & { secret: string };
}

/** Never delete an endpoint on a cutover. A disabled endpoint is retained for recovery. */
export async function setStripeEndpointDisabled(client: StripeWebhookClient, endpoint: Endpoint, disabled: boolean, idempotencyKey: string): Promise<void> {
  const desired = disabled ? 'disabled' : 'enabled';
  if (endpoint.status === desired) return;
  const updated = await client.webhookEndpoints.update(endpoint.id, { disabled }, { idempotencyKey });
  if (updated.id !== endpoint.id || updated.status !== desired) throw new Error('stripe_endpoint_status_not_proven');
}
