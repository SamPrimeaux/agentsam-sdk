import { Box, Button, OverviewPage, PageModule } from '@stripe/ui-extension-sdk/ui';
import { BarChart } from '@stripe/ui-extension-sdk/ui/next';
import { useNavigation } from '@stripe/ui-extension-sdk/navigation';
import { currencyDecimals, formatMoney, type Money } from '@inneranimalmedia/agentsam-payments';
import type { Source } from '../data/source';
import { useLoad } from '../data/useLoad';
import { formatDate, sentence } from '../ui/format';
import { ErrorNotice, Field, Loading } from '../ui/states';
import { summarize } from './summary';

const Metric = ({ label, value }: { label: string; value: string }) => (
  <Box css={{ stack: 'y', gap: 'xxsmall' }}>
    <Box css={{ color: 'secondary' }}>{label}</Box>
    <Box css={{ font: 'heading' }}>{value}</Box>
  </Box>
);

const moneyList = (rows: Money[]) => rows.map((m) => formatMoney(m.amount, m.currency)).join(', ') || '—';

export function Overview({ source }: { source: Source }) {
  const { navigateToAppRoute } = useNavigation();
  const { data, error, reload } = useLoad(async () => {
    const [payments, disputes, balance] = await Promise.all([
      source.provider.listPayments({ limit: 100 }),
      source.provider.listDisputes({ limit: 100 }),
      source.provider.getBalance(),
    ]);
    return { payments: payments.items, disputes: disputes.items, balance };
  }, 'overview');

  if (error) return <ErrorNotice message={error} onRetry={reload} />;
  if (!data) return <Loading />;

  const summary = summarize(data.payments);
  const open = data.disputes.filter((d) => d.status.endsWith('needs_response'));
  const money = (amount: number) => formatMoney(amount, summary.currency);

  return (
    <OverviewPage
      primaryColumn={
        <>
          <PageModule title="Recent performance" subtitle={`Last ${data.payments.length} payments, ${summary.currency.toUpperCase()}`}>
            <Box css={{ stack: 'x', gap: 'xlarge', paddingY: 'small' }}>
              <Metric label="Gross volume" value={money(summary.gross)} />
              <Metric label="Refunded" value={money(summary.refunded)} />
              <Metric label="Success rate" value={summary.successRate === null ? '—' : `${summary.successRate}%`} />
              <Metric label="Open disputes" value={String(open.length)} />
            </Box>
          </PageModule>
          {summary.days.length > 0 && (
            <PageModule title="Daily volume">
              <Box css={{ height: 200 }}>
                <BarChart
                  data={summary.days.map((d) => ({ x: new Date(d.date), y: d.amount / 10 ** currencyDecimals(summary.currency), name: 'Volume' }))}
                />
              </Box>
            </PageModule>
          )}
        </>
      }
      secondaryColumn={
        <>
          <PageModule title="Balance">
            <Field label="Available" value={moneyList(data.balance.available)} />
            <Field label="Pending" value={moneyList(data.balance.pending)} />
          </PageModule>
          <PageModule title="Needs attention">
            {open.length === 0 ? (
              <Box css={{ color: 'secondary' }}>No disputes are waiting on you.</Box>
            ) : (
              open.map((d) => (
                <Box key={d.id} css={{ stack: 'y', gap: 'xsmall', paddingY: 'small' }}>
                  <Box>
                    {formatMoney(d.amount, d.currency)} · {sentence(d.reason)}
                  </Box>
                  {d.evidenceDueBy ? <Box css={{ color: 'secondary' }}>Respond by {formatDate(d.evidenceDueBy)}</Box> : null}
                  <Button onPress={() => navigateToAppRoute({ key: 'payment', params: { id: d.paymentId } })}>View payment</Button>
                </Box>
              ))
            )}
          </PageModule>
        </>
      }
    />
  );
}
