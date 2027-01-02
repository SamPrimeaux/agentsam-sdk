// Stripe webhook signature check over the exact raw body, using WebCrypto so it
// runs unchanged in Workers and Node.
const encoder = new TextEncoder();

function safeEqual(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

export interface StripeEvent {
  id: string;
  type: string;
  /** Set only for events from a connected account. */
  account?: string;
  livemode?: boolean;
  created?: number;
  data: { object: Record<string, any> };
}

/** Signature and age check only. Stripe App requests use the same scheme as webhooks. */
export async function verifyStripeSignature(
  rawBody: string,
  signatureHeader: string | null,
  secret: string,
  options: { toleranceSeconds?: number; now?: number } = {},
): Promise<boolean> {
  if (!secret || !signatureHeader) return false;
  let timestamp = '';
  const signatures: string[] = [];
  for (const part of signatureHeader.split(',')) {
    const [key, value = ''] = part.trim().split('=');
    if (key === 't') timestamp = value;
    if (key === 'v1') signatures.push(value);
  }
  const now = options.now ?? Math.floor(Date.now() / 1000);
  if (!/^\d+$/.test(timestamp) || Math.abs(now - Number(timestamp)) > (options.toleranceSeconds ?? 300)) return false;
  const key = await crypto.subtle.importKey('raw', encoder.encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  const mac = await crypto.subtle.sign('HMAC', key, encoder.encode(`${timestamp}.${rawBody}`));
  const expected = [...new Uint8Array(mac)].map((b) => b.toString(16).padStart(2, '0')).join('');
  return signatures.some((s) => safeEqual(s, expected));
}

export async function verifyStripeEvent(
  rawBody: string,
  signatureHeader: string | null,
  secret: string,
  options: { toleranceSeconds?: number; now?: number } = {},
): Promise<StripeEvent | null> {
  if (!(await verifyStripeSignature(rawBody, signatureHeader, secret, options))) return null;
  try {
    const event = JSON.parse(rawBody) as StripeEvent;
    return typeof event?.id === 'string' && typeof event.type === 'string' && event.data?.object ? event : null;
  } catch {
    return null;
  }
}
