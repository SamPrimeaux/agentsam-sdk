# Identity communications — version 1.1.0

The shared identity package owns the renderer. The Worker already sends password
recovery messages directly through its `EMAIL` binding; this renderer replaces
their presentation without changing their challenge or provider logic.

## Templates and trusted lifecycle transitions

| Template | Required authoritative fact before sending |
| --- | --- |
| signup_verification | A purpose-bound, expiring email-ownership challenge was issued by Identity |
| email_verification_completed | Identity atomically consumed the challenge and persisted the verified address |
| account_invitation | An authorized account administrator issued a pending membership invitation |
| membership_accepted | Identity verified the invited recipient and persisted active membership |
| mfa_required | Identity created a real sign-in challenge for a registered authenticator |
| two_factor_code | Email OTP for password sign-in or email two-factor enrollment |
| mfa_enabled | Identity committed enrollment of email two-factor authentication |
| mfa_disabled | Identity committed removal of email two-factor authentication |
| device_connection_requested | A valid enrollment request exists for the correct account and device |
| device_connected | Device enrollment and authenticated runtime verification have both succeeded |
| email_verification_reminder, onboarding_reminder | Explicit, revocable per-user consent and an incomplete required setup checkpoint |
| onboarding_completed | All required account setup checkpoints are satisfied, including any required invitations and devices |
| password_reset, password_reset_completed | Existing password recovery service |
| security_alert, welcome | Existing identity security and welcome outcomes; welcome requires verified email |

The new kinds are **renderer contracts**, not active authentication endpoints.
Do not use a Canvas action, an inbound email, a delivered message, a browser flag,
or a workflow completion as proof of an identity or an authorization grant.
The signup route now issues an email ownership challenge through the existing Identity mailer.

## Reuse existing infrastructure

- `agentsam-sdk`: canonical Identity API, same account/membership authority.
- `CANVAS_WORKFLOW` / `agentsam-canvas-workflows`: existing durable
  orchestration; do not expose an identity mutation as an arbitrary Canvas tool.
  Current entrypoint executes account/project-scoped graphs through the
  registered tool runtime and supports approval waits. It has no trusted
  identity lifecycle action adapter. Integrate only after those operations
  exist; do not create or publish a fake successful graph.
- `EMAIL`: existing Cloudflare transactional sender. Live codes render in
  memory and are sent directly; never put them in generic communications logs.
- `COMMUNICATIONS` / `agentsam-communications`: private, versioned reference
  templates and preview. Runtime code is reviewed and bundled in the Worker,
  not evaluated from R2. No actual recipients, login URLs, live codes, IPs,
  secrets, or rendered production emails belong in the template catalog.
- Existing `agentsam-email-events` queue and DLQ: inbound/provider events.
  Existing scheduled handler drains communications jobs each minute. Avoid
  adding duplicate cron triggers or new queues before auditing event routing.
  Non-secret notifications may be queued only with a durable event ID and a
  delivery state that can represent an uncertain provider result. At-least-once
  delivery cannot guarantee exactly-once external email sending. Never retry a
  potentially successful send blindly.
- New account/onboarding workflow: start/resume by account + authenticated
  principal and durable instance ID; check authoritative rows for state;
  wait for server-side events containing only opaque IDs and version;
  re-read authority after every wake, retry or expiry; retain explicit
  pending/verified/declined/expired/failed states and do not mark optional
  integrations required.

## Connected behavior (hosted `iam-compat` Worker)

- `/auth/verify-email` and `POST /api/account/verify-email/{request,confirm}`:
  15-minute code, 8 guesses, 3 sends per hour. Password signup sends one
  automatically. Google sign-in with a verified email marks passwordless
  accounts verified.
- `POST /api/account/invitations` (owner or admin; only the owner grants admin)
  and `/auth/invite`: 7-day token bound to the invited address.
- `GET /api/account/onboarding` computes the resume point from current rows.
- `OnboardingWorkflow` (`ONBOARDING_WORKFLOW`) sends `onboarding_completed`
  after verified email and active membership. A device is optional.
- `/auth/onboarding` lets the signed-in user explicitly enable or disable reminders.
  `POST /api/account/onboarding` persists consent per identity; the workflow checks
  current consent and required checkpoints before at most two reminder attempts
  (day 1 and day 7). An unconfirmed send is not retried blindly.
- `device_connected` is sent once, after a successful execution probe on a key
  activated in the previous 24 hours.

One-time secrets are stored hashed in `identity_recovery_attempts`.

Not connected yet: MFA notices, invitation management UI (list, revoke), and
account switching into an invited account. Provider acceptance and inbox
delivery still need a live check with an authorized recipient.

## Generate generic R2 objects

From the repository root:

```sh
node packages/identity/scripts/export-identity-email-templates.mjs /tmp/agentsam-identity-templates
```

Publish the resulting `bundle.json` and `preview.html` under an immutable
version/content-addressed prefix in the existing communications bucket.
The export must never be passed to the email service; placeholders are
not real verification credentials. The preview links point to example.invalid.
Each template's dynamic details are allowlisted; the runtime renders a CTA only
for an HTTPS URL matching the originating trusted server-side origin.
The provided on-dark SVG is accompanied by a visible text wordmark because
some mail clients block external SVG/images.
