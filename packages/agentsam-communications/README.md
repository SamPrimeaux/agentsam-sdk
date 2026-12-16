# AgentSam Communications

Provider-neutral, account-scoped communications infrastructure for AgentSam.

**Architecture:** the SDK package supplies reusable transport contracts and adapters; the Local Studio Worker owns authenticated APIs, account authorization, provider grants, durable execution, canonical mailbox persistence, and provider ingress. The human-facing Mail workspace and agent mini-mailboxes are clients of the same account-owned records.

## SDK imports

```js
import {
  createCommunications,
  createResendEmailAdapter,
  createCloudflareEmailAdapter,
  createGmailMcpEmailAdapter,
  createPlatformEmailAdapter,
  createCallbackEmailAdapter,
  createNotificationOutboxStore,
} from "@inneranimalmedia/agentsam-communications";
```

## Providers

- **Cloudflare Email Service** via `createCloudflareEmailAdapter({ sendEmail })`. The host injects the Worker `send_email` binding. Provider/domain authorization and verified-sender checks stay in the host.
- **Resend BYOK** via `createResendEmailAdapter({ getApiKey, fetchImpl })`. The host resolves the current account's secret and verified sender.
- **Gmail** via `createGmailMcpEmailAdapter({ sendMessage })`. The host binds the callback to the approved connected Gmail account; the SDK does not acquire OAuth grants or store tokens.
- **InnerAnimalMedia platform mail** via `createPlatformEmailAdapter({ sendMessage })`. This is session-scoped platform notification delivery, not arbitrary customer mail.
- **Other providers** via `createCallbackEmailAdapter({ id, send })`.

The shared email contract supports To/CC/BCC, reply-to, provider headers, threading headers, and attachments. Attachments are passed as base64 content to the adapter; the host is responsible for loading authorized attachment objects from storage. Provider IDs are required before a send is reported as accepted.

The host selects the provider explicitly. There is **no automatic provider fallback**: switching providers after an ambiguous send risks duplicate messages and unauthorized sender changes.

## Host example

```js
const messaging = createCommunications({
  providers: [cloudflare, resend, gmail],
  authorize: ({ context, providerId, action }) =>
    hostPolicy.canSend({ accountId: context.accountId, actorId: context.actorId, providerId, action }),
  selectProvider: ({ context, requestedProvider }) =>
    hostConfig.selectAuthorizedEmailProvider({ accountId: context.accountId, requestedProvider }),
  resolveSender: ({ context, providerId }) =>
    hostIdentity.resolveVerifiedSender({ accountId: context.accountId, providerId }),
  outbox: createNotificationOutboxStore(db),
});

await messaging.sendEmail({
  context: { accountId: verifiedAccountId, actorId },
  providerId: "cloudflare-email",
  to: ["recipient@example.com"],
  cc: ["copy@example.com"],
  subject: "Project update",
  text: "The update is ready.",
  purpose: "project.update",
});
```

Host code must supply the authenticated account and authorizer. Do not trust an account ID or sender ID supplied only by a request body.

## Persistence and execution boundaries

- `accounts.id` owns providers, addresses, messages, threads, events, attachments and webhook endpoints. `account_memberships` determines who may act.
- `email_addresses` is the canonical sender/mailbox registry; `email_domain_providers` records provider configuration and verified capabilities.
- `email_logs`, `email_threads`, `email_events`, `email_attachments` and `email_labels` are the canonical mailbox records.
- D1 stores metadata and relationships. The Worker `COMMUNICATIONS` R2 binding stores raw MIME, large message bodies and attachment objects. It is deliberately separate from the short-retention `ARTIFACTS` bucket.
- `notification_outbox` remains the notification intent/receipt ledger; it is not the canonical mailbox or a substitute for the Communications queue.
- `agentsam-queue-control` owns queue envelopes, leases, retries and dead-letter behavior. Communications uses its own logical queue and does not reuse the ACP agent-run consumer.
- A timeout after a provider may have accepted a message is recorded as **unknown**. It is not blindly resent and does not silently fall back to another provider.

## Local Studio Worker implementation status

Implemented in the communications workstream:

- `GET /api/mail/addresses` and `POST /api/mail/messages` under authenticated account context.
- Durable `communications.email.send` queue dispatch.
- Cloudflare `send_email` binding for outbound delivery.
- Native Cloudflare Email Routing `email()` handler for inbound MIME, message/thread persistence, attachment storage and unowned-recipient quarantine.
- Resend outbound adapter and Gmail MIME send adapter.
- Generic Webhook Operations APIs, signed outbound delivery, test delivery and attempt history are implemented separately under `/api/operations/webhooks`.
- Account-scoped `GET /api/mail/operations` exposes provider readiness, delivery events and communications queue state to Operations; `POST /api/mail/operations/queue/:jobId/retry` creates an idempotent recovery attempt for definitive failed outbound sends only.

Still not production-ready:

- The `agentsam-communications` R2 bucket must be provisioned and its retention policy reviewed before deploying the new binding.
- Cloudflare domain onboarding, DNS verification and inbound routing must be completed against a real authorized domain.
- Resend inbound delivery callbacks and Gmail Pub/Sub watch renewal/history synchronization are not yet connected to the Local Studio mailbox runtime. The CMS Resend receiver is a donor implementation, not proof that the Local Studio mailbox is wired.
- **Work → Mail** is wired to the canonical account mail APIs for mailbox selection, thread listing/reading, compose/reply threading, archive and star. It remains an initial functional pass: drafts, forward, labels, actual attachment upload/download, pagination/search, richer thread rendering and agent mini-mailbox workflows remain.
- **Operations → Email** is the separate infrastructure control plane. It owns Cloudflare domain/routing controls plus cross-provider readiness, delivery activity, communications queue visibility and safe recovery actions. It reads the same account-owned mail ledger and queue; it does not create a second mailbox or transport.
- Work Mail does not manage DNS or infer provider readiness from an OAuth grant. It links infrastructure tasks to the Email Operations surface.
- Incoming email has not yet been connected to the internal workflow/agent trigger pipeline.
- Production end-to-end acceptance across Cloudflare, Resend and Gmail has not been run.

Do not describe a provider, mailbox, route or capability as connected/healthy merely because an OAuth grant, installation row or database record exists. A provider is ready only after its supported send/receive/event/recovery paths pass real acceptance tests.

## Notification outbox

The optional SDK outbox uses the existing `notification_outbox` table from `migrations/runtime/0010_agentsam_notifications.sql`. It records intent and confirmed provider acceptance/failure with account-scoped reads and transitions. It stores attachment metadata, not base64 attachment bodies. Hosts must enforce retention and data-protection policies.

The SDK package does not own provider credentials, OAuth, inbound webhook verification or the hosted mailbox database. The CMS app has a separate Resend webhook receiver; Local Studio's native Cloudflare `email()` handler is distinct from an HTTP webhook route. There is no general Local Studio `/api/email/inbound` or bare `/api/webhooks/resend` route.
