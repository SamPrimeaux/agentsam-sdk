/** The official Stripe SDK, configured for Workers. */
import Stripe from 'stripe';

export function createStripe(key, fetchImpl = fetch) {
  return new Stripe(key, {
    httpClient: Stripe.createFetchHttpClient(fetchImpl),
    // Retries reuse one idempotency key, so a repeated POST cannot act twice.
    maxNetworkRetries: 2,
    timeout: 15_000,
    telemetry: false,
    appInfo: { name: 'AgentSam', url: 'https://agentsam.inneranimalmedia.com' },
  });
}

/** What is safe to log: enough to find the request in Stripe, no message or payload. */
export const stripeFailure = error => ({
  type: String(error?.type || 'Error'),
  code: String(error?.code || '').slice(0, 80) || null,
  status: error?.statusCode ?? null,
  request_id: String(error?.requestId || '') || null,
});
