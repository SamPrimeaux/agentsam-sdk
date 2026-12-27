-- A second kind of approval key: a Secure Enclave key held by AgentSam.app and
-- unlocked by Touch ID. Same table, same step-up rules as WebAuthn passkeys.
ALTER TABLE account_passkeys ADD COLUMN kind TEXT NOT NULL DEFAULT 'webauthn'
  CHECK (kind IN ('webauthn','device'));
