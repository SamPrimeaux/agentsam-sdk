import { DataTable } from '@stripe/ui-extension-sdk/ui';
import { useNavigation } from '@stripe/ui-extension-sdk/navigation';
import { formatMoney, type Payment } from '@inneranimalmedia/agentsam-payments';
import { customerLabel, formatDateTime, STATUS_LABEL, STATUS_TONES } from './format';

export function PaymentsTable({ payments, emptyMessage }: { payments: Payment[]; emptyMessage: string }) {
  const { navigateToAppRoute } = useNavigation();
  return (
    <DataTable
      columns={[
        { key: 'amount', label: 'Amount' },
        { key: 'status', label: 'Status', cell: { type: 'status', statusMap: STATUS_TONES } },
        { key: 'customer', label: 'Customer' },
        { key: 'description', label: 'Description' },
        { key: 'date', label: 'Date' },
      ]}
      items={payments.map((p) => ({
        id: p.id,
        amount: formatMoney(p.amount, p.currency),
        status: STATUS_LABEL[p.status],
        customer: customerLabel(p),
        description: p.description ?? '—',
        date: formatDateTime(p.created),
      }))}
      onRowClick={(item) => navigateToAppRoute({ key: 'payment', params: { id: item.id } })}
      emptyMessage={emptyMessage}
    />
  );
}
