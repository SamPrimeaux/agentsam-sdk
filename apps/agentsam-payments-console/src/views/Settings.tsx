import { Box, SettingsView } from '@stripe/ui-extension-sdk/ui';
import type { ExtensionContextValue } from '@stripe/ui-extension-sdk/context';
import { getSource } from '../data/source';
import { Field } from '../ui/states';

export default function Settings(context: ExtensionContextValue) {
  const source = getSource(context);
  return (
    <SettingsView>
      <Box css={{ stack: 'y', gap: 'medium' }}>
        <Field label="Data" value={source.isSample ? 'Sample data' : 'Your account'} />
        <Box css={{ color: 'secondary' }}>
          AgentSam Payments reads payments, customers, disputes, payouts and your balance. It changes something only when you confirm a refund or save dispute evidence. Questions to AgentSam share totals and statuses, never customer details.
        </Box>
      </Box>
    </SettingsView>
  );
}
