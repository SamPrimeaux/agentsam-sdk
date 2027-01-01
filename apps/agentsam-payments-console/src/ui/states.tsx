import { Banner, Box, Button, Spinner } from '@stripe/ui-extension-sdk/ui';

export const Loading = () => (
  <Box css={{ stack: 'x', alignX: 'center', paddingY: 'xxlarge' }}>
    <Spinner size="large" />
  </Box>
);

export const ErrorNotice = ({ message, onRetry }: { message: string; onRetry: () => void }) => (
  <Banner type="critical" title="Couldn’t load this" description={message} actions={<Button onPress={onRetry}>Try again</Button>} />
);

export const Field = ({ label, value }: { label: string; value: string }) => (
  <Box css={{ stack: 'x', distribute: 'space-between', paddingY: 'xsmall' }}>
    <Box css={{ color: 'secondary' }}>{label}</Box>
    <Box>{value}</Box>
  </Box>
);
