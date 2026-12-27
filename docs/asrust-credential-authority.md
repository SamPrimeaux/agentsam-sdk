# ASRust credential evidence and custody boundary

Local Studio is the hosted Worker in `agentsam-sdk`; its existing private ASRust
binding is the account/service credential validation authority where configured.
The identity package still owns hash-only issuance, listing, rotation, revocation
and delegated issuance into the canonical `agentsam_api_credentials` registry.
No independent credential registry or second signing service is introduced.

- `agentsam api-key scopes --authority api-key --json` selects the account API
  credential, not the browser session, and inspects its actual granted scopes.
- `agentsam credentials audit --verify --drift --names-only` observes account
  and session authorities separately. Without `--verify` or with
  `--no-network`, it does not call the private probe.
- `GET /api/sdk/context?include=capabilities&probe=asrust` adds optional
  `cryptographic_authority` evidence after authentication. Service binding
  readiness and KMS configuration are not proof of encryption/decryption.
  Older hosts, unavailable bindings and unknown health responses remain unknown.
- KMS capabilities belong to ASRust's active capability registry. They require
  literal exact scopes and account subjects; generic read-only and wildcard
  presets do not grant KMS access. Delegations cannot expand wildcard ceilings
  into exact KMS permissions, including the use-time SDK fallback and ASRust
  validation of a persisted delegation ceiling. Existing credentials are not rewritten.
- A device's non-exportable signing key, its user-presence approval key and
  ASRust's cloud custody root are distinct concerns. Device enrollment and
  signing do not require exporting cloud custody keys to the device.

This lane does not mint production credentials, grant `kms.*`, run KMS
operations, change secrets, or migrate Vault ciphertext. Local Studio's Vault
remains the candidate first KMS consumer. Preserve the existing root and
legacy Vault reads until a separately approved, tested migration and rollback.
