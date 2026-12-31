# Identity and SSO authority audit

2026-12-30. Read-only inspection of the production D1 schema and aggregate counts. No row updates or migrations were performed.

## Existing authorities

| Table | Rows | Authority and disposition |
| --- | ---: | --- |
| agentsam_browser_trusted_origin | 65 | Account/origin browser trust and certificate pin; used by browser-trust.js. Not login-domain verification. |
| agentsam_device_keys | 2 | Installation public keys and possession proof; used by device enrollment and credential mint. One active and one compromised, both file-backed. Preserve existing key lifecycle. |
| agentsam_guardrails | 14 | Existing scoped policy records; all enabled, 2 global and 12 workspace. No literal table reader found on the audited branch. Do not assume enforcement from rows alone. |
| cloud_provider_connections | 1 | Infrastructure credential ownership and entitlement; pending platform-managed Google Cloud connection. Not SSO login authority. |
| identity_native_handoffs | 25 | Native OAuth handoff challenges, consumed by existing identity adapters. 20 consumed; no unexpired unconsumed handoffs. |
| domains | 21 | Hosted domain/Cloudflare zone and mail inventory; zero account_id values matched accounts.id. Do not treat zone ownership as enterprise sign-in authority. |
| workspace_domains | 1 | Legacy project-workspace domain mapping; no verified row, no workspace_id matched accounts.id. Do not reinterpret project IDs as identity-account IDs. |
| agentsam_fetch_domain_allowlist | 39 | Legacy user/workspace HTTP fetch policy. No literal table reader found on the audited branch. Not an IdP trust list. |

Canonical account and login authority remains accounts, auth_users, account_memberships,
account_identities, auth_sessions, and identity_oauth_states. OAuth provider registration
remains oauth_providers and client secrets remain account-owned Vault user_secrets.
The separate identity_provider_connections table represents outbound provider grants.
Existing account_passkeys, user_backup_codes and identity_recovery_attempts must be reused
where their contracts fit. The auth_users MFA flag alone is not proof of a complete
MFA enforcement flow.

The pending 1505 migration adds only account/provider/domain/issuer trust policy and
DNS-verification state. It does not infer SSO trust from historical domains, browser
trust, device credentials, or existing global OAuth rows. No production schema has
been altered. Provider registration requires explicit account admin and step-up, DNS
proof, validated provider metadata, and explicit enablement. Existing email matches
must not implicitly link or elevate an identity.

## Better Auth integration

The SDK and independently locked Studio product pin better-auth and
@better-auth/sso to the same exact release, 1.7.32. The existing canonical SSO
flow uses the package's discovery URL and document validation exports while keeping
AgentSam's public-IP/DNS, HTTPS, bounded response, redirect, PKCE, issuer, nonce,
signature, verified-email, membership, and Vault policies. The frontend compatibility
client no longer imports the removed genericOAuthClient export; it uses the same
server endpoint through the supported client fetch API.

This does not activate Better Auth's full sso() runtime or its separate ssoProvider,
user, account and session schema. A full SAML/SSO plugin adapter needs a reviewed
mapping to the canonical AgentSam identity lifecycle and no parallel authority.
Do not wire the plugin into the legacy preview broker as a production shortcut.

## Follow-up

The existing device key rotation FK uses ON DELETE SET NULL across account_id,
installation_id and rotated_from_id, while the first two are NOT NULL. Test a
controlled predecessor deletion/retirement in a disposable database before any
cleanup. Keep key revocation and session/installation ownership checks intact.
Review actual legacy guardrail and fetch allowlist reader/enforcement coverage before
using them in a security settings dashboard. Neither is an SSO grant.
