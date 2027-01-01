import {
  PaymentError,
  type Customer,
  type Dispute,
  type DisputeDetail,
  type DisputeEvidence,
  EVIDENCE_FIELDS,
  type ListQuery,
  type Page,
  type Payment,
  type PaymentProvider,
  type PaymentStatus,
  type Payout,
} from '../types.js';
import { canRespond, checkEvidence } from './evidence-checks.js';
import { checkRefund } from './refund-checks.js';

// The slice of the official `stripe` client this adapter uses. Pass a real
// `new Stripe(...)` instance: a secret or restricted key on a server, or the
// Dashboard session inside a Stripe App. This package never holds a key.
type Params = Record<string, unknown>;
type List = PromiseLike<{ data: any[]; has_more: boolean }>;
export interface StripeClient {
  charges: { list(params: any): List; retrieve(id: string): PromiseLike<any> };
  customers: { list(params: any): List; retrieve(id: string): PromiseLike<any> };
  disputes: { list(params: any): List; retrieve(id: string): PromiseLike<any>; update(id: string, params: any): PromiseLike<any> };
  payouts: { list(params: any): List };
  balance: { retrieve(): PromiseLike<{ available: any[]; pending: any[] }> };
  refunds: { create(params: any, options: any): PromiseLike<any> };
}

const idOf = (value: any): string | null => (typeof value === 'string' ? value : (value?.id ?? null));

function params(query: ListQuery = {}): Params {
  const limit = Math.min(100, Math.max(1, Math.trunc(query.limit ?? 25)));
  return {
    limit,
    ...(query.cursor ? { starting_after: query.cursor } : {}),
    ...(query.customerId ? { customer: query.customerId } : {}),
  };
}

async function page<T extends { id: string }>(list: List, map: (row: any) => T): Promise<Page<T>> {
  const result = await list;
  const items = result.data.map(map);
  return { items, nextCursor: result.has_more ? (items.at(-1)?.id ?? null) : null };
}

function paymentStatus(charge: any): PaymentStatus {
  if (charge.status === 'failed') return 'failed';
  if (charge.status === 'pending' || !charge.captured) return 'pending';
  if (charge.disputed) return 'disputed';
  if (charge.refunded) return 'refunded';
  return charge.amount_refunded > 0 ? 'partially_refunded' : 'succeeded';
}

function payment(c: any): Payment {
  const card = c.payment_method_details?.card;
  return {
    id: c.id,
    // A partial capture can only ever refund what was captured.
    amount: c.captured ? (c.amount_captured ?? c.amount) : c.amount,
    amountRefunded: c.amount_refunded ?? 0,
    currency: c.currency,
    status: paymentStatus(c),
    captured: Boolean(c.captured),
    created: c.created,
    customerId: idOf(c.customer),
    customerName: c.billing_details?.name ?? null,
    customerEmail: c.billing_details?.email ?? null,
    description: c.description ?? null,
    card: card ? { brand: card.brand ?? 'card', last4: card.last4 ?? '' } : null,
    failureMessage: c.failure_message ?? null,
  };
}

const customer = (c: any): Customer => ({ id: c.id, name: c.name ?? null, email: c.email ?? null, created: c.created });

const dispute = (d: any): Dispute => ({
  id: d.id,
  paymentId: idOf(d.charge) ?? '',
  amount: d.amount,
  currency: d.currency,
  reason: d.reason,
  status: d.status,
  created: d.created,
  evidenceDueBy: d.evidence_details?.due_by ?? null,
});

const disputeDetail = (d: any): DisputeDetail => {
  const evidence: DisputeEvidence = {};
  for (const field of EVIDENCE_FIELDS) if (typeof d.evidence?.[field] === 'string') evidence[field] = d.evidence[field];
  const base = dispute(d);
  return {
    ...base,
    evidence,
    submissionCount: d.evidence_details?.submission_count ?? 0,
    canRespond: canRespond(base.status, base.evidenceDueBy),
  };
};

const payout = (p: any): Payout => ({ id: p.id, amount: p.amount, currency: p.currency, status: p.status, arrivalDate: p.arrival_date });

export function createStripeProvider(client: StripeClient): PaymentProvider {
  const getPayment = async (id: string) => payment(await client.charges.retrieve(id));
  return {
    id: 'stripe',
    listPayments: (query) => page(client.charges.list(params(query)), payment),
    getPayment,
    async refund(request) {
      // Read the current charge so a stale screen cannot over-refund.
      // The idempotency key makes a retried request return the first refund.
      const current = await getPayment(request.paymentId);
      const amount = checkRefund(current, request);
      const result = await client.refunds.create(
        { charge: request.paymentId, amount, ...(request.reason ? { reason: request.reason } : {}) },
        { idempotencyKey: request.idempotencyKey },
      );
      return { id: result.id, paymentId: request.paymentId, amount: result.amount, currency: result.currency, status: result.status ?? 'pending' };
    },
    listCustomers: (query) => page(client.customers.list(params({ ...query, customerId: undefined })), customer),
    async getCustomer(id) {
      const found = await client.customers.retrieve(id);
      if (found?.deleted) throw new PaymentError('not_found', 'This customer was deleted.');
      return customer(found);
    },
    listDisputes: (query) => page(client.disputes.list(params({ ...query, customerId: undefined })), dispute),
    getDispute: async (id) => disputeDetail(await client.disputes.retrieve(id)),
    async saveDisputeEvidence(id, evidence, { submit }) {
      // Read first: a dispute that was answered elsewhere must not be answered twice.
      const current = disputeDetail(await client.disputes.retrieve(id));
      const clean = checkEvidence(current, evidence, submit);
      return disputeDetail(await client.disputes.update(id, { evidence: clean, submit }));
    },
    listPayouts: (query) => page(client.payouts.list(params({ ...query, customerId: undefined })), payout),
    async getBalance() {
      const balance = await client.balance.retrieve();
      const money = (row: any) => ({ amount: row.amount, currency: row.currency });
      return { available: balance.available.map(money), pending: balance.pending.map(money) };
    },
  };
}
