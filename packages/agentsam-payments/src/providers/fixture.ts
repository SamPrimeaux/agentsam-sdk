import {
  PaymentError,
  type Customer,
  type Dispute,
  type DisputeDetail,
  type DisputeEvidence,
  type ListQuery,
  type Page,
  type Payment,
  type PaymentProvider,
  type PaymentStatus,
  type Payout,
  type Refund,
} from '../types.js';
import { canRespond, checkEvidence } from './evidence-checks.js';
import { checkRefund } from './refund-checks.js';

// Invented sample data (example.com only) so the UI works without any keys.
const DAY = 86_400;
const NAMES = ['Avery Brooks', 'Jordan Reyes', 'Riley Chen', 'Morgan Ellis', 'Casey Okafor', 'Quinn Marsh', 'Rowan Patel', 'Skyler Dunn'];
const ITEMS = ['Heavyweight hoodie', 'Logo tee', 'Annual membership', 'Credit top-up', 'Sticker pack', 'Canvas tote'];
const AMOUNTS = [6800, 3200, 12000, 2000, 900, 2800, 4500, 8000];

function paginate<T extends { id: string }>(rows: T[], query: ListQuery = {}): Page<T> {
  const start = query.cursor ? rows.findIndex((row) => row.id === query.cursor) + 1 : 0;
  const items = rows.slice(start, start + (query.limit ?? 25));
  return { items, nextCursor: start + items.length < rows.length ? (items.at(-1)?.id ?? null) : null };
}

export function createFixtureProvider(now: number = Math.floor(Date.now() / 1000)): PaymentProvider {
  const customers: Customer[] = NAMES.map((name, i) => ({
    id: `cus_sample_${i + 1}`,
    name,
    email: `${name.split(' ')[0]!.toLowerCase()}@example.com`,
    created: now - (90 + i * 11) * DAY,
  }));

  const payments: Payment[] = Array.from({ length: 64 }, (_, i) => {
    const customer = customers[(i * 3) % customers.length]!;
    const amount = AMOUNTS[(i * 5) % AMOUNTS.length]!;
    const status: PaymentStatus = i % 17 === 5 ? 'failed' : i % 23 === 9 ? 'disputed' : i % 13 === 4 ? 'refunded' : i % 11 === 6 ? 'partially_refunded' : 'succeeded';
    return {
      id: `ch_sample_${String(i + 1).padStart(3, '0')}`,
      amount,
      amountRefunded: status === 'refunded' ? amount : status === 'partially_refunded' ? Math.floor(amount / 4) : 0,
      currency: 'usd',
      status,
      captured: status !== 'failed',
      created: now - Math.floor(i * 0.45 * DAY) - 3600,
      customerId: customer.id,
      customerName: customer.name,
      customerEmail: customer.email,
      description: ITEMS[(i * 7) % ITEMS.length]!,
      card: { brand: i % 3 === 0 ? 'mastercard' : 'visa', last4: i % 3 === 0 ? '4444' : '4242' },
      failureMessage: status === 'failed' ? 'The card was declined.' : null,
    };
  });

  const disputes: Dispute[] = payments
    .filter((p) => p.status === 'disputed')
    .map((p, i) => ({
      id: `dp_sample_${i + 1}`,
      paymentId: p.id,
      amount: p.amount,
      currency: p.currency,
      reason: i % 2 ? 'product_not_received' : 'fraudulent',
      status: i === 0 ? 'needs_response' : 'under_review',
      created: p.created + 2 * DAY,
      evidenceDueBy: i === 0 ? now + 6 * DAY : null,
    }));

  const payouts: Payout[] = Array.from({ length: 8 }, (_, i) => ({
    id: `po_sample_${i + 1}`,
    amount: 41_250 + ((i * 7919) % 20_000),
    currency: 'usd',
    status: i === 0 ? 'in_transit' : 'paid',
    arrivalDate: now + DAY - i * 7 * DAY,
  }));

  const applied = new Map<string, Refund>();

  const find = <T extends { id: string }>(rows: T[], id: string): T => {
    const row = rows.find((r) => r.id === id);
    if (!row) throw new PaymentError('not_found', 'That record does not exist.');
    return row;
  };

  const evidenceById = new Map<string, { evidence: DisputeEvidence; submissionCount: number }>();
  const disputeDetail = (id: string): DisputeDetail => {
    const row = find(disputes, id);
    const saved = evidenceById.get(id) ?? { evidence: {}, submissionCount: 0 };
    return { ...row, evidence: { ...saved.evidence }, submissionCount: saved.submissionCount, canRespond: canRespond(row.status, row.evidenceDueBy, now) };
  };

  return {
    id: 'sample',
    async listPayments(query) {
      const rows = query?.customerId ? payments.filter((p) => p.customerId === query.customerId) : payments;
      const page = paginate(rows, query);
      return { ...page, items: page.items.map((p) => ({ ...p })) };
    },
    getPayment: async (id) => ({ ...find(payments, id) }),
    async refund(request) {
      const previous = applied.get(request.idempotencyKey);
      if (previous) return previous;
      const payment = find(payments, request.paymentId);
      const amount = checkRefund(payment, request);
      payment.amountRefunded += amount;
      payment.status = payment.amountRefunded === payment.amount ? 'refunded' : 'partially_refunded';
      const refund = { id: `re_sample_${applied.size + 1}`, paymentId: payment.id, amount, currency: payment.currency, status: 'succeeded' };
      applied.set(request.idempotencyKey, refund);
      return refund;
    },
    listCustomers: async (query) => paginate(customers, query),
    getCustomer: async (id) => find(customers, id),
    listDisputes: async (query) => paginate(disputes, query),
    getDispute: async (id) => disputeDetail(id),
    async saveDisputeEvidence(id, evidence, { submit }) {
      const current = disputeDetail(id);
      const clean = checkEvidence(current, evidence, submit);
      evidenceById.set(id, { evidence: { ...current.evidence, ...clean }, submissionCount: current.submissionCount + (submit ? 1 : 0) });
      if (submit) find(disputes, id).status = 'under_review';
      return disputeDetail(id);
    },
    listPayouts: async (query) => paginate(payouts, query),
    getBalance: async () => ({ available: [{ amount: 184_220, currency: 'usd' }], pending: [{ amount: 36_400, currency: 'usd' }] }),
  };
}
