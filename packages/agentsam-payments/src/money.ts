import { PaymentError } from './types.js';

// Currencies whose smallest unit is the whole unit, and those with three decimals.
const ZERO = new Set(['bif', 'clp', 'djf', 'gnf', 'jpy', 'kmf', 'krw', 'mga', 'pyg', 'rwf', 'ugx', 'vnd', 'vuv', 'xaf', 'xof', 'xpf']);
const THREE = new Set(['bhd', 'jod', 'kwd', 'omr', 'tnd']);

export function currencyDecimals(currency: string): number {
  const code = currency.toLowerCase();
  return ZERO.has(code) ? 0 : THREE.has(code) ? 3 : 2;
}

export function formatMoney(amount: number, currency: string): string {
  const digits = currencyDecimals(currency);
  const sign = amount < 0 ? '-' : '';
  const value = Math.abs(amount).toString().padStart(digits + 1, '0');
  const whole = value.slice(0, value.length - digits).replace(/\B(?=(\d{3})+(?!\d))/g, ',');
  const fraction = digits ? `.${value.slice(-digits)}` : '';
  return `${sign}${whole}${fraction} ${currency.toUpperCase()}`;
}

/** Parse what a person typed into minor units without floating-point math. */
export function parseAmount(input: string, currency: string): number {
  const digits = currencyDecimals(currency);
  const match = /^(\d+)(?:\.(\d*))?$/.exec(input.trim().replace(/,(?=\d{3}(\D|$))/g, ''));
  const fraction = match?.[2] ?? '';
  if (!match || fraction.length > digits) {
    throw new PaymentError('invalid_request', digits ? `Enter an amount with up to ${digits} decimals.` : 'Enter a whole amount.');
  }
  const amount = Number(match[1] + fraction.padEnd(digits, '0'));
  if (!Number.isSafeInteger(amount) || amount <= 0) {
    throw new PaymentError('invalid_request', 'Enter an amount greater than zero.');
  }
  return amount;
}

export function refundableAmount(payment: { amount: number; amountRefunded: number; status: string; captured: boolean }): number {
  if (!payment.captured || payment.status === 'failed' || payment.status === 'pending' || payment.status === 'disputed') return 0;
  return Math.max(0, payment.amount - payment.amountRefunded);
}
