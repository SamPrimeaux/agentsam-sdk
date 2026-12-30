# AgentSam workspace identity federation

The hosted Worker uses SDK Identity and the existing account, membership and session authority. This feature adds an OpenID Connect relying-party flow, not a second Better Auth runtime and not another OAuth authorization server.

## Setup
1. Open Settings → General → Security on the canonical AgentSam host. Register an approval passkey if needed.
2. Connect a provider as an active workspace owner or administrator. Pick a confidential client (the default) or a public PKCE client. Enter the IdP issuer, email domain and client ID. Confidential client secrets are sealed by the existing AgentSam Vault; a public client cannot silently fall back from a missing secret.
3. Register the exact callback URL generated in settings at the IdP. Add the displayed TXT record in the domain's DNS (Cloudflare-managed DNS is supported).
4. Verify domain and issuer, then enable sign-in deliberately. The DNS lookup uses Cloudflare's public DNS-over-HTTPS endpoint. Discovery pins the configured issuer and validates public HTTPS endpoints.
5. Test a new identity in a separate browser. Disable sign-in to prevent additional SSO sessions; use the existing session controls to revoke already-issued sessions.

## Authority and limitations
- The D1 migration adds only the domain/issuer trust policy and dedicated Vault service entry. OAuth provider records and credentials remain in the existing registries.
- Existing legacy OAuth rows are never enabled merely because they have a secret or matching callback.
- Authentication requires OAuth state, browser binding, PKCE, nonce, an RS256 ID token with the expected issuer/audience/subject, matching UserInfo subject, and a strictly verified email in the exact proven domain.
- SSO may create a personal account for a new verified identity. A matching email **never** silently links an existing account. Explicit account linking, workspace invitations/JIT membership, SAML, SCIM and enforced SSO remain separate follow-up work; do not claim them as shipped.
- Cloudflare DNS ownership checks occur during verification and enabling. Provider disable does not automatically revoke already issued sessions or release a verified domain.
- Provider network traffic rejects private/invalid DNS answers and redirects and bounds response size and time. Fetch-only Workers do not offer socket-address pinning; the existing CIMD DNS checks are defense in depth, not a claim of complete DNS-rebinding prevention.
- Production deployment requires the migration, current-main verification and an end-to-end provider login test. No changes to existing Google, GitHub, passkey, device pairing or MCP provider grants are required.
