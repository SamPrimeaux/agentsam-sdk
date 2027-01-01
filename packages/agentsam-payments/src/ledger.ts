import { PaymentError } from './types.js';

/** The part of a Cloudflare D1 database this module uses. */
export interface Database {
  prepare(sql: string): {
    bind(...values: unknown[]): {
      run(): Promise<{ meta: { changes: number } }>;
      first<T = Record<string, unknown>>(): Promise<T | null>;
    };
  };
}

function positiveInteger(value: number): void {
  if (!Number.isSafeInteger(value) || value <= 0) throw new PaymentError('invalid_request', 'Credit amounts are positive whole cents.');
}

export function createCreditLedger(db: Database) {
  const balance = async (accountId: string): Promise<number> => {
    const row = await db
      .prepare('SELECT COALESCE(SUM(amount_cents), 0) AS total FROM agentsam_credit_ledger WHERE account_id = ?')
      .bind(accountId)
      .first<{ total: number }>();
    return row?.total ?? 0;
  };

  const purchased = async (paymentId: string) =>
    db
      .prepare("SELECT account_id, amount_cents FROM agentsam_credit_ledger WHERE kind = 'purchase' AND ref = ?")
      .bind(paymentId)
      .first<{ account_id: string; amount_cents: number }>();

  return {
    balance,
    purchased,

    /** A dispute holds whatever of the purchase has not already been refunded. */
    async reverseDispute(paymentId: string, disputeId: string): Promise<boolean> {
      const result = await db
        .prepare(
          `INSERT OR IGNORE INTO agentsam_credit_ledger (account_id, kind, ref, payment_id, amount_cents)
           SELECT account_id, 'reversal', 'dispute:' || ?2, ?1, -left_over FROM (
             SELECT p.account_id,
                    p.amount_cents + COALESCE((SELECT SUM(amount_cents) FROM agentsam_credit_ledger WHERE kind = 'reversal' AND payment_id = ?1), 0) AS left_over
             FROM agentsam_credit_ledger p WHERE p.kind = 'purchase' AND p.ref = ?1
           ) WHERE left_over > 0`,
        )
        .bind(paymentId, disputeId)
        .run();
      return result.meta.changes === 1;
    },

    /** A dispute decided for the seller gives back exactly what it held. */
    async restoreDispute(disputeId: string): Promise<boolean> {
      const result = await db
        .prepare(
          `INSERT OR IGNORE INTO agentsam_credit_ledger (account_id, kind, ref, payment_id, amount_cents)
           SELECT account_id, 'reversal', 'dispute_won:' || ?1, payment_id, -amount_cents
           FROM agentsam_credit_ledger WHERE kind = 'reversal' AND ref = 'dispute:' || ?1`,
        )
        .bind(disputeId)
        .run();
      return result.meta.changes === 1;
    },

    /**
     * Give back the unused part of a reservation made with `spend`. Bounded by
     * what that reservation actually took, and applied at most once.
     */
    async settle(ref: string, usedCents: number): Promise<boolean> {
      if (!Number.isSafeInteger(usedCents) || usedCents < 0) throw new PaymentError('invalid_request', 'Used credits are whole cents.');
      const result = await db
        .prepare(
          `INSERT OR IGNORE INTO agentsam_credit_ledger (account_id, kind, ref, amount_cents)
           SELECT account_id, 'usage', ref || ':settle', -amount_cents - CAST(?2 AS INTEGER)
           FROM agentsam_credit_ledger WHERE kind = 'usage' AND ref = ?1 AND -amount_cents > CAST(?2 AS INTEGER)`,
        )
        .bind(ref, usedCents)
        .run();
      return result.meta.changes === 1;
    },

    /** One grant per payment, however many events or retries announce it. */
    async grantPurchase(accountId: string, paymentId: string, cents: number): Promise<boolean> {
      positiveInteger(cents);
      const result = await db
        .prepare("INSERT OR IGNORE INTO agentsam_credit_ledger (account_id, kind, ref, payment_id, amount_cents) VALUES (?, 'purchase', ?, ?, ?)")
        .bind(accountId, paymentId, paymentId, cents)
        .run();
      return result.meta.changes === 1;
    },

    /**
     * Take credits back in proportion to what was refunded. `refunded` is the
     * running total on the charge, so repeats and out-of-order events converge.
     * A single statement, so concurrent deliveries cannot reverse twice.
     */
    async reverseRefund(paymentId: string, refunded: number, charged: number): Promise<boolean> {
      positiveInteger(refunded);
      positiveInteger(charged);
      const result = await db
        .prepare(
          `INSERT OR IGNORE INTO agentsam_credit_ledger (account_id, kind, ref, payment_id, amount_cents)
           SELECT account_id, 'reversal', ?1 || ':' || ?2, ?1, -owed FROM (
             SELECT p.account_id,
                    (p.amount_cents * MIN(CAST(?2 AS INTEGER), CAST(?3 AS INTEGER))) / CAST(?3 AS INTEGER)
                    + COALESCE((SELECT SUM(amount_cents) FROM agentsam_credit_ledger WHERE kind = 'reversal' AND payment_id = ?1), 0) AS owed
             FROM agentsam_credit_ledger p WHERE p.kind = 'purchase' AND p.ref = ?1
           ) WHERE owed > 0`,
        )
        .bind(paymentId, refunded, charged)
        .run();
      return result.meta.changes === 1;
    },

    /** Spend only if the balance covers it; check and write are one statement. */
    async spend(accountId: string, ref: string, cents: number): Promise<'spent' | 'duplicate' | 'insufficient'> {
      positiveInteger(cents);
      const result = await db
        .prepare(
          `INSERT OR IGNORE INTO agentsam_credit_ledger (account_id, kind, ref, amount_cents)
           SELECT ?1, 'usage', ?2, -CAST(?3 AS INTEGER)
           WHERE (SELECT COALESCE(SUM(amount_cents), 0) FROM agentsam_credit_ledger WHERE account_id = ?1) >= CAST(?3 AS INTEGER)`,
        )
        .bind(accountId, ref, cents)
        .run();
      if (result.meta.changes === 1) return 'spent';
      const existing = await db.prepare("SELECT 1 AS found FROM agentsam_credit_ledger WHERE kind = 'usage' AND ref = ?").bind(ref).first();
      return existing ? 'duplicate' : 'insufficient';
    },
  };
}
