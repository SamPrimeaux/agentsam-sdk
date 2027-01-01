import Link from '@stripe/link-sdk';
import { CommerceError, LINK_SCOPES, type LinkGrant } from './oauth.js';
import { createLinkWallet, type SpendReceipt } from './wallet.js';

/** This interface is server-only. Persist the intent in the authorized run's
 * protected state; never reconstruct it from model text or a browser payload. */
export interface MachinePaymentIntent {
  readonly mode: 'test' | 'live';
  readonly url: string;
  readonly method: 'GET' | 'POST';
  readonly body?: string;
  readonly challenge: string;
  readonly networkId: string;
  readonly amount: number;
  readonly currency: string;
  readonly spend: SpendReceipt;
}
export interface MachinePaymentPolicy {
  mode: 'test' | 'live';
  /** Exact trusted seller endpoint URLs configured by the installation owner. No wildcards. */
  allowedEndpoints: readonly string[];
  /** Per-purchase limit in the selected currency, configured by the host. */
  maxAmount: number;
  currency: 'usd' | 'cad';
}
type MachineRequest = { url: string; method: 'GET' | 'POST'; body?: string };
function checkRequest(policy: MachinePaymentPolicy, request: MachineRequest) {
  let url: URL;
  try { url = new URL(request.url); } catch { throw new CommerceError('machine_endpoint_invalid'); }
  if (url.protocol !== 'https:' || url.username || url.password || url.hash || url.origin === 'https://api.link.com' ||
      !policy.allowedEndpoints.includes(url.href) || !['GET', 'POST'].includes(request.method) ||
      (request.body !== undefined && (request.method !== 'POST' || typeof request.body !== 'string' || request.body.length > 64_000))) {
    throw new CommerceError('machine_endpoint_not_allowed', 403);
  }
  return url.href;
}
function client(grant: LinkGrant, url: string, fetchImpl: typeof fetch) {
  if (!grant.scopes.includes(LINK_SCOPES.spend)) throw new CommerceError('link_consent_required', 403);
  return new Link({ accessToken: grant.access_token, fetch: async (input: RequestInfo | URL, init?: RequestInit) => {
    const target = new URL(typeof input === 'string' ? input : input instanceof URL ? input.href : input.url);
    if (target.origin !== 'https://api.link.com' && target.href !== url) throw new CommerceError('machine_endpoint_not_allowed', 403);
    // Disallow any credential forwarding via redirects. The model cannot supply headers.
    const headers = new Headers(init?.headers ?? (input instanceof Request ? input.headers : undefined));
    if (target.href === url && /^Bearer\s/i.test(headers.get('authorization') ?? '')) throw new CommerceError('machine_credential_forwarding_denied', 403);
    return fetchImpl(input, { ...init, redirect: 'error', signal: AbortSignal.timeout(15000) });
  } });
}
function verifyAmount(policy: MachinePaymentPolicy, amount: number, currency: string) {
  if (!Number.isSafeInteger(policy.maxAmount) || policy.maxAmount < 1 || !Number.isSafeInteger(amount) ||
      amount < 1 || amount > policy.maxAmount || currency !== policy.currency) throw new CommerceError('machine_spend_limit_exceeded', 403);
}
/** Probe the exact authorized endpoint without a payment credential; propose a
 * one-time SPT using the returned challenge. Never silently auto-approve. */
export async function prepareMachinePayment(grant: LinkGrant, policy: MachinePaymentPolicy, request: MachineRequest,
  purchase: { merchantName: string; description: string; idempotencyKey: string }, fetchImpl = fetch): Promise<MachinePaymentIntent> {
  const url = checkRequest(policy, request);
  const sdk = client(grant, url, fetchImpl);
  let decoded: Awaited<ReturnType<Link['mpp']['decode']>>;
  try { decoded = await sdk.mpp.decode({ url, method: request.method, ...(request.body === undefined ? {} : { body: request.body }),
    headers: request.body === undefined ? {} : { 'content-type': 'application/json' } }); }
  catch { throw new CommerceError('machine_challenge_unavailable', 502); }
  if (!decoded.payment_required || decoded.challenges.length !== 1 || decoded.challenges[0]?.intent !== 'charge' ||
      decoded.request.url !== url || decoded.request.method !== request.method || decoded.request.body !== request.body) throw new CommerceError('machine_challenge_invalid', 409);
  const challenge = decoded.challenges[0];
  const amount = Number(challenge.request_json.amount), currency = String(challenge.request_json.currency).toLowerCase();
  verifyAmount(policy, amount, currency);
  const wallet = createLinkWallet(grant, { mode: policy.mode, fetchImpl });
  const spend = await wallet.proposeSpend({ ...purchase, amount, currency, merchantUrl: url, networkId: challenge.network_id });
  return { mode: policy.mode, url, method: request.method, body: request.body, challenge: decoded.www_authenticate,
    networkId: challenge.network_id, amount, currency, spend };
}
/** Called by a trusted executor after authenticating the customer/run and
 * loading the original immutable intent. SDK compares challenge terms and
 * spend request, checks approval, and sends the SPT directly to the seller.
 * Return only transport outcome; provider status remains settlement authority. */
export async function completeMachinePayment(grant: LinkGrant, policy: MachinePaymentPolicy, intent: MachinePaymentIntent, fetchImpl = fetch) {
  if (intent.mode !== policy.mode) throw new CommerceError('machine_mode_mismatch', 409);
  const url = checkRequest(policy, intent);
  verifyAmount(policy, intent.amount, intent.currency);
  if (!intent.challenge || !intent.networkId || !intent.spend?.id) throw new CommerceError('machine_intent_invalid');
  const sdk = client(grant, url, fetchImpl);
  const current = await createLinkWallet(grant, { mode: policy.mode, fetchImpl }).getSpend(intent.spend.id);
  if (current.amount !== intent.amount || current.currency !== intent.currency) throw new CommerceError('machine_approval_required', 409);
  if (current.status === 'succeeded') return { spendId: intent.spend.id, httpStatus: null, status: 'already_settled' as const };
  if (current.status !== 'approved') throw new CommerceError('machine_approval_required', 409);
  try {
    const result = await sdk.mpp.pay({ url, method: intent.method, ...(intent.body === undefined ? {} : { body: intent.body }),
      headers: intent.body === undefined ? {} : { 'content-type': 'application/json' } },
      { spendRequestId: intent.spend.id, approvedChallenge: intent.challenge });
    // Seller response may contain arbitrary content or echo credentials.
    return { spendId: intent.spend.id, httpStatus: result.status, status: 'transport_response_unverified' as const };
  } catch { throw new CommerceError('machine_payment_outcome_unknown', 502); }
}
