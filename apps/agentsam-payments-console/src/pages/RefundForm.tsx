import { useRef, useState } from 'react';
import { Banner, Box, Button, FocusView, Select, TextField } from '@stripe/ui-extension-sdk/ui';
import { formatMoney, parseAmount, refundableAmount, type Payment, type RefundRequest } from '@inneranimalmedia/agentsam-payments';
import type { Source } from '../data/source';

type Reason = NonNullable<RefundRequest['reason']>;

interface Props {
  source: Source;
  payment: Payment;
  shown: boolean;
  onClose: () => void;
  /** Called after any attempt so the page re-reads the true amounts. */
  onChanged: () => void;
}

export function RefundForm({ source, payment, shown, onClose, onChanged }: Props) {
  const available = refundableAmount(payment);
  const full = formatMoney(available, payment.currency).split(' ')[0]!.replace(/,/g, '');
  const [input, setInput] = useState<string>();
  const [reason, setReason] = useState<Reason>('requested_by_customer');
  // The key is fixed when the refund is reviewed, so every retry of it reuses it.
  const [confirming, setConfirming] = useState<{ amount: number; key: string }>();
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string>();
  const busy = useRef(false);

  const reset = () => {
    setInput(undefined);
    setConfirming(undefined);
    setError(undefined);
  };
  const close = () => {
    reset();
    onClose();
  };

  const review = () => {
    try {
      const amount = parseAmount(input ?? full, payment.currency);
      if (amount > available) throw new Error(`You can refund up to ${formatMoney(available, payment.currency)}.`);
      setError(undefined);
      setConfirming({ amount, key: `refund:${payment.id}:${payment.amountRefunded}:${amount}` });
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Check the amount.');
    }
  };

  const submit = async () => {
    if (busy.current || confirming === undefined) return;
    busy.current = true;
    setPending(true);
    setError(undefined);
    try {
      await source.provider.refund({
        paymentId: payment.id,
        amount: confirming.amount,
        reason,
        idempotencyKey: confirming.key,
      });
      close();
    } catch (e) {
      setError(e instanceof Error ? e.message : 'The refund did not go through.');
    } finally {
      busy.current = false;
      setPending(false);
      onChanged();
    }
  };

  return (
    <FocusView
      title="Refund payment"
      shown={shown}
      setShown={(next) => {
        if (!next && !busy.current) close();
      }}
      primaryAction={
        confirming === undefined ? (
          <Button type="primary" onPress={review}>
            Review refund
          </Button>
        ) : (
          <Button type="destructive" pending={pending} onPress={submit}>
            {`Refund ${formatMoney(confirming.amount, payment.currency)}`}
          </Button>
        )
      }
      secondaryAction={
        <Button disabled={pending} onPress={confirming === undefined ? close : reset}>
          {confirming === undefined ? 'Cancel' : 'Go back'}
        </Button>
      }
    >
      <Box css={{ stack: 'y', gap: 'medium' }}>
        {error ? <Banner type="critical" title="Refund not sent" description={error} /> : null}
        {confirming === undefined ? (
          <>
            <TextField
              label={`Amount (${payment.currency.toUpperCase()})`}
              description={`Up to ${formatMoney(available, payment.currency)}`}
              defaultValue={input ?? full}
              onChange={(e) => setInput(e.target.value)}
            />
            <Select label="Reason" defaultValue={reason} onChange={(e) => setReason(e.target.value as Reason)}>
              <option value="requested_by_customer">Requested by customer</option>
              <option value="duplicate">Duplicate</option>
              <option value="fraudulent">Fraudulent</option>
            </Select>
          </>
        ) : (
          <Banner
            type="caution"
            title={`Refund ${formatMoney(confirming.amount, payment.currency)}?`}
            description={source.movesMoney ? 'This sends real money back and cannot be undone.' : 'This is a practice refund. No real money moves.'}
          />
        )}
      </Box>
    </FocusView>
  );
}
