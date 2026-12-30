# DRAFT: GitHub connect and Cloudflare email (Dec 28, 2026)

Status: local work branch only. Not pushed, merged or deployed.

## Changed

| File (under apps/local-studio) | Change | Proof |
|---|---|---|
| backend/worker/github-ide-service.js | Repo picker uses the GitHub App installation's `contents: write` to decide `canPush` (installation tokens report repo permissions as false) | New test |
| backend/worker/notify-host.js | Account email sends through the verified Cloudflare sender first, Resend otherwise. No retry after a Cloudflare failure | New test with a fake sender; no real email sent |
| frontend/src/lib/work/repo-tools.ts | Each GitHub account is listed once | No dedicated test |
| backend/worker/connector-oauth.js | GitHub authorize shows the account chooser; a failed token exchange now names the reason | Existing tests; not tried live |

## Found: why `@github` failed

- The "Sign in with GitHub" button opened a session for a different user than the Google and Cloudflare sign-ins, inside the same workspace.
- GitHub connections are stored per user, so the two logins have separate grants.
- The GitHub-button user's token expired Dec 24 and its refresh fails (`oauth_refresh_unavailable`).
- The other user's grant was healthy.
- Evidence: production session, chat and grant rows, matched by time to a screen recording (8:44-8:46 PM America/Chicago).

## Not fixed

1. The login split above. Do not merge logins or borrow another user's token. Proposed: the plugin page shows the signed-in login and whose connection expired.
2. Connect returns "GitHub token exchange failed". Cause unknown. Next step: deploy the error-reason change, tap Connect once, read the reason.
3. Cloudflare email is unproven live.
4. Approvals and notifications: only the workflow runtime sends notifications; terminal, remote-control, connected-tool and ACP approvals never do. Proposal not approved, no code written.

## Other

- One `agentsam_plans` row was added to the production database (WhatsApp/RCS, not urgent).
- Full worker suite: 26 failures both with and without the first round of changes. It was not rerun after the later frontend and connector-oauth edits.

## Next, if approved

Push this branch, merge to `main` (deploys), tap Connect, send the error text.
