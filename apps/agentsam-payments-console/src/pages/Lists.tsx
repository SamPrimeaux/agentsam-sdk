import { useState } from 'react';
import { Banner, Box, Button, DataTable, Select } from '@stripe/ui-extension-sdk/ui';
import { useNavigation } from '@stripe/ui-extension-sdk/navigation';
import { formatMoney, type PaymentStatus } from '@inneranimalmedia/agentsam-payments';
import type { Source } from '../data/source';
import { usePages } from '../data/useLoad';
import { formatDate, sentence, STATUS_LABEL } from '../ui/format';
import { PaymentsTable } from '../ui/PaymentsTable';
import { ErrorNotice, Loading } from '../ui/states';

function More({ pages }: { pages: { hasMore: boolean; pending: boolean; moreError?: string; loadMore: () => void } }) {
  return (
    <>
      {pages.moreError ? <Banner type="critical" title="Couldn’t load more" description={pages.moreError} /> : null}
      {pages.hasMore ? (
        <Box css={{ stack: 'x', alignX: 'center', paddingY: 'medium' }}>
          <Button pending={pages.pending} onPress={pages.loadMore}>
            Load more
          </Button>
        </Box>
      ) : null}
    </>
  );
}

export function PaymentsList({ source }: { source: Source }) {
  const [status, setStatus] = useState<PaymentStatus | 'all'>('all');
  const pages = usePages((cursor) => source.provider.listPayments({ cursor }), 'payments');
  if (pages.error) return <ErrorNotice message={pages.error} onRetry={pages.reload} />;
  if (!pages.items) return <Loading />;
  const shown = pages.items.filter((p) => status === 'all' || p.status === status);
  return (
    <Box css={{ stack: 'y', gap: 'medium', paddingTop: 'medium' }}>
      <Select label="Status" defaultValue="all" onChange={(e) => setStatus(e.target.value as PaymentStatus | 'all')}>
        <option value="all">All loaded payments</option>
        {Object.entries(STATUS_LABEL).map(([value, label]) => (
          <option key={value} value={value}>
            {label}
          </option>
        ))}
      </Select>
      <PaymentsTable payments={shown} emptyMessage={status === 'all' ? 'No payments yet.' : 'No loaded payments have this status.'} />
      <More pages={pages} />
    </Box>
  );
}

export function CustomersList({ source }: { source: Source }) {
  const { navigateToAppRoute } = useNavigation();
  const pages = usePages((cursor) => source.provider.listCustomers({ cursor }), 'customers');
  if (pages.error) return <ErrorNotice message={pages.error} onRetry={pages.reload} />;
  if (!pages.items) return <Loading />;
  return (
    <Box css={{ stack: 'y', paddingTop: 'medium' }}>
      <DataTable
        columns={[
          { key: 'name', label: 'Name' },
          { key: 'email', label: 'Email' },
          { key: 'since', label: 'Customer since' },
        ]}
        items={pages.items.map((c) => ({ id: c.id, name: c.name ?? '—', email: c.email ?? '—', since: formatDate(c.created) }))}
        onRowClick={(item) => navigateToAppRoute({ key: 'customer', params: { id: item.id } })}
        emptyMessage="No customers yet."
      />
      <More pages={pages} />
    </Box>
  );
}

export function DisputesList({ source }: { source: Source }) {
  const { navigateToAppRoute } = useNavigation();
  const pages = usePages((cursor) => source.provider.listDisputes({ cursor }), 'disputes');
  if (pages.error) return <ErrorNotice message={pages.error} onRetry={pages.reload} />;
  if (!pages.items) return <Loading />;
  const disputes = pages.items;
  return (
    <Box css={{ stack: 'y', paddingTop: 'medium' }}>
      <DataTable
        columns={[
          { key: 'amount', label: 'Amount' },
          { key: 'reason', label: 'Reason' },
          { key: 'status', label: 'Status' },
          { key: 'due', label: 'Respond by' },
        ]}
        items={disputes.map((d) => ({
          id: d.id,
          amount: formatMoney(d.amount, d.currency),
          reason: sentence(d.reason),
          status: sentence(d.status),
          due: d.evidenceDueBy ? formatDate(d.evidenceDueBy) : '—',
        }))}
        onRowClick={(item) => {
          const dispute = disputes.find((d) => d.id === item.id);
          if (dispute?.paymentId) navigateToAppRoute({ key: 'payment', params: { id: dispute.paymentId } });
        }}
        emptyMessage="No disputes."
      />
      <More pages={pages} />
    </Box>
  );
}

export function PayoutsList({ source }: { source: Source }) {
  const pages = usePages((cursor) => source.provider.listPayouts({ cursor }), 'payouts');
  if (pages.error) return <ErrorNotice message={pages.error} onRetry={pages.reload} />;
  if (!pages.items) return <Loading />;
  return (
    <Box css={{ stack: 'y', paddingTop: 'medium' }}>
      <DataTable
        columns={[
          { key: 'amount', label: 'Amount' },
          { key: 'status', label: 'Status' },
          { key: 'arrival', label: 'Arrival date' },
        ]}
        items={pages.items.map((p) => ({ id: p.id, amount: formatMoney(p.amount, p.currency), status: sentence(p.status), arrival: formatDate(p.arrivalDate) }))}
        emptyMessage="No payouts yet."
      />
      <More pages={pages} />
    </Box>
  );
}
