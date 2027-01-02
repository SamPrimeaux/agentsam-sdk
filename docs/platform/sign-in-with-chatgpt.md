# Sign in with ChatGPT — hosted identity
AgentSam uses the registered confidential client and identity-only scopes. Configure OPENAI_CLIENT_ID and OPENAI_REDIRECT_URI in both Worker deployment configurations; install AGENTSAM_OPENAI_OAUTH_CLIENT_SECRET via Wrangler secrets. Never use the API key as this secret.

- GET /api/oauth/openai/availability — only public configuration.
- GET /api/oauth/openai/start — browser sign-in and existing native handoff.
- GET /api/oauth/openai/link — authenticated confirmation page for adding this sign-in method.
- POST /api/oauth/openai/start — explicit linking from an authenticated same-origin browser form (never email-only linking).
- GET /api/oauth/openai/callback — atomically consume an app-, registration- and browser-bound transaction, then exchange and validate the ID token. Explicit linking additionally binds to the authenticated browser session.

Both branded clients use the same D1 database. Registration-specific subject keys preserve the existing canonical JSON tuple of issuer, client ID, subject; account identity records are immutable. To connect both registrations to an existing account, authenticate with an existing method and explicitly link each client. Existing hosted-header ChatGPT identity remains a separate trusted-host path.

Persistence uses identity_oauth_states, auth_users, auth_user_emails, accounts, account_memberships, account_identities and auth_sessions. No new tables, no provider access/refresh tokens stored during website sign-in. Native direct ChatGPT plan usage is a distinct public dynamic client authorization and is not enabled by this identity registration. Paid or remote hosted plan usage requires eligibility; do not use this client secret in a distributed binary.

Production rollout: test existing and new users, explicit linking, cross-site callback, expiration, replay, different client audience, missing secret, and native handoff; confirm both callback hosts and IAM session interoperability before enabling either app publicly.

## Local ChatGPT plan usage (not enabled)
`src/providers/chatgpt-plan-client.js` implements the eligible local-runtime protocol: dynamic public client registration, persistent host UUID, strict loopback callback and PKCE, signed identity verification and granted plan scope checking, serialized credential refresh and revocation, model discovery, and Responses API SSE completion. The module refuses managed/remote lanes and unknown eligibility. No confidential registration credentials, API-key hydration, Worker routes, or D1 credential writes are involved.

The host still needs to connect its native/local vault through read/write/withExclusive (cross-process lease) and wire the account picker and system-browser opener. Do not activate this module for paid or remotely hosted apps without OpenAI approval; the hosted identity-only registration does not establish plan eligibility. The SDK's existing legacy OS-mirrored encrypted provider vault is not silently used for rotating renewable sessions until cross-process atomicity and OS-backed protection are proven.
