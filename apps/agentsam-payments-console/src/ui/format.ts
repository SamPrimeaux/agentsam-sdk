import type { Payment, PaymentStatus } from '@inneranimalmedia/agentsam-payments';

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

export function formatDate(seconds: number): string {
  const d = new Date(seconds * 1000);
  return `${MONTHS[d.getMonth()]} ${d.getDate()}, ${d.getFullYear()}`;
}

export function formatDateTime(seconds: number): string {
  const d = new Date(seconds * 1000);
  const hour = d.getHours() % 12 || 12;
  return `${formatDate(seconds)}, ${hour}:${String(d.getMinutes()).padStart(2, '0')} ${d.getHours() < 12 ? 'AM' : 'PM'}`;
}

export const sentence = (value: string) => value.charAt(0).toUpperCase() + value.slice(1).replace(/_/g, ' ');

export const STATUS_LABEL: Record<PaymentStatus, string> = {
  succeeded: 'Succeeded',
  pending: 'Pending',
  failed: 'Failed',
  refunded: 'Refunded',
  partially_refunded: 'Partial refund',
  disputed: 'Disputed',
};

export const STATUS_TONES = {
  Succeeded: 'positive',
  Pending: 'info',
  Failed: 'negative',
  Refunded: 'neutral',
  'Partial refund': 'warning',
  Disputed: 'urgent',
} as const;

export const customerLabel = (p: Payment) => p.customerName ?? p.customerEmail ?? 'Guest';
