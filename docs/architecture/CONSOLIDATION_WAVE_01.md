# Consolidation Wave 01

This wave closes ownership boundaries in one integration candidate.

## Authorities

| Concern | Canonical owner | Consumers |
| --- | --- | --- |
| Remote Control MCP | `packages/agentsam-rc` | Node installations with no SDK or Go dependency |
| Merch and product spine | `packages/agentsam-merch` | Ecommerce CMS and Product Studio |
| Media contracts | `apps/ecommerce-cms-agentsam/shared/media-kit` | Ecommerce backend and release asset builder |
| Completeful HTTP and operation contract | `packages/providers/completeful` | CMS host adapter and Local Studio |
| R2 operations | `@inneranimalmedia/agentsam-content/server/r2-admin` | deployment-specific config adapters |
| Key custody and lifecycle | `packages/agentsam-vault` | D1-backed host and authorized runtimes |

The Ecommerce application no longer contains a second Merch or media-kit
implementation. The CMS Completeful module resolves account Vault material and
delegates transport to the provider package; it does not implement a second
HTTP client.

## Vault custody boundary

`provider_managed` and `byok` key versions are envelope-wrapped under the
versioned Vault master key. `hyok`, `xks` and `hsm` versions store only external
references and delegate cryptographic operations to the selected custody
adapter. Key policy, lifecycle transitions and audit records remain owned by
AgentSam Vault.

## One blocking verification wave

`npm run verify:consolidation-wave` runs the Vault, Merch, Completeful, CMS,
standalone RC, Ecommerce boundary and wave assertion suites together. The same
command is the blocking `consolidation-wave` job in `.github/workflows/ci.yml`;
it is covered by the CI control-plane receipt and cannot be silently skipped.
