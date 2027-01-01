import type { Payment } from '@inneranimalmedia/agentsam-payments';

/** Totals cover one currency (the latest payment's) and are never mixed. */
export function summarize(payments: Payment[]) {
  const currency = payments[0]?.currency ?? 'usd';
  const rows = payments.filter((p) => p.currency === currency);
  const collected = rows.filter((p) => p.captured && p.status !== 'failed' && p.status !== 'pending');
  const finished = rows.filter((p) => p.status !== 'pending');
  const days = new Map<number, number>();
  for (const p of collected) {
    const day = new Date(p.created * 1000).setHours(0, 0, 0, 0);
    days.set(day, (days.get(day) ?? 0) + p.amount);
  }
  return {
    currency,
    gross: collected.reduce((sum, p) => sum + p.amount, 0),
    refunded: rows.reduce((sum, p) => sum + p.amountRefunded, 0),
    successRate: finished.length ? Math.round((100 * finished.filter((p) => p.status !== 'failed').length) / finished.length) : null,
    days: [...days].sort((a, b) => a[0] - b[0]).map(([date, amount]) => ({ date, amount })),
  };
}
