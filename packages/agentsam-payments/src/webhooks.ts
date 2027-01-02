// Stripe webhook verification through the official SDK, over the exact raw body.
// The WebCrypto provider keeps it working in Workers as well as Node.
import Stripe from 'stripe';

export interface StripeEvent {
  id: string;
  type: string;
  /** Set only for events from a connected account. */
  account?: string;
  /** Stripe environment; managed billing routes require an exact match. */
  livemode?: boolean;
  data: { object: Record<string, any> };
}

type VerifyOptions = { toleranceSeconds?: number; now?: number };

/** The event, or null when the signature, age or shape is wrong. */
export async function verifyStripeEvent(
  rawBody: string,
  signatureHeader: string | null,
  secret: string,
  options: VerifyOptions = {},
): Promise<StripeEvent | null> {
  if (!(await verifyStripeSignature(rawBody, signatureHeader, secret, options))) return null;
  try {
    const event = JSON.parse(rawBody) as StripeEvent;
    return typeof event?.id === 'string' && typeof event.type === 'string' && event.data?.object ? event : null;
  } catch {
    return null;
  }
}

/** Signature and age check only. Stripe App requests use the same scheme as webhooks. */
export async function verifyStripeSignature(
  rawBody: string,
  signatureHeader: string | null,
  secret: string,
  options: VerifyOptions = {},
): Promise<boolean> {
  if (!secret || !signatureHeader) return false;
  try {
    return await Stripe.webhooks.signature!.verifyHeaderAsync(
      rawBody,
      signatureHeader,
      secret,
      options.toleranceSeconds ?? 300,
      Stripe.createSubtleCryptoProvider(),
      options.now === undefined ? undefined : options.now * 1000,
    );
  } catch {
    return false;
  }
}
