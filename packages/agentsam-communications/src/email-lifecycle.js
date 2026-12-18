// Provider-neutral delivery events. No transport, database, process globals or host credentials.
const TYPES = Object.freeze({
  delivered: 'delivered', deferred: 'delayed', bounced: 'bounced',
  failed: 'failed', rejected: 'rejected', complained: 'complained',
});
const address = value => typeof value === 'string' ? value.trim().toLowerCase() : '';
const email = value => /^[^\s@<>]+@[^\s@<>]+\.[^\s@<>]+$/.test(value);
const nonempty = value => typeof value === 'string' && value.length > 0 && value.length <= 512;
const bad = () => { throw Object.assign(new Error('invalid_email_lifecycle_event'), { code: 'invalid_email_lifecycle_event' }); };

export function normalizeCloudflareEmailEvent(input) {
  const { type, source, payload, metadata } = input || {};
  const prefix = 'cf.email.sending.message.';
  const kind = typeof type === 'string' && type.startsWith(prefix) ? type.slice(prefix.length) : '';
  const eventType = Object.hasOwn(TYPES, kind) ? TYPES[kind] : null;
  const sender = address(payload?.sender), recipient = address(payload?.recipient);
  const domain = address(source?.domain);
  const occurred = Date.parse(metadata?.eventTimestamp);
  if (!eventType || source?.type !== 'email.sending' || metadata?.eventSchemaVersion !== 1 ||
      !nonempty(source?.zoneId) || !nonempty(metadata?.accountId) ||
      !nonempty(metadata?.eventSubscriptionId) || !nonempty(payload?.eventId) ||
      !nonempty(payload?.messageId) || !email(sender) || !email(recipient) ||
      sender.split('@').at(-1) !== domain || !Number.isFinite(occurred) ||
      payload?.delivery?.status !== kind || payload?.terminal !== (kind !== 'deferred')) bad();
  return Object.freeze({
    provider: 'cloudflare', providerAccountId: metadata.accountId, zoneId: source.zoneId,
    domain, messageId: payload.messageId, eventId: payload.eventId, sender, recipient,
    eventType, terminal: payload.terminal, occurredAt: new Date(occurred).toISOString(),
    subscriptionId: metadata.eventSubscriptionId,
    ...(payload.bounce?.type === 'hard' || payload.bounce?.type === 'soft' ? { bounceType: payload.bounce.type } : {}),
  });
}

const priority = { delayed: 1, delivered: 2, failed: 3, rejected: 3, bounced: 4, complained: 5 };
/** Derive a deterministic recipient state from the durable history, including out-of-order delivery. */
export function projectEmailLifecycle(recipients, events) {
  const states = new Map([...new Set(recipients.map(address).filter(email))].map(x => [x, null]));
  for (const event of events) {
    const recipient = address(event.recipient);
    const status = event.eventType;
    if (!states.has(recipient) || !Object.hasOwn(priority, status)) continue;
    const previous = states.get(recipient);
    // A terminal outcome must never be regressed to a deferred event.
    const rank = priority[status], oldRank = previous ? priority[previous.eventType] : 0;
    const later = !previous || event.occurredAt > previous.occurredAt ||
      (event.occurredAt === previous.occurredAt && String(event.eventId) > String(previous.eventId));
    if (!previous || (rank > 1 && oldRank === 1) ||
      (rank > 1 && oldRank > 1 && (rank > oldRank || (rank === oldRank && later))) ||
      (rank === 1 && oldRank === 1 && later)) states.set(recipient, event);
  }
  const results = [...states].map(([recipient, event]) => ({ recipient, status: event?.eventType || 'accepted' }));
  const statuses = results.map(r => r.status);
  const status = results.length === 0 ? 'accepted' :
    statuses.includes('complained') ? 'complained' :
    statuses.includes('bounced') ? 'bounced' :
    statuses.includes('failed') || statuses.includes('rejected') ? 'failed' :
    statuses.every(s => s === 'delivered') ? 'delivered' :
    statuses.includes('delayed') ? 'delayed' : 'accepted';
  return { status, recipients: results };
}
