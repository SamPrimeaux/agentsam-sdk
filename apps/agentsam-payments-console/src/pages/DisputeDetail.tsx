import { useRef, useState } from 'react';
import { Banner, Box, Button, DetailPage, FocusView, PageModule, TextArea } from '@stripe/ui-extension-sdk/ui';
import { useNavigation } from '@stripe/ui-extension-sdk/navigation';
import { formatMoney, type DisputeEvidence, type EvidenceField } from '@inneranimalmedia/agentsam-payments';
import type { Source } from '../data/source';
import { useLoad } from '../data/useLoad';
import { formatDate, sentence } from '../ui/format';
import { ErrorNotice, Field, Loading } from '../ui/states';

const FIELDS: ReadonlyArray<readonly [EvidenceField, string, string]> = [
  ['product_description', 'What was sold', 'The product or service and what the customer received.'],
  ['uncategorized_text', 'Your explanation', 'Why the charge is valid.'],
  ['shipping_carrier', 'Shipping carrier', 'For physical goods.'],
  ['shipping_tracking_number', 'Tracking number', ''],
  ['shipping_date', 'Shipping date', ''],
  ['service_date', 'Service date', 'For services.'],
  ['access_activity_log', 'Access or usage log', 'Proof the customer used a digital product.'],
  ['refund_policy_disclosure', 'How the refund policy was shown', ''],
  ['refund_refusal_explanation', 'Why no refund was given', ''],
  ['duplicate_charge_explanation', 'Why this is not a duplicate', ''],
];

export function DisputeDetail({ source, id }: { source: Source; id: string }) {
  const { createAppRoute, navigateToAppRoute } = useNavigation();
  const { data: dispute, error, reload } = useLoad(() => source.provider.getDispute(id), id);
  const [draft, setDraft] = useState<DisputeEvidence>({});
  const [confirming, setConfirming] = useState(false);
  const [pending, setPending] = useState(false);
  const [notice, setNotice] = useState<{ type: 'default' | 'critical'; title: string; description?: string }>();
  const busy = useRef(false);

  if (error) return <ErrorNotice message={error} onRetry={reload} />;
  if (!dispute || dispute.id !== id) return <Loading />;
  const evidence: DisputeEvidence = { ...dispute.evidence, ...draft };

  const send = async (submit: boolean) => {
    if (busy.current) return;
    busy.current = true;
    setPending(true);
    setNotice(undefined);
    try {
      await source.provider.saveDisputeEvidence(id, evidence, { submit });
      setDraft({});
      setNotice({
        type: 'default',
        title: submit ? 'Evidence submitted' : 'Draft saved',
        description: source.movesMoney ? undefined : 'Practice only: nothing was sent to a bank.',
      });
    } catch (e) {
      setNotice({ type: 'critical', title: submit ? 'Not submitted' : 'Draft not saved', description: e instanceof Error ? e.message : undefined });
    } finally {
      busy.current = false;
      setPending(false);
      setConfirming(false);
      reload();
    }
  };

  return (
    <>
      <DetailPage
        title={`${formatMoney(dispute.amount, dispute.currency)} dispute`}
        description={sentence(dispute.reason)}
        breadcrumbs={[{ type: 'link', label: 'Disputes', route: createAppRoute({ key: 'home', params: { tabId: 'disputes' } }) }]}
        actions={dispute.canRespond ? [{ label: 'Submit evidence', onPress: () => setConfirming(true) }] : []}
        primaryColumn={
          <PageModule title="Evidence">
            <Box css={{ stack: 'y', gap: 'medium' }}>
              {notice ? <Banner type={notice.type} title={notice.title} description={notice.description} /> : null}
              {dispute.canRespond ? (
                <>
                  {FIELDS.map(([field, label, hint]) => (
                    <TextArea
                      key={field}
                      label={label}
                      description={hint || undefined}
                      defaultValue={evidence[field] ?? ''}
                      onChange={(e) => {
                        const value = e.target.value;
                        setDraft((previous) => ({ ...previous, [field]: value }));
                      }}
                    />
                  ))}
                  <Box>
                    <Button pending={pending && !confirming} disabled={pending} onPress={() => send(false)}>
                      Save draft
                    </Button>
                  </Box>
                </>
              ) : (
                <>
                  <Box css={{ color: 'secondary' }}>This dispute no longer accepts evidence.</Box>
                  {FIELDS.filter(([field]) => evidence[field]).map(([field, label]) => (
                    <Field key={field} label={label} value={evidence[field]!} />
                  ))}
                </>
              )}
            </Box>
          </PageModule>
        }
        secondaryColumn={
          <PageModule title="Dispute">
            <Field label="Status" value={sentence(dispute.status)} />
            <Field label="Opened" value={formatDate(dispute.created)} />
            <Field label="Respond by" value={dispute.evidenceDueBy ? formatDate(dispute.evidenceDueBy) : '—'} />
            <Field label="Times submitted" value={String(dispute.submissionCount)} />
            {dispute.paymentId ? <Button onPress={() => navigateToAppRoute({ key: 'payment', params: { id: dispute.paymentId } })}>View payment</Button> : null}
          </PageModule>
        }
      />
      <FocusView
        title="Submit evidence"
        shown={confirming}
        setShown={(next) => {
          if (!next && !busy.current) setConfirming(false);
        }}
        primaryAction={
          <Button type="destructive" pending={pending} onPress={() => send(true)}>
            Submit to the bank
          </Button>
        }
        secondaryAction={
          <Button disabled={pending} onPress={() => setConfirming(false)}>
            Keep editing
          </Button>
        }
      >
        <Banner
          type="caution"
          title="You can only submit once"
          description={source.movesMoney ? 'The bank decides from what you send now. It cannot be changed afterwards.' : 'This is a practice dispute. Nothing is sent to a bank.'}
        />
      </FocusView>
    </>
  );
}
