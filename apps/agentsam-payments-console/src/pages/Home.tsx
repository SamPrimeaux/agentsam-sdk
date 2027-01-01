import { Banner, Box, FullPageView } from '@stripe/ui-extension-sdk/ui';
import { Tab, Tabs } from '@stripe/ui-extension-sdk/ui/next';
import { useNavigation } from '@stripe/ui-extension-sdk/navigation';
import type { AgentClient } from '../data/agent';
import type { Source } from '../data/source';
import { AgentSamPanel } from './AgentSamPanel';
import { CustomersList, DisputesList, PaymentsList, PayoutsList } from './Lists';
import { Overview } from './Overview';

const TABS = [
  ['overview', 'Overview', Overview],
  ['payments', 'Payments', PaymentsList],
  ['customers', 'Customers', CustomersList],
  ['disputes', 'Disputes', DisputesList],
  ['payouts', 'Payouts', PayoutsList],
] as const;

export function Home({ source, agent, tabId }: { source: Source; agent: AgentClient | null; tabId?: string }) {
  const { navigateToAppRoute } = useNavigation();
  const current = tabId === 'agentsam' || TABS.some(([id]) => id === tabId) ? tabId! : 'overview';
  return (
    <FullPageView>
      <Box css={{ stack: 'y', gap: 'medium' }}>
        {source.isSample ? <Banner title="You’re viewing sample data" description="Nothing here is connected to your account, and no money moves." /> : null}
        <Tabs selectedKey={current} onSelectionChange={(key) => navigateToAppRoute({ key: 'home', params: { tabId: String(key) } })}>
          {TABS.map(([id, label, Content]) => (
            <Tab key={id} id={id} label={label}>
              <Content source={source} />
            </Tab>
          ))}
          <Tab key="agentsam" id="agentsam" label="AgentSam">
            <AgentSamPanel source={source} agent={agent} />
          </Tab>
        </Tabs>
      </Box>
    </FullPageView>
  );
}
