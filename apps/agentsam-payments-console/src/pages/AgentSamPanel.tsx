import { useRef, useState } from 'react';
import { Banner, Box, Button, TextArea, TextField } from '@stripe/ui-extension-sdk/ui';
import { formatMoney } from '@inneranimalmedia/agentsam-payments';
import type { AgentClient, AgentStatus } from '../data/agent';
import type { Source } from '../data/source';
import { useLoad } from '../data/useLoad';
import { ErrorNotice, Loading } from '../ui/states';
import { summarize } from './summary';

const SUGGESTIONS = ['What needs my attention?', 'How are refunds trending?', 'What should I do about my disputes?'];

/** Totals, counts and statuses only: no names, emails, cards or ids leave Stripe. */
export async function buildSummary(source: Source) {
  const [payments, disputes, payouts, balance] = await Promise.all([
    source.provider.listPayments({ limit: 100 }),
    source.provider.listDisputes({ limit: 20 }),
    source.provider.listPayouts({ limit: 5 }),
    source.provider.getBalance(),
  ]);
  const text = (amount: number, currency: string) => formatMoney(amount, currency);
  const totals = summarize(payments.items);
  const byStatus: Record<string, number> = {};
  for (const p of payments.items) byStatus[p.status] = (byStatus[p.status] ?? 0) + 1;
  return {
    sample_data: source.isSample,
    recent_payments: {
      count: payments.items.length,
      more_exist: payments.nextCursor !== null,
      collected: text(totals.gross, totals.currency),
      refunded: text(totals.refunded, totals.currency),
      success_rate_percent: totals.successRate,
      by_status: byStatus,
    },
    disputes: disputes.items.map((d) => ({
      amount: text(d.amount, d.currency),
      reason: d.reason,
      status: d.status,
      respond_by: d.evidenceDueBy ? new Date(d.evidenceDueBy * 1000).toISOString().slice(0, 10) : null,
    })),
    payouts: payouts.items.map((p) => ({ amount: text(p.amount, p.currency), status: p.status })),
    balance: {
      available: balance.available.map((m) => text(m.amount, m.currency)),
      pending: balance.pending.map((m) => text(m.amount, m.currency)),
    },
  };
}

const requestId = () => `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 12)}`;
const credits = (cents = 0) => `${Math.floor(cents / 4).toLocaleString('en-US')} credits`;

export function AgentSamPanel({ source, agent }: { source: Source; agent: AgentClient | null }) {
  const status = useLoad<AgentStatus>(async () => (agent ? agent.status() : { linked: false }), 'agent-status');
  const [code, setCode] = useState('');
  const [question, setQuestion] = useState('');
  const [turns, setTurns] = useState<{ question: string; answer: string; cents: number }[]>([]);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string>();
  const busy = useRef(false);

  if (!agent) return <Banner title="AgentSam is not connected to this build" description="The app manifest names no AgentSam backend." />;
  if (status.error) return <ErrorNotice message={status.error} onRetry={status.reload} />;
  if (!status.data) return <Loading />;

  const run = async (work: () => Promise<void>) => {
    if (busy.current) return;
    busy.current = true;
    setPending(true);
    setError(undefined);
    try {
      await work();
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Something went wrong.');
    } finally {
      busy.current = false;
      setPending(false);
    }
  };

  const ask = (text: string) =>
    run(async () => {
      if (!text.trim()) return;
      const reply = await agent.ask(text.trim(), await buildSummary(source), requestId());
      setTurns((previous) => [...previous, { question: text.trim(), answer: reply.answer, cents: reply.charged_cents }]);
      status.reload();
    });

  return (
    <Box css={{ stack: 'y', gap: 'medium', paddingTop: 'medium' }}>
      {error ? <Banner type="critical" title="AgentSam couldn’t do that" description={error} /> : null}
      {!status.data.linked ? (
        <>
          <Box css={{ color: 'secondary' }}>
            In AgentSam, open Settings, then Usage, and create a Stripe app code. Anyone on this Stripe account who can open the app will use those credits.
          </Box>
          <TextField label="Link code" onChange={(e) => setCode(e.target.value)} />
          <Box>
            <Button
              type="primary"
              pending={pending}
              onPress={() =>
                run(async () => {
                  await agent.link(code);
                  status.reload();
                })
              }
            >
              Connect AgentSam
            </Button>
          </Box>
        </>
      ) : (
        <>
          <Box css={{ color: 'secondary' }}>
            {`${credits(status.data.balance_cents)} left. Each question costs the model price plus 10%, at least 1¢. AgentSam receives totals and statuses, never customer details.`}
          </Box>
          {turns.map((turn, i) => (
            <Box key={i} css={{ stack: 'y', gap: 'small', paddingY: 'small' }}>
              <Box css={{ font: 'subheading' }}>{turn.question}</Box>
              <Box>{turn.answer}</Box>
              <Box css={{ color: 'secondary', font: 'caption' }}>{`Cost ${turn.cents}¢`}</Box>
            </Box>
          ))}
          <TextArea label="Ask AgentSam" placeholder="Ask about what you see here" onChange={(e) => setQuestion(e.target.value)} />
          <Box css={{ stack: 'x', gap: 'small', wrap: 'wrap' }}>
            <Button type="primary" pending={pending} onPress={() => ask(question)}>
              Ask
            </Button>
            {SUGGESTIONS.map((suggestion) => (
              <Button key={suggestion} disabled={pending} onPress={() => ask(suggestion)}>
                {suggestion}
              </Button>
            ))}
          </Box>
          <Box>
            <Button
              disabled={pending}
              onPress={() =>
                run(async () => {
                  await agent.unlink();
                  setTurns([]);
                  status.reload();
                })
              }
            >
              Disconnect AgentSam
            </Button>
          </Box>
        </>
      )}
    </Box>
  );
}
