import { getMockContextProps, render } from '@stripe/ui-extension-sdk/testing';
import { DataTable, DetailPage, FocusView, OverviewPage, TextArea, TextField } from '@stripe/ui-extension-sdk/ui';
import { createFixtureProvider } from '@inneranimalmedia/agentsam-payments';
import type { Source } from '../data/source';
import type { AgentClient } from '../data/agent';
import { AgentSamPanel, buildSummary } from '../pages/AgentSamPanel';
import { DisputeDetail } from '../pages/DisputeDetail';
import { getSource } from '../data/source';
import { PaymentDetail } from '../pages/Details';
import { PaymentsList } from '../pages/Lists';
import { Overview } from '../pages/Overview';
import { summarize } from '../pages/summary';

jest.mock('@stripe/ui-extension-sdk/navigation', () => ({
  useNavigation: () => ({ navigateToAppRoute: jest.fn(), createAppRoute: jest.fn(() => ({})) }),
  createRoutes: (r: unknown) => r,
  route: jest.fn(),
}));

const source: Source = { provider: createFixtureProvider(1_800_000_000), isSample: true, movesMoney: false };
const settle = () => new Promise((resolve) => setTimeout(resolve, 20));

async function mount(element: JSX.Element) {
  const result = render(element);
  await settle();
  await result.update();
  return result;
}

it('uses sample data unless the manifest says live', () => {
  expect(getSource(getMockContextProps({ environment: { constants: { DATA_SOURCE: 'sample' } } })).isSample).toBe(true);
  expect(getSource(getMockContextProps({ environment: {} })).isSample).toBe(true);
});

it('renders the overview', async () => {
  const { wrapper } = await mount(<Overview source={source} />);
  expect(wrapper.find(OverviewPage)).not.toBeNull();
});

it('lists the first page of payments', async () => {
  const { wrapper } = await mount(<PaymentsList source={source} />);
  expect(wrapper.find(DataTable)!.props.items).toHaveLength(25);
});

it('offers a refund only when something can be refunded', async () => {
  const { items } = await source.provider.listPayments({ limit: 64 });
  const ok = items.find((p) => p.status === 'succeeded')!;
  const failed = items.find((p) => p.status === 'failed')!;
  const first = await mount(<PaymentDetail source={source} id={ok.id} />);
  expect(first.wrapper.find(DetailPage)!.props.actions).toHaveLength(1);
  expect(first.wrapper.find(FocusView)!.props.shown).toBe(false);
  const second = await mount(<PaymentDetail source={source} id={failed.id} />);
  expect(second.wrapper.find(DetailPage)!.props.actions).toHaveLength(0);
});

it('never mixes currencies in totals', () => {
  const row = { id: 'a', amount: 100, amountRefunded: 0, currency: 'usd', status: 'succeeded' as const, captured: true, created: 1, customerId: null, customerName: null, customerEmail: null, description: null, card: null, failureMessage: null };
  expect(summarize([row, { ...row, id: 'b', currency: 'eur', amount: 900 }]).gross).toBe(100);
});

it('does not refund twice when the reply to the first attempt is lost', async () => {
  const provider = createFixtureProvider(1_800_000_000);
  const target = (await provider.listPayments({ limit: 64 })).items.find((p) => p.status === 'succeeded')!;
  let lost = true;
  const flaky: Source = {
    ...source,
    provider: {
      ...provider,
      async refund(request) {
        const result = await provider.refund(request);
        if (lost) {
          lost = false;
          throw new Error('Connection lost.');
        }
        return result;
      },
    },
  };
  const { wrapper, update } = await mount(<PaymentDetail source={flaky} id={target.id} />);
  const press = async () => {
    // Footer actions are remote fragments, not part of the searchable tree.
    const action = (wrapper.find(FocusView)!.props as any).primaryAction;
    await action.children[0].props.onPress();
    await settle();
    await update();
  };
  const field = wrapper.find(TextField)!;
  (field.props as any).onChange({ target: { value: '1.00' } });
  await update();
  await press(); // review
  await press(); // confirm: applied, reply lost
  await press(); // retry the same review
  expect((await provider.getPayment(target.id)).amountRefunded).toBe(100);
});

function within(node: any, type: string): any[] {
  if (!node || typeof node !== 'object') return [];
  return [...(node.type === type ? [node] : []), ...(node.children ?? []).flatMap((child: unknown) => within(child, type))];
}

it('asks before submitting dispute evidence, and drafts do not submit', async () => {
  const provider = createFixtureProvider();
  const calls: boolean[] = [];
  const spied: Source = {
    ...source,
    provider: { ...provider, saveDisputeEvidence: (id, evidence, options) => { calls.push(options.submit); return provider.saveDisputeEvidence(id, evidence, options); } },
  };
  const [open] = (await provider.listDisputes()).items;
  const { wrapper, update } = await mount(<DisputeDetail source={spied} id={open!.id} />);
  // Column contents are remote fragments, not part of the searchable tree.
  const column = () => wrapper.find(DetailPage)!.props as any;
  (within(column().primaryColumn, 'TextArea')[0] as any).props.onChange({ target: { value: 'Delivered.' } });
  await update();
  await (within(column().primaryColumn, 'Button')[0] as any).props.onPress();
  await settle();
  await update();
  expect(calls).toEqual([false]);
  expect(wrapper.find(FocusView)!.props.shown).toBe(false);
  (wrapper.find(DetailPage)!.props as any).actions[0].onPress();
  await update();
  expect(wrapper.find(FocusView)!.props.shown).toBe(true);
  await (wrapper.find(FocusView)!.props as any).primaryAction.children[0].props.onPress();
  await settle();
  await update();
  expect(calls).toEqual([false, true]);
  expect(wrapper.find(DetailPage)!.props.actions).toHaveLength(0);
});

it('sends AgentSam no customer details', async () => {
  const summary = JSON.stringify(await buildSummary(source));
  expect(summary).not.toMatch(/example\.com|Avery|4242|cus_|ch_|dp_/);
  expect(summary.length).toBeLessThan(6000);
});

it('asks for a link code until the account is connected', async () => {
  const agent: AgentClient = { status: async () => ({ linked: false }), link: jest.fn(), unlink: jest.fn(), ask: jest.fn() };
  const { wrapper } = await mount(<AgentSamPanel source={source} agent={agent} />);
  expect(wrapper.find(TextField)!.props.label).toBe('Link code');
  expect(wrapper.find(TextArea)).toBeNull();
});
