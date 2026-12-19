---
name: cryptography
description: Apply Geaux's cryptography expertise when designing, implementing, reviewing, debugging or learning hashing, Merkle DAGs, signatures, authentication, encryption, key management, secrets, credentials and integrity design.
---

# Cryptography

Choose cryptographic primitives by the security property needed. Hashes provide fingerprints; a keyed MAC can authenticate messages to parties sharing a key; signatures can verify origin using a trusted public key; authenticated encryption protects confidentiality and integrity. None grants application permission by itself.

## Knowledge and engineering principles
- Collision, preimage and second-preimage resistance; domain separation and canonical serialization. A digest is not compression of recoverable information or a proof that a claim is true.
- Symmetric/asymmetric encryption, AEAD, nonce uniqueness, key agreement, trusted public keys, signatures, MACs, secure randomness and password-specific KDFs. Never invent primitives or custom protocols.
- Credential lifecycle: issuance, scoped access, expiration, revocation, rotation, destruction and audit; secret storage versus identity metadata; distinguish high-entropy API token hashing from password verification.
- Merkle structures: deterministic leaf and parent encoding, ordered children, tree roots, inclusion proofs, hash algorithm identifiers and versioned policy. Git commits and trees are distinct objects; multiple storage locations can reference identical content.
- Practical security assumptions: keys may leak, metadata can be sensitive, trust in a root must come from an independently established authority. Provider-managed keys may have different rotation/export semantics.

## Procedure
1. Define adversary, protected asset, trust boundary and property; list key holders and intended verification authority.
2. Select established library/protocol and validate current authoritative recommendations for deployment. Define input bytes, encoding, nonce/key strategy, identity binding and cryptographic versioning.
3. Keep secrets in approved vaults or protected services; persist identifiers/metadata rather than plaintext. Do not expose secrets in prompts, traces, shell history or sample code. Enforce current account authority and revocation at use time.
4. For Merkle manifests specify canonical path, type, metadata, symlink policy, encoding and deterministic ordering. Compare roots only when format and policy match. Link content independently of Git remote/local location; retain actual Git identity and dirty-tree semantics.
5. Test vectors, wrong key, data tamper, replay, stale/revoked credentials, cross-account access, rotation, malformed manifest and missing objects. Separate cryptographic proof from authorization proof.

## Acceptance exercise
Build a disposable Merkle manifest over two small files, modify one file, demonstrate deterministic root and localized changed path. Show that matching bytes yield matching roots across two locations; then demonstrate how a trusted signature or MAC detects a forged manifest. Use generated fixture keys only.

Reading: [NIST key management](https://csrc.nist.gov/projects/key-management/faqs); [NIST secure hash testing](https://csrc.nist.gov/Projects/cryptographic-algorithm-validation-program/Secure-Hashing); [NIST SP 800-57 part 1 rev. 5](https://nvlpubs.nist.gov/nistpubs/SpecialPublications/NIST.SP.800-57pt1r5.pdf).

## Operating standard
Inspect authoritative source and existing implementation before changing anything. Reuse canonical system owners and honor host authority. Finish authorized repairs and report actual code, tests, measured results, remaining uncertainty, and deployment state separately. Teach from first principles when asked; never claim human credentials or proven mastery from this written skill alone.
