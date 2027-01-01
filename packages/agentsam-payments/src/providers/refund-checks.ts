import { refundableAmount } from '../money.js';
import { PaymentError, type Payment, type RefundRequest } from '../types.js';

/** Shared by every adapter so no provider can skip a money check. */
export function checkRefund(payment: Payment, request: RefundRequest): number {
  if (!request.idempotencyKey.trim()) throw new PaymentError('invalid_request', 'A refund needs an idempotency key.');
  const available = refundableAmount(payment);
  const amount = request.amount ?? available;
  if (!Number.isSafeInteger(amount) || amount <= 0 || amount > available) {
    throw new PaymentError('invalid_request', available ? 'The refund is larger than what is left to refund.' : 'This payment cannot be refunded.');
  }
  return amount;
}
