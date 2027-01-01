import Stripe from 'stripe';
import { createHttpClient, STRIPE_API_KEY } from '@stripe/ui-extension-sdk/http_client';
import type { ExtensionContextValue } from '@stripe/ui-extension-sdk/context';
import { createFixtureProvider, createStripeProvider, type PaymentProvider } from '@inneranimalmedia/agentsam-payments';

export interface Source {
  provider: PaymentProvider;
  isSample: boolean;
  /** True only when a confirmed action would move real money. */
  movesMoney: boolean;
}

let sample: PaymentProvider | undefined;
let live: PaymentProvider | undefined;

/** The manifest's DATA_SOURCE constant is the only switch. */
export function getSource(context: ExtensionContextValue): Source {
  const constants = context.environment.constants as { DATA_SOURCE?: string } | undefined;
  if (constants?.DATA_SOURCE !== 'live') {
    sample ??= createFixtureProvider();
    return { provider: sample, isSample: true, movesMoney: false };
  }
  // STRIPE_API_KEY is a placeholder; the Dashboard session authorizes the call.
  // The SDK types the HTTP method more narrowly than stripe-node does; the client is the documented one.
  live ??= createStripeProvider(new Stripe(STRIPE_API_KEY, { httpClient: createHttpClient() as unknown as Stripe.HttpClient }));
  return { provider: live, isSample: false, movesMoney: context.environment.mode === 'live' };
}
