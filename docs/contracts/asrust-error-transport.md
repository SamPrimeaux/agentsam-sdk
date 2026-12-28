# ASRust error transport alignment

One canonical SDK catalog (`protocol/errors/error-catalog.json`) defines
reason, canonical status, domain, severity and remediation. ASRust owns the
domain protobuf enum, custody mode, and error evidence. Its wire enum is not
a gRPC status. The catalog declares `asrust_kms_code` on the matching rows
and the generator produces all SDK language vocabulary projections.

SDK ErrorDetail retains established field numbers and adds typed recovery,
operation, fallback, failure-class and ASRust metadata fields. ASRust
diagnostics are allowlisted; upstream strings and unverified tenant/key
identities are not copied. KMS failures always deny automatic retry,
custody fallback, cached-DEK fallback and generic replanning. A mutation
with uncertain side effects must be reconciled, not replayed.

The wire contract is the protobuf definition, not the JS adapter that maps
decoded domain evidence into the canonical envelope. Node gRPC uses the
generated messages; the integration test serializes actual binary data.
Existing generic details_json is retained for backward compatibility.

Cross-repository release gate: in the ASRust checkout regenerate and test
its pinned protobuf outputs and run its `scripts/sync-error-catalog.py`
against this SDK catalog. Run the SDK `scripts/verify-asrust-error-parity.mjs`
with the ASRust checkout and a synthetic binary fixture produced by the
ASRust Rust example `error_fixture`. This checks every wire enum and drives
a real Rust binary through generated TypeScript and SDK gRPC messages.
No separate error package version is selected here; release together from
approved synchronized main. This does not expose an operational KMS RPC
endpoint, register scopes, create a schema or provision roots.
