import { useState } from 'react';
import { Box, Button, DetailPage, PageModule } from '@stripe/ui-extension-sdk/ui';
import { useNavigation } from '@stripe/ui-extension-sdk/navigation';
import { formatMoney, refundableAmount } from '@inneranimalmedia/agentsam-payments';
import type { Source } from '../data/source';
import { useLoad, usePages } from '../data/useLoad';
import { customerLabel, formatDate, formatDateTime, sentence, STATUS_LABEL } from '../ui/format';
import { PaymentsTable } from '../ui/PaymentsTable';
import { ErrorNotice, Field, Loading } from '../ui/states';
import { RefundForm } from './RefundForm';

export function PaymentDetail({ source, id }: { source: Source; id: string }) {
  const { createAppRoute, navigateToAppRoute } = useNavigation();
  const { data: payment, error, reload } = useLoad(() => source.provider.getPayment(id), id);
  const [refunding, setRefunding] = useState(false);

  if (error) return <ErrorNotice message={error} onRetry={reload} />;
  if (!payment || payment.id !== id) return <Loading />;
  const customerId = payment.customerId;

  return (
    <>
      <DetailPage
        title={formatMoney(payment.amount, payment.currency)}
        description={payment.description ?? undefined}
        breadcrumbs={[{ type: 'link', label: 'Payments', route: createAppRoute({ key: 'home', params: { tabId: 'payments' } }) }]}
        actions={refundableAmount(payment) > 0 ? [{ label: 'Refund', onPress: () => setRefunding(true) }] : []}
        primaryColumn={
          <PageModule title="Payment">
            <Field label="Status" value={STATUS_LABEL[payment.status]} />
            <Field label="Date" value={formatDateTime(payment.created)} />
            <Field label="Refunded" value={formatMoney(payment.amountRefunded, payment.currency)} />
            <Field label="Card" value={payment.card ? `${sentence(payment.card.brand)} ending ${payment.card.last4}` : '—'} />
            {payment.failureMessage ? <Field label="Decline reason" value={payment.failureMessage} /> : null}
          </PageModule>
        }
        secondaryColumn={
          <PageModule title="Customer">
            <Box css={{ stack: 'y', gap: 'small' }}>
              <Box>{customerLabel(payment)}</Box>
              {payment.customerEmail ? <Box css={{ color: 'secondary' }}>{payment.customerEmail}</Box> : null}
              {customerId ? <Button onPress={() => navigateToAppRoute({ key: 'customer', params: { id: customerId } })}>View customer</Button> : null}
            </Box>
          </PageModule>
        }
      />
      <RefundForm source={source} payment={payment} shown={refunding} onClose={() => setRefunding(false)} onChanged={reload} />
    </>
  );
}

export function CustomerDetail({ source, id }: { source: Source; id: string }) {
  const { createAppRoute } = useNavigation();
  const { data: customer, error, reload } = useLoad(() => source.provider.getCustomer(id), id);
  const payments = usePages((cursor) => source.provider.listPayments({ customerId: id, cursor }), id);

  if (error) return <ErrorNotice message={error} onRetry={reload} />;
  if (!customer || customer.id !== id) return <Loading />;

  return (
    <DetailPage
      title={customer.name ?? customer.email ?? 'Customer'}
      breadcrumbs={[{ type: 'link', label: 'Customers', route: createAppRoute({ key: 'home', params: { tabId: 'customers' } }) }]}
      primaryColumn={
        <PageModule title="Payments">
          {payments.error ? (
            <ErrorNotice message={payments.error} onRetry={payments.reload} />
          ) : payments.items ? (
            <>
              <PaymentsTable payments={payments.items} emptyMessage="This customer has no payments yet." />
              {payments.hasMore ? (
                <Button pending={payments.pending} onPress={payments.loadMore}>
                  Load more
                </Button>
              ) : null}
            </>
          ) : (
            <Loading />
          )}
        </PageModule>
      }
      secondaryColumn={
        <PageModule title="Details">
          <Field label="Email" value={customer.email ?? '—'} />
          <Field label="Customer since" value={formatDate(customer.created)} />
        </PageModule>
      }
    />
  );
}
