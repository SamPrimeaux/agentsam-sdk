/** Every amount is an integer in the currency's smallest unit. Never a float. */
export interface Money {
  amount: number;
  currency: string;
}

export type PaymentStatus = 'succeeded' | 'pending' | 'failed' | 'refunded' | 'partially_refunded' | 'disputed';

export interface Payment {
  id: string;
  amount: number;
  amountRefunded: number;
  currency: string;
  status: PaymentStatus;
  /** False for an authorization that has not been captured. */
  captured: boolean;
  created: number;
  customerId: string | null;
  customerName: string | null;
  customerEmail: string | null;
  description: string | null;
  card: { brand: string; last4: string } | null;
  failureMessage: string | null;
}

export interface Customer {
  id: string;
  name: string | null;
  email: string | null;
  created: number;
}

export interface Dispute {
  id: string;
  paymentId: string;
  amount: number;
  currency: string;
  reason: string;
  status: string;
  created: number;
  evidenceDueBy: number | null;
}

export interface Payout {
  id: string;
  amount: number;
  currency: string;
  status: string;
  arrivalDate: number;
}

export interface Balance {
  available: Money[];
  pending: Money[];
}

export interface Page<T> {
  items: T[];
  /** Pass back as `cursor` for the next page. Null means there is no more. */
  nextCursor: string | null;
}

export interface ListQuery {
  cursor?: string;
  limit?: number;
  customerId?: string;
}

export interface RefundRequest {
  paymentId: string;
  /** Omit to refund everything still refundable. */
  amount?: number;
  reason?: 'duplicate' | 'fraudulent' | 'requested_by_customer';
  /** Required: the same key can never move money twice. */
  idempotencyKey: string;
}

export interface Refund {
  id: string;
  paymentId: string;
  amount: number;
  currency: string;
  status: string;
}

export interface PaymentProvider {
  readonly id: string;
  listPayments(query?: ListQuery): Promise<Page<Payment>>;
  getPayment(id: string): Promise<Payment>;
  refund(request: RefundRequest): Promise<Refund>;
  listCustomers(query?: ListQuery): Promise<Page<Customer>>;
  getCustomer(id: string): Promise<Customer>;
  listDisputes(query?: ListQuery): Promise<Page<Dispute>>;
  listPayouts(query?: ListQuery): Promise<Page<Payout>>;
  getBalance(): Promise<Balance>;
}

export class PaymentError extends Error {
  readonly code: 'invalid_request' | 'not_found' | 'provider_error';
  constructor(code: PaymentError['code'], message: string) {
    super(message);
    this.name = 'PaymentError';
    this.code = code;
  }
}
