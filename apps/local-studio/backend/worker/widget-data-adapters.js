/** Host-side registry: only adapters with a real Local Studio implementation may be marked ready. */
export const SUPPORTED_WIDGET_DATA_ADAPTERS = new Set([
  'literature.scripture.daily',
  'queues.observability',
  'github.pull-request',
  'github.commit-readiness',
  'provider.google_drive.recent',
  'provider.github.repositories',
  'provider.cloudflare.resources',
]);
