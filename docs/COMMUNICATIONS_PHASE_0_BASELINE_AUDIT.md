# AgentSam Communications — Phase 0 Repo-Side Baseline Audit

**Date:** 2026-12-15 · **Audited at:** `main` `00f2cda5` (2026-12-15 13:55 CST, #1150), fast-forwarded from `851b533a` (Dec 14, #1088) — 64 commits landed between. Clone working tree clean before and after.
**Method:** static inspection only. Nothing in the clone was run, installed, built, or tested. Every claim below cites a file. Production state is explicitly out of scope and listed in §10.
**Scope:** the Phase 0 gate from the AgentSam Communications plan (agent mini-mailbox + dedicated Mail workspace + Webhooks operations plane, one account-owned mail system across Cloudflare/Resend/Gmail). This report is the repo-side half of Phase 0, written to hand to the iMac session.

## Implementation update — 2026-12-15

The original sections below are the point-in-time repo audit that preceded implementation. This update records what has since been built on feat/agentsam-communications-platform-20261215 in the dedicated worktree /Users/samprimeaux/agent-worktrees/agentsam-communications-20261215. It does not claim production deployment or production acceptance.

### Implemented in the feature worktree

- **Migration 1474 candidate:** replaces the unsafe deferred 1437 draft with a forward-only data-preserving migration. It creates the canonical account-owned mail schema, carries forward available message/thread/event/attachment/label history, seeds Cloudflare alongside Resend provider rows, adds provider references for Gmail mailbox identities, and quarantines unresolved inbound ownership. The synthetic migration test passes. Production schema/row-count reconciliation is still required before applying it.
- **Agent Identity:** the Local Studio handler now reads/writes email_addresses and email_domain_providers, retains the professional_emails collision guard while it remains live, and keeps reservation distinct from verified/active mailbox state. Its migration/identity tests pass.
- **Provider contract:** Cloudflare Email Service adapter added; Resend now supports CC/BCC, provider headers and attachments; shared service accepts threading headers and attachments; Gmail send builds MIME with HTML/text alternatives, CC/BCC, attachments and reply headers. Provider selection remains explicit and there is no fallback after an ambiguous send.
- **Initial hosted mail runtime:** GET /api/mail/addresses, POST /api/mail/messages, GET /api/mail/threads, GET /api/mail/threads/:id, PATCH /api/mail/messages/:id, the separate durable communications logical queue, a scheduled queue drain, and the native Cloudflare Worker email() ingress handler are now present. Cloudflare inbound messages are parsed with PostalMime, persisted to the canonical ledger, attachments/raw MIME go to the dedicated R2 binding, and unowned recipients are quarantined.
- **Work Mail integration:** the initial Work surface is wired to the canonical account mail APIs for address selection, thread listing/reading, outbound compose, reply threading, archive and star. It uses theme variables rather than a hard-coded white canvas; attachment display is metadata-only at this stage.
- **Webhook Operations:** /api/operations/webhooks is now backed by account-scoped APIs, vault-backed signing secrets, endpoint CRUD/lifecycle, test delivery, delivery receipts/history, and a separate durable webhooks queue. email.sent, email.received, workflow.completed and workflow.failed are in the event catalog; mail and workflow completion/failure paths now emit the corresponding outbound events.
- **UI:** Operations uses theme tokens (background/card/foreground/border/muted tokens); no hardcoded white page background. Basic/Bearer credentials use the provider-style Authorization header row and no longer instruct ordinary users to encode Base64 themselves.

### Verification completed

- 40 targeted tests pass across migration 1474, agent identity, communications adapters/outbox, queue control, and webhook operations.
- Changed Worker modules pass node --check; the new email runtime bundles in an isolated esbuild check.
- The Operations page has no file-local TypeScript errors in the attempted project check.

### Execution priority revised — 2026-12-16

1. **Preserve and reconcile production mail data.** Establish real schemas, ownership and row counts before any production migration. This safety gate cannot be skipped.
2. **Communications infrastructure — finish inbound and outbound email.** Complete the provider-neutral runtime on the existing communications logical queue and canonical mailbox/message contracts. Do not introduce a second email queue, provider-specific message ledger, or duplicate message schema.
   - Outbound already has durable communications.email.send queue dispatch, shared Resend/Cloudflare/Gmail adapters, account-scoped provider resolution, bounded retry and dead-letter handling. Acceptance still needs to prove provider idempotency/unknown-delivery handling, receipts and real send paths.
   - Cloudflare inbound currently parses and writes directly to the canonical mailbox tables from the Worker email() handler; it bypasses the Communications queue.
   - Resend inbound is still implemented only in the CMS donor receiver, which writes the legacy mail_messages table and uses environment credentials. It is not connected to the Local Studio canonical mailbox runtime or account Vault.
   - Gmail has an OAuth/send path and a metadata-only list helper, but no canonical inbound history synchronization or push/watch renewal.
   - All provider ingress must converge on email_logs, email_threads, email_events and email_attachments; Work Mail must continue using the existing WorkMailMessage / WorkMailThread read contracts. Use the existing agentsam-queue-control communications queue for asynchronous ingress and egress work.
3. **Webhooks fully operational.** Keep Gate 4 promoted to a top-level acceptance priority, immediately after the communications runtime foundation. Complete Operations UI/API lifecycle, durable signed dispatch, receipts, retries/backoff, deduplication, secret rotation, account isolation and real destination acceptance. Validate actual event producers, not just endpoint CRUD or test-button success. Use the existing webhooks logical queue and canonical agentsam_webhooks registry; do not create a parallel event system.
4. **Finish Work Mail and agent mailboxes.** Complete drafts, reply/forward, labels, pagination/search, actual attachment download/upload, richer thread rendering and companion mini-mailbox workflows on the same canonical mailbox records.
5. **Complete Lifecycle/workflow integration.** Connect inbound communications and application events to the canonical hook/runtime contracts; do not add local copies of hook schemas, event constants or execution protocols.
6. **Run full acceptance and ship.** Resolve dependency/build mismatches, test real providers and production isolation, then PR, merge, deploy and verify.

### Contract/dependency finding — 2026-12-16

AGENT_HOOK_DEFINITION_SCHEMA was already defined in packages/agentsam-contracts/src/hooks.ts and re-exported by the canonical package entry point. The failing runtime import was caused by a stale generated @inneranimalmedia/agentsam-contracts package copy in the Local Studio backend. Rebuilding the source package and refreshing that local dependency restores the existing export; the hook-runtime and contract tests now pass. No duplicate constant or compatibility shim was added.

The workflow-runtime test then exposed a separate package-version mismatch: Local Studio backend is pinned to @inneranimalmedia/agentsam-sdk 2.6.18, while the repository's current SDK source is 2.6.20 and exports executeHostedPrimeTechProcedure from src/plugins/index.js. Resolve the dependency/build alignment against the canonical SDK package; do not stub or reimplement that function in the worker.

### Inbound and Gmail runtime update — 2026-12-16

- Cloudflare native email ingress now stores the original RFC822 message and publishes a communications.email.ingest job. It no longer parses/writes mailbox rows inline.
- Resend inbound/outbound callbacks now terminate on Local Studio, verify account-scoped Svix signing secrets resolved through the existing provider Vault connection, and publish jobs to the same durable communications queue. Unmapped/ambiguous inbound recipients are retained in the existing ingress quarantine. Legacy CMS webhook URLs now forward the original signed request bytes and headers to the AgentSam Worker instead of writing the legacy mail_messages ledger; newly advertised URLs target AGENTSAM_PUBLIC_URL (default https://agentsam.inneranimalmedia.com).
- Both Cloudflare and Resend ingestion converge on one canonical persistence function for email_logs, email_threads, email_events and email_attachments. Resend attachments are downloaded through the receiving attachments API and stored in the existing Communications R2 bucket.
- Gmail mailbox links now retain the OAuth owner and initialize durable sync state. The scheduled Worker enqueues paged full/incremental Gmail sync work; the consumer uses Gmail history for incremental updates, imports sent and received messages/attachments, updates read/star/archive labels, and falls back to a full sync when Gmail returns an expired-history 404. This is scheduled history polling; Pub/Sub push-watch provisioning/renewal is not included in this pass.
- Resend outbound sends now include a stable provider idempotency key derived from the canonical account/message ID. Gmail send HTTP 5xx/network outcomes are treated as unknown rather than blindly retried because the Gmail send API has no matching idempotency key. Resend delivery callbacks update canonical status and event history for sent, delivered, delayed, bounced, complained, failed, opened and clicked events.
- Targeted acceptance: 60 tests pass across migration 1474, Cloudflare/Resend ingress, Gmail full/history sync, all three outbound provider dispatch paths, provider-connection Vault storage, webhook delivery and queue retry/lease contracts. The legacy CMS forwarding test also passes. Changed Worker/CMS modules pass node --check and git diff --check.
- These changes are repository implementation only. The Worker has not been deployed, production webhook secrets have not been checked, no live Gmail/Resend send or receive was performed, and migration 1474 has not been applied to production.

### Remaining gates — not yet complete

- The COMMUNICATIONS R2 binding is declared as agentsam-communications, but bucket provisioning/retention has not been verified. The EMAIL send_email binding is declared; neither has been deployed.
- Cloudflare domain onboarding, DNS verification, sender authorization and inbound routing still require real account configuration and acceptance.
- The new Work Mail integration is an initial functional pass, not a finished mailbox: drafts, forward, labels, actual attachment download/upload controls, pagination/search, richer thread rendering and agent mini-mailbox workflows remain.
- Gmail Pub/Sub push-watch provisioning and renewal remain outstanding; scheduled Gmail history polling and expired-cursor recovery are implemented. Production acceptance must verify the actual scheduled cadence and account-owned Resend webhook-secret references.
- Inbound email is persisted and emitted as a webhook event, but internal workflow/agent triggers and the separate Lifecycle-backed hooks host remain outstanding.
- No production migration was applied, no email was sent, no R2 bucket was created, no Worker was deployed, and no PR was merged.
- Full Wrangler dry-run remains blocked by pre-existing checkout build inputs outside this workstream (missing ecommerce @jsquash modules/WASM, SDK package export aliases, and generated .output/server/index.mjs). The frontend project typecheck is also blocked by pre-existing missing generated files and the SDK sam/background export; the modified Operations page itself did not appear in those errors. The stale installed contracts package was rebuilt/refreshed and its hook contract/runtime tests now pass; the workflow-runtime test exposes the separate backend SDK 2.6.18 vs repository source 2.6.20 export mismatch recorded above.

---

## Headline findings

1. **The legacy surface is small and concentrated.** The canonical 1437 tables (`email_addresses`, `email_domain_providers`, `email_threads`, `email_events`) have **zero runtime consumers** — they exist only in the deferred migration and its test. The only runtime code touching legacy mail tables is `studio-agent-identity.js` (agent reservations) and the CMS app's donor mail (`mail_messages`/`mail_mailboxes`). Reconciliation is a bounded job, not a repo-wide excavation.
2. **The legacy mail tables were never created by this repo's migrations.** `domains`, `resend_emails`, `email_routing`, `email_routing_rules`, `email_logs`, `email_attachments`, `email_labels`, `email_threads`, `email_events`, `received_emails`, `mail_messages`, and `mail_mailboxes` have no `CREATE TABLE` anywhere in the repo. They exist in production D1 with provenance outside this migration chain (only test fixtures describe their shape). Their real schemas and row counts can only come from production (§10).
3. **Migration 1437 is correctly deferred and documented as unsafe** (`migrations/deferred/README.md`), and its test is broken: it loads the migration from the non-deferred path, so it cannot run at all. The fixture also never populates attachments/labels/threads/events or `received_emails`, so the history-loss paths are untested.
4. **The Resend inbound discrepancy is resolved repo-side:** the real Resend webhook routes live in the CMS app worker (`/api/webhooks/resend/inbound`, `/api/webhooks/resend/outbound`, legacy `/api/agentsam/webhooks/resend`). The communications README's `/api/email/inbound` and `/api/webhooks/resend` are implemented **nowhere** — they appear only in the README and as fixture rows in the Operations preview page. The README claim is documented-but-not-implemented and should be corrected.
5. **`OperationsControlPlanePage.tsx` is now in main** (683 lines, recovered in `b1f03462` #1099, routed at `/admin/operations`). It is honestly self-labeled: "Audit preview · not live telemetry," "local design preview," controls announce that no provider call was made. The Dec 14 "uncommitted on iMac" flag is closed.
6. **No queue consumer, no `email()` handler, no `send_email` binding exists anywhere in the repo.** The local-studio Worker exports `fetch` + `scheduled` only; the every-minute cron drains the D1-backed ACP queue. Communications has no dispatch path yet — consistent with the plan, and the cron pump is an existing pattern to extend or deliberately not reuse.
7. **Hooks convergence is mostly merged; the wip branch still holds unique work.** Migrations 1461/1469 and `studio-hooks.js`/`studio-hook-runtime.js` are in main (D1-backed dispatch, no Durable Object, no alarm, no Lifecycle). Branch `wip/hooks-account-ownership-preservation-20261215` has 2 commits not in main and is 31 behind — do not prune without diffing the preservation commit.

---

## 1. Baseline

- `main` at audit: `00f2cda5ea7b8c479876b2e9345c84cb3e0135ed`, 2026-12-15 13:55 CST, "local-studio: retire /ship route; terminal prompts link to Settings > Keys (#1150)".
- Previous audit point: `851b533a` (Dec 14). 64 commits between; communications-adjacent landings include hooks convergence (#1142, #1136, `88a3ae60` "let Wrangler own hook migration ledger"), webhook control-plane recovery (`b1f03462` #1099), plugin OAuth lifecycle repairs (#1106–#1125), Work projects CRUD (#1147/#1148).
- Active migration ledger now runs to `1470_identity_auth_observability.sql`. Deferred drafts: `1436`, `1437` only.
- Remote branches: 21, including `wip/hooks-account-ownership-preservation-20261215` (see §8). No `feat/webhook-control-plane-*` branch remains on the remote (recovered into main).

## 2. Architecture inventory — packages & consumers

### 2.1 `packages/agentsam-communications` (v2.6.19)

Exports (`src/index.js`): `createCommunications`, `createResendEmailAdapter`, `createPlatformEmailAdapter`, `createGmailMcpEmailAdapter`, `createCallbackEmailAdapter`, `createNotificationOutboxStore`, iMessage channel/pump/daemon client, push channel + VAPID helpers. Subpath exports: `./adapters`, `./outbox`, `./samspeaks`, `./imessage`, `./push`.

Adapter contracts (`src/adapters.js`, 104 lines):
- **Resend**: `POST https://api.resend.com/emails` with `from`, `to[]`, `subject`, `html`, `text`, `reply_to`. **No CC/BCC, no attachments, no threading headers, no tags** anywhere in the package. Host resolves per-account API key and verified sender.
- **Gmail MCP**: host-injected `sendMessage` callback; SDK owns no OAuth or tool schema.
- **Platform**: session-scoped; rejects caller-controlled `to`/`from`/`replyTo`. Notifications only, not customer mail.
- **Callback**: generic provider contract (SES/Postmark/etc.). No Cloudflare adapter exists.
- Result contract is already truthful: missing provider ID → `provider_delivery_unconfirmed`, `retryable: false`. No automatic provider fallback, by design and documented.
- README limitations are accurate and explicit: no automatic queue consumer, no failed/unknown-delivery retry scheduler, no general inbound mailbox API, no Gmail OAuth flow, no SMS, no marketing consent. One README claim is **false against the repo**: Resend inbound at `/api/email/inbound` + `/api/webhooks/resend` (see §6).

In-repo consumers: `apps/local-studio/backend/worker/resend-provider.js`, `notify-host.js`, `index.js`, `apps/samspeaks/server.ts` (+ tests). Note `notify-host.js` wires the outbox to **iMessage + push** channels (claim/complete/fail pump); email sending goes through `resend-provider.js` directly, not through `createCommunications` in the worker path found.

### 2.2 Notification outbox

- Schema: `migrations/runtime/0010_agentsam_notifications.sql` (`notifications` + `notification_outbox`, channels `in_app|email|push|imessage|system|sms|webhook`), reshaped by `0014_notification_outbox_channels.sql`.
- Store: `createNotificationOutboxStore(db)` (`src/outbox.js`) — pending → claim → confirmed acceptance/failure, `account_id` on reads/transitions, rendered content stored in the outbox row.
- No automatic consumer: iMessage is pumped via `notify-host.js` claim endpoints; email has no pump.

### 2.3 `packages/agentsam-queue-control`

Real package: contracts, control-plane, dispatch (handler registry), policy, topology, adapters for Cloudflare Queues / memory / SQLite, job-envelope schema, 3 test files. **No communications handlers are registered anywhere** — `communications.email.*` job types do not exist in the repo. `agentsam_queue_job` is referenced by ACP runtime (`migrations/1390`, `acp-execution-host.js`, `src/acp/queue-executor.js`, queue-control SQLite adapter) — the ACP consumer is the only queue consumer, and it is D1/cron-driven, not a Cloudflare Queues consumer (no queues binding in any wrangler config, §6).

### 2.4 `packages/agentsam-vault`

Real: credential contracts, crypto (AES-GCM, classify), provider registry, runtime resolvers (`resolveAccountCredential`, `resolveAccountCredentialById`, `storeAccountCredential`, `resolveAccountOAuthCredential`), 8 test files. `user_secrets` is referenced by 5 non-test worker files. Signing-secret refs in `agentsam_webhooks` point at `user_secrets` (§7).

### 2.5 Mail surface (Work)

`packages/agentsam-work/src/frontend/surfaces/MailSurface.tsx` (411 lines), props-driven, no fetch in component. Verified state:
- Folders inbox/starred/sent/archived; **sent and archived always render empty** (`MailSurface.tsx:42`: `if (folder === "sent" || folder === "archived") return false;`).
- Compose: to/subject/body only. Star/archive actions wired through host callbacks. Body renders `selected.body || selected.preview`.
- **No thread view, no attachments UI, no reply/forward.**
- Host contract is real: `WorkProduct.tsx` passes `host.selectMailConnection/connectMail/disconnectMail/archiveMail/starMail/sendMail`; local-studio implements them in `frontend/src/components/work/work-host.ts` against `/api/mail/send`, `/api/mail/email/:id` (PATCH), `/api/work/gmail/oauth/start|disconnect`.
- Data: `work-service.js` snapshot loads Gmail via `loadGmailMessages` — **`maxResults=24`, `format=metadata`, headers From/To/Subject/Date only** (`gmail-service.js:453-462`). Metadata, not bodies; first 24 inbox messages only.
- A **Cloudflare mail connection card** is synthesized in `work-service.js:93` (`loadCloudflareMailConnection`) from plugin OAuth grant scopes — capabilities `email.sending/routing/security` derived from granted scopes, status `connected` unless `auth_error`. There are no mail operations behind it; it is a scope-derived connection display, not a transport. Truthful as far as it goes, but it must not be read as "Cloudflare mail works."

### 2.6 Gmail service

`apps/local-studio/backend/worker/gmail-service.js` (543 lines): OAuth begin/callback, grant persistence (legacy-grant recognition, never silently adopted), connections list/status, `loadGmailMessages` (24 metadata), `mutateGmailMessage`, `sendGmailMessage`, disconnect. **No Pub/Sub, no `users.watch`, no history sync** — the strings do not appear in the file. Push renewal/sync is entirely unbuilt, as the plan assumed.

### 2.7 Agent identity

- UI: `packages/agentsam-settings/src/frontend/agent-identity-surface.tsx` (106 lines) — reserve/release pending reservation, domain select with canSend/canReceive display, honest copy ("Address reserved. Inbound routing and sender verification are not complete; mail is not active."). No inbox.
- Handler: `apps/local-studio/backend/worker/studio-agent-identity.js` (67 lines) — account ownership via active membership (owner/admin), reads legacy `domains.can_send/can_receive/resend_verified`, collision-checks `resend_emails` + `professional_emails` + `email_routing` + `email_routing_rules`, inserts `agentsam_agent_mailboxes` at `status='pending_routing'` + a `notifications` row. **`professional_emails` is a fifth legacy registry** not named in the plan; only this handler and its test reference it.
- Schema: migration `1428_agent_identity_mail.sql` creates `agentsam_agent_appearance`, `agentsam_agent_mailboxes` (statuses `pending_routing|pending_verification|active|paused|disconnected|error`, `UNIQUE(account_id, agent_id)`, address `COLLATE NOCASE UNIQUE`) and seeds 5 lifecycle `email_templates` (created / sender-verify / verified / disconnected / action-required) — worth retaining per plan.

### 2.8 CMS donor mail

`apps/ecommerce-cms-agentsam/`: `backend/admin/mail.js` (508 lines — settings, mailbox list, message list, per-message access check, `hydrateInboundMessage`, send preview, Resend status), `backend/lib/mail-mailboxes.js` (92 — access parse/check, mailbox resolution, message→mailbox matching), `backend/webhooks/resend.js` (267 — Svix-verified inbound + outbound channels, durable event recording), `backend/lib/resend.js` (188 — send, webhook verify, `fetchReceivedEmail`, domain status), `frontend/static/js/mail.js` (608). Routes registered in `backend/index.js:164-172`. This is the most mature mail code in the repo and the correct donor. Its model (`mail_messages`/`mail_mailboxes`) has **no CREATE TABLE in the repo** — production provenance only. No dedicated tests for CMS mail (only `backend/webhooks/completeful.test.mjs` nearby).


## 3. Migration 1437 — application state and analysis

**Location/state:** `apps/local-studio/backend/migrations/deferred/1437_provider_neutral_mail_core.sql` (415 lines), one of two deferred drafts. `deferred/README.md` states plainly: "not safe to apply as drafted; it drops legacy email tables (including attachment, label, thread and event data) without a complete preservation/migration path. Do not apply these drafts. Rework them into data-preserving migrations with the matching application consumers, then assign new migration numbers after the active migration ledger." Nothing in deploy or runner config references `deferred/` or 1437: the Postgres applier (`apps/local-studio/scripts/migrate.mjs`) reads `backend/migrations/` non-recursively, and the deferred folder sits outside Wrangler's D1 migration directory. **Whether 1437 (or any equivalent) was ever applied to a production database is not verifiable from the repo** (§10). Note: 1437 lacks the `-- agentsam-engine: d1` tag that 1436 carries — if it were ever moved into `migrations/` as-is, the Postgres applier would treat it as Postgres-eligible. Tag it in the rework.

**What it does, in order:**
1. `domains`: renames `account_id` → `cloudflare_account_id`, adds application `account_id` FK; derives ownership from `account_cloudflare_resources` zone grants, **exactly-one-account only** — ambiguous/unmapped domains stay `NULL` (unresolved preserved, per constraint). Good.
2. Creates `email_domain_providers`; seeds **Resend rows only**, derived from `domains` + `resend_emails` verification/capability columns. No Cloudflare provider rows.
3. Renames `resend_emails` → legacy, creates `email_addresses` (agent_id FK, `address_type`, `route_kind`, `route_config_json`, one-active-agent partial unique index, global `address COLLATE NOCASE UNIQUE`), folds in routing payloads from `email_routing`/`email_routing_rules` as JSON.
4. **Drops `email_attachments`, `email_labels`, `email_threads`, `email_events` with no copy**, then recreates all four provider-neutral.
5. Renames `email_logs` → legacy, recreates it (direction, provider, connection_id, email_address_id, agent_id, thread_id, body_storage_key, read/starred/archived/category/has_attachments), copies rows, drops legacy.
6. Drops `email_routing`, `email_routing_rules`, `resend_emails__1437_legacy`, `agentsam_agent_mailboxes` (comment asserts it is "empty in production" — unverifiable here).
7. Drops `domains.resend_verified/resend_region/resend_added_at/can_send/can_receive`.

**History-loss and correctness defects (repo-verifiable):**
- Attachments/labels/threads/events history is destroyed (step 4). Legacy fixtures show those tables FK to **`received_emails(id)`** — the legacy inbound message table — which 1437 never reads or migrates. Inbound history has no path into the new ledger.
- `email_logs` copy forces `direction='outbound'` for every row, resets `is_read=1, is_starred=0, is_archived=0, category='primary', has_attachments=0`, and does not copy `thread_id`, `body_storage_key`, or `agent_id`. Account ownership is `user_id` only where it matches `accounts.id`, else `NULL` (unresolved preserved — correct behavior, but reporting must expect NULLs).
- Routing fold uses `LIMIT 1` joins: multiple `email_routing`/`email_routing_rules` rows per address lose all but one; routing rows whose address has **no** `resend_emails` row are dropped entirely in step 6. The inline comment ("Their rows were all matched to existing address records") is asserted, not enforced or checked.
- Global `address COLLATE NOCASE UNIQUE` on `email_addresses` will fail the copy if legacy holds case-duplicates or the same address under multiple tenants (`legacy_tenant_id` is preserved but uniqueness ignores it).
- New unique index `(provider, external_message_id)` on `email_logs` can fail the copy on legacy duplicates.
- `professional_emails` is untouched and unmentioned — it remains a live collision registry for the identity handler.

**Test:** `apps/local-studio/backend/worker/email-schema-migration.test.mjs` loads `../migrations/1437_provider_neutral_mail_core.sql` (line 6) — the non-deferred path — so it throws before asserting anything. Fixture is one account/domain/address/message; attachments/labels/threads/events are created **empty**, `received_emails` is never created (its absence assertion is vacuous), `agentsam_agent_mailboxes` is empty. No duplicate, multi-route, unmapped-address, or inbound cases. The test proves the happy path shape only, once the path is fixed.

## 4. Legacy-table consumer inventory

Whole-repo grep (excluding `node_modules`/`.git`), every file referencing each symbol. "Side" = legacy (pre-1437) vs canonical (1437) model.

| Symbol | Side | Files (runtime bold) | Read/Write |
|---|---|---|---|
| `agentsam_agent_mailboxes` | legacy | **`worker/studio-agent-identity.js`**, `migrations/1428`, `deferred/1437`, migration test | handler reads + inserts + deletes (pending only) |
| `email_addresses` | canonical | `deferred/1437`, migration test | **no runtime consumers** |
| `email_domain_providers` | canonical | `deferred/1437`, migration test | **no runtime consumers** |
| `email_logs` | both | `deferred/1437`, migration test, `backend/server/work/README.md` (doc mention) | **no runtime consumers in repo** |
| `email_threads` | canonical | `deferred/1437`, migration test | **no runtime consumers** |
| `email_events` | canonical | `deferred/1437`, migration test | **no runtime consumers** |
| `email_attachments` | both | `deferred/1437`, migration test, server/work README | **no runtime consumers in repo** |
| `email_labels` | both | `deferred/1437`, migration test, server/work README | **no runtime consumers in repo** |
| `received_emails` | legacy | migration test only (FK fixtures) | **no runtime consumers in repo** |
| `resend_emails` | legacy | **`worker/studio-agent-identity.js`** (collision check), `deferred/1437`, tests | read |
| `email_routing` | legacy | **`worker/studio-agent-identity.js`** (collision check), `deferred/1437`, tests | read |
| `email_routing_rules` | legacy | **`worker/studio-agent-identity.js`** (collision check), `deferred/1437`, tests | read |
| `professional_emails` | legacy | **`worker/studio-agent-identity.js`** (collision check), identity test | read |
| `domains.can_send/can_receive/resend_verified` | legacy | **`worker/studio-agent-identity.js`** (`domains()`), tests | read |
| `pending_routing` | legacy status | **`worker/studio-agent-identity.js`**, `packages/agentsam-settings/.../agent-identity-surface.tsx`, `migrations/1428`, tests | read/write |
| `mail_messages` | CMS donor | **`cms backend/admin/mail.js`**, **`backend/webhooks/resend.js`**, **`backend/admin/growth.js`** (insert) | read/write |
| `mail_mailboxes` | CMS donor | **`cms backend/lib/mail-mailboxes.js`**, **`backend/admin/team.js`** (insert), `apps/resend/agentsam.package.json`, `repository.contracts.json` | read/write |

Takeaways: (a) the canonical schema is greenfield — no code to migrate, only code to write; (b) the only local-studio runtime consumer to refactor for 1437 is `studio-agent-identity.js` (plus its UI status strings); (c) the CMS donor is self-contained in its app — extraction, not in-place migration; (d) `email_logs`/`received_emails` writers, if any exist, live outside this repo (deployed Worker or another service) — production must answer who writes them today (§10).

## 5. Provider configuration matrix (repo-side)

| Provider | Declared/scaffolded | Runtime code | Missing |
|---|---|---|---|
| **Cloudflare** | Permission pack `cloudflare-media-messaging` fully seeded in `migrations/1404` (email-routing-address/rule/account-rule/suppression read+write, email-sending read+write, email-security + DMARC; capabilities `cloudflare.email.routing/sending/security`); OAuth client config seeded; scope-derived connection card in Work (§2.5) | OAuth grant resolution (`listPluginOAuthGrants`); **no email adapter, no `send_email` binding in any wrangler config, no `email()` handler anywhere** | Adapter, binding, routing-rule provisioning, domain onboarding |
| **Resend** | Plugin registry `1368`, vault runtime `1425` (account-vault credential, verified sender required, approval required for send, metadata honestly records `inbound_webhooks: not_wired_in_local_studio`), tool lane `1442` | SDK adapter (narrow contract, §2.1); `resend-provider.js` account connection resolution + connection test; CMS donor send/verify/inbound | General mailbox sender (current path is notification-scoped), inbound in local-studio, CC/BCC/attachments/threading |
| **Gmail** | Plugin tools `1353`, OAuth routes `1399`, grants unified `1438` | `gmail-service.js` OAuth + 24-metadata list + mutate + send + disconnect; SDK Gmail-MCP callback adapter | Pub/Sub watch/renewal/history sync, full bodies, threads, attachments |
| **iMessage** | Tool registry entries (`1441` push; iMessage channel in communications package) | Channel + pump + daemon client (`imessage.js`), notify-host wiring, approval-reply parsing | Plugin-catalog parity check is a UI/catalog matter; transport exists |
| **Push** | `notification.push` tool + `web-push` plugin key (`1441`) | `push.js` VAPID + encryption + channel, notify-host wiring | — |

OAuth authority: migration `1438` rebuilds `agentsam_plugin_oauth_grants` (v2) with `credential_authority='agentsam_plugin_oauth_grants'`; `1440` provider catchup. Credential resolution runs through vault resolvers + `provider-credential-runtime.js`. Actual grants, selected Cloudflare account, and granted scopes are production state (§10).


## 6. Infrastructure / deployment map (repo-side)

**Local-studio Worker** (`apps/local-studio/backend/wrangler.jsonc`, name `agentsam-sdk`):
- Bindings: D1 `DB`, Hyperdrive, R2 `WEBSITE_ASSETS` / `CMS_CONTENT` / `CAD_PROJECT_ASSETS` / `ARTIFACTS`, Assets, `AGENTSAM_ACTIVITY`, `AGENTSAM_WAI`, service bindings (`EXECOS`, `PLUGIN_CATALOG`, `PTY_SERVICE`, `LOADER`), `CanvasWorkflow` (Cloudflare Workflows).
- **No queues binding, no Durable Objects, no `send_email` binding.** Entry (`worker/index.js`) exports `fetch` + `scheduled` only — no `queue` consumer, no `email()` handler (none exists anywhere in the repo).
- Cron `* * * * *`; `scheduled` drains the D1-backed hosted ACP queue (`drainHostedAcpQueue`). This is the existing durable-pump pattern; communications currently has no equivalent pump.
- R2 is available for raw MIME/attachments (four buckets; none is mail-designated — a bucket/prefix decision is needed, not new infrastructure).

**Go worker** (`apps/agentsam-go-worker/wrangler*.jsonc`): Container + Durable Object `AgentSamGoRuntime`, D1 `DB` in the inneranimalmedia config. No hooks DO, no `HOOKS_HOST` binding anywhere.

**Webhook routes actually registered in worker sources:**
- CMS app: `POST /api/webhooks/resend/inbound`, `POST /api/webhooks/resend/outbound`, `POST /api/agentsam/webhooks/resend` (legacy), `POST /api/webhooks/completeful`, `POST /api/store/webhooks/stripe`.
- Local-studio: `POST /api/webhooks/github` (GitHub App receiver), `/api/agentsam/webhooks/` prefix.
- **Not implemented anywhere:** `/api/email/inbound`, bare `/api/webhooks/resend` — despite the communications README and Operations-page fixtures naming them. Correct the README; treat the Operations fixture rows as design data, not routes.

**Migration lanes:** three appliers — Wrangler D1 migrations (`backend/migrations/`, deferred/ excluded), Postgres build-time migrator (`scripts/migrate.mjs`, non-recursive, skips `-- agentsam-engine: d1` files), PGLite startup fallback. 1437 is in none of their paths today. It also lacks the d1 engine tag (§3).

## 7. Webhooks foundations

- **Registry** `agentsam_webhooks` (migration `1423`): account-owned, provider + provider_webhook_id (unique per account/provider), endpoint_url, events_json, `connection_ref`/`secret_ref` → `user_secrets` (opaque refs only), status lifecycle, signature header/algorithm, last verified/event/error. Header comment says "registry for **outbound** webhook subscriptions," but the shape (provider-issued ID, signature verification fields) equally serves provider-registered inbound subscriptions. **Direction is not modeled** — no discriminator column. `workspace_id` column exists (nullable); nothing found uses it as an auth boundary, but Phase 6 should keep it that way explicitly.
- **Event ledger** `agentsam_webhook_events`: base table creation is **not in this repo's migrations** (production provenance); `1424` adds webhook_id, provider_event_id/object_id, `dedupe_key` (unique per account), attempt_count, payload/headers retention + expiry, and re-scopes the provider/event unique index per account. `1450`/`1451` add GitHub delivery runtime + recovery; legacy `tenant_id` still present and written by the GitHub receiver alongside `account_id`.
- **GitHub receiver** (`github-app-webhooks.js`): HMAC-SHA256 signature verification, account mapping, dedupe key `delivery:<id>`, unassigned-but-signed deliveries preserved as visible events, redelivery support (per 1450/1451). This is the reference inbound implementation.
- **Completeful**: `completeful.webhook.list` / `completeful.webhook.ensure` tools (`packages/providers/completeful/src/tools.js`) with secret redaction; receiver route in CMS app.
- **Operations UI**: `OperationsControlPlanePage.tsx` (683 lines) in main at `/admin/operations`, self-labeled audit preview / local design preview; endpoint rows are fixtures (including the two non-existent Resend paths, §6); create/test/rotate/delete announce preview-only behavior. No API calls behind it. It is a design starting point, not a control plane — and it says so, which is the correct status.

## 8. Hooks

- In main: migrations `1461` (account contract — backfill guard, `agentsam_hook`/`agentsam_hook_execution` account columns) and `1469` (runtime contract — `scope_type`/`scope_ref`), `studio-hooks.js` (230 lines) + `studio-hook-runtime.js` (252, `dispatchStudioHookEvent`, receipt failure classification). Runtime is D1-backed dispatch inside the main Worker: **no Durable Object, no alarm, no Lifecycle** — the separate-hooks-DO constraint is unimplemented, not partially done. `AgentSamGoRuntime` remains a Container DO in the go-worker app; nothing installs hooks on it.
- Branch `wip/hooks-account-ownership-preservation-20261215` (`24a1e9ad`, Dec 15 08:33) exists on the remote with **2 commits not in main** (the wip preservation commit + a CLI-remaster slice that appears to have landed via #1137 in another form) and is 31 commits behind main. Per plan: diff the preservation commit before pruning; do not recreate merged contracts.
- Base `agentsam_hook`/`agentsam_hook_execution` creation is not in the migrations read here (1461/1469 alter them) — provenance to confirm in the full ledger if Phase 7 needs it.

## 9. Test baseline (inventory only — nothing was run)

| Area | Tests present | Notes |
|---|---|---|
| Communications package | `communications.test.mjs`, `imessage.test.mjs`, `push.test.mjs` | Adapter/outbox/channel contracts |
| Queue control | `queue-control`, `sqlite-adapter`, `cloudflare-observability` | No communications-handler tests (none exist) |
| Vault | 8 files (resolvers, AES-GCM, classify, contracts, packed-consumer) | Solid |
| Gmail service | `gmail-service.test.mjs`, `scripts/plugin-gmail-migration.test.mjs` | Includes legacy-grant non-adoption |
| Resend provider | `resend-provider.test.mjs` | Connection resolution/test |
| Notify host | `notify-host.test.mjs` | iMessage/push pump |
| Agent identity | `scripts/studio-agent-identity.test.mjs` | Populated legacy fixtures (domains, routing, templates) |
| Migration 1437 | `email-schema-migration.test.mjs` | **Broken**: wrong migration path; empty history tables; vacuous `received_emails` assertion (§3) |
| Webhooks | `github-app-webhooks.test.mjs`, `github-app-service.test.mjs`, `github-plugin-tool-authority-migration.test.mjs`, CMS `completeful.test.mjs` | No generic-registry CRUD tests (no such API yet) |
| Hooks | `studio-hooks`, `studio-hook-runtime`, both contract-migration tests, `work-workflow-hook-dispatch` | Contract-level |
| CMS donor mail | **none** | Donor extraction needs characterization tests first |
| Mail surface | none found | Starter UI untested |

Gaps that matter for Phase 1: populated legacy fixtures (attachments/labels/threads/events/`received_emails` with rows), foreign-key checks against real legacy shape, duplicate-address/external-ID cases, multi-route addresses, unmapped-domain addresses, inbound `email_logs` rows.

## 10. Remainder — only Sam / iMac / production can answer

1. Production D1: actual schemas + row counts for `domains`, `resend_emails`, `email_routing`, `email_routing_rules`, `professional_emails`, `email_logs`, `received_emails`, `email_attachments`, `email_labels`, `email_threads`, `email_events`, `agentsam_agent_mailboxes` (is it really empty?), `agentsam_webhook_events`, `mail_messages`, `mail_mailboxes`. Which database(s) hold them (business D1 vs CMS D1) and who writes `email_logs`/`received_emails` today.
2. Whether 1437 or any equivalent was ever applied in any environment (determines edit-in-place vs forward-only corrective migration).
3. Historical preservation counts: inbound messages, attachments (and their R2 keys), labels, threads, events — the numbers the corrected migration must reconcile against.
4. Actual OAuth grants: Cloudflare selected account + granted scopes (is media-messaging actually granted?), Gmail grants, Resend installation + sender-domain verification state in production.
5. Deployed routes/bindings vs repo: which Workers are deployed with which bindings; whether any deployed route answers `/api/email/inbound` or bare `/api/webhooks/resend`; CMS worker deployment state and its Resend webhook registrations in the Resend dashboard.
6. Cloudflare account state: Email Sending domain onboarding, existing MX records that would block onboarding, Workers Paid confirmation on the relevant account.
7. The iMac checkout: uncommitted work beyond what `b1f03462` recovered; the PGLite `unixepoch()` bootstrap blocker the other session hit (repo-side note: migrations use `unixepoch()` defaults, which PGLite/Postgres lanes must handle — visible in 1423/1428/1437).

## 11. Corrected migration plan (sketch, per findings)

Phase 1 should not "fix 1437" in place blindly; per `deferred/README.md`, rework into a data-preserving migration with a new number after the active ledger (1470+), tagged `-- agentsam-engine: d1`, paired with its consumers in the same change set:

1. **Preserve inbound history.** Migrate `received_emails` into the canonical ledger (`direction='inbound'`) and carry `email_attachments`/`email_labels`/`email_threads`/`email_events` rows across with remapped FKs instead of drop/recreate. Keep original IDs. Reconcile row counts before/after; unresolved-account rows stay `account_id NULL`, never guessed.
2. **Fix the `email_logs` copy.** Preserve direction, read/starred/archived/category/has_attachments, `thread_id`, `body_storage_key`, `agent_id` where present; dedupe or quarantine `(provider, external_message_id)` collisions before creating the unique index.
3. **Routing fold without loss.** All routing rows per address preserved (array in `route_config_json`, not `LIMIT 1`); routing rows with no matching address become `address_type='route'` rows or an explicit quarantine report — never silently dropped. Same for case/tenant address duplicates against the global unique index: report, resolve, then constrain.
4. **Seed both providers.** `email_domain_providers` rows for Cloudflare as well as Resend where evidence exists (zone grant + scopes), `verification_status='unknown'` until probed — no decorative verified states.
5. **Agent Identity in the same slice.** `studio-agent-identity.js` moves to `email_addresses` + `email_domain_providers` (collision check = canonical registry + `professional_emails` until that registry is retired deliberately); reservation states map `pending_routing` → `pending` with route_kind/agent assignment; UI status strings updated; 1428 lifecycle templates retained. Existing `agentsam_agent_mailboxes` rows (if production says non-empty) migrate to `email_addresses` with `agent_id` set — do not drop on the comment's say-so.
6. **Test first.** Fix the test path; populated fixtures for every legacy table including `received_emails`; FK check; duplicate/multi-route/unmapped cases; fresh-install and populated-upgrade runs. Characterization tests around CMS donor behavior before extraction.
7. **Docs truth pass.** Correct the communications README route claims; Operations-page fixtures either removed or marked as design data in code.

Acceptance for the slice stays the plan's: migration succeeds with zero historical loss, counts reconcile, Agent Identity runs on canonical tables, account ownership and address uniqueness enforced, no legacy consumer left silently behind.


## 2026-12-16 implementation and production preflight update

### Verified in the isolated communications worktree

- Full Local Studio backend suite: **634/634 passing**.
- Communications, Vault/provider connection, Resend webhook, migration and queue-focused tests: **60/60 passing** across the communications package and backend targets.
- Backend and frontend TypeScript checks pass.
- `npm --prefix apps/local-studio run cf:dry-run` completes successfully: production frontend and included-app builds, Cloudflare output verification, backend acceptance tests, Worker route smoke tests and Wrangler dry-run all pass.
- Wrangler confirms the existing `COMMUNICATIONS` binding points to the existing `agentsam-communications` R2 bucket. No parallel bucket is needed.

### Provider connection authority

- Resend API credentials continue to use the existing account Vault and plugin installation.
- Existing Vault keys can now be selected without re-entering the API key; the Resend setup dialog collects the verified sender address and optional inbound/outbound Svix signing secrets.
- Inbound and outbound signing secrets are stored as separate Vault credentials. The plugin installation retains only opaque references. The Worker no longer falls back to global `RESEND_WEBHOOK_SECRET*` environment variables.
- Resend/Svix signature verification is owned by `packages/agentsam-communications` and reused by the CMS.
- Gmail continues through the existing OAuth grant and durable synchronization path; a real provider refresh/sync acceptance is still required.

### Latest read-only production D1 reconciliation snapshot

| Resource | Records | Unambiguous owner | Unresolved |
| --- | ---: | ---: | ---: |
| Cloudflare domains | 21 | 18 | 3 |
| Resend sender addresses | 27 | 20 | 7 |
| Email logs | 31 | 31 | 0 |
| Legacy webhook endpoints | 9 | 0 | 9 |
| Historical webhook events | 1,048 | 333 already account-owned | 715 |

The 3 unresolved domains, 7 unresolved Resend addresses, 9 legacy endpoints and 715 unowned historical webhook events remain unassigned. No ownership was guessed and this preflight performed no production writes.

### Release boundary

- Migration `1474_agentsam_communications_core.sql` is prepared but **not applied to production**.
- No communications Worker deployment or PR merge has been performed from this worktree.
- Production provider acceptance still requires the account owner to select the verified Resend sender and configure the actual Resend inbound/outbound webhook signing secrets in Vault, then exercise real send/receive and Gmail sync.
- Apply migration 1474 only after the production migration validator/rehearsal confirms the forward-only migration against the current database snapshot. Keep unresolved ownership records quarantined for explicit reconciliation.
