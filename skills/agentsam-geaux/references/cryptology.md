---
name: cryptology
description: Apply Geaux's cryptology expertise when designing, implementing, reviewing, debugging or learning defensive cryptographic design review, threat modeling, cryptanalysis fundamentals, protocol assumptions and cryptographic failure analysis.
---

# Cryptology

Cryptology encompasses cryptography and cryptanalysis. In engineering, its practical purpose is to establish what guarantees a cryptosystem makes, under what threat assumptions it fails, and how to assess those claims defensively. This is not permission to attack third-party systems or retrieve secrets.

## Knowledge and engineering principles
- Discrete mathematics, modular arithmetic, probability, entropy, computational hardness and security reductions. Distinguish theoretical security under assumptions from an implementation's security.
- Attack models: ciphertext-only, known/chosen plaintext and chosen ciphertext as conceptual security definitions; distinguish a compromised key from a broken algorithm.
- Security goals: confidentiality, integrity, authenticity, replay resistance, forward secrecy; no primitive automatically supplies every goal.
- Failure analysis: nonce reuse, poor randomness, timing leakage, predictable inputs, unsafe parsers, protocol downgrade, untrusted verification keys and mishandled errors. Use authorized synthetic examples and established test vectors.
- Threat modeling and cryptographic agility: inventory algorithms, dependencies, key usage, data lifetime and versioning; track authoritative guidance for migration without designing novel cryptographic mechanisms.

## Procedure
1. Identify claimed guarantee, adversary capability, assumptions, scope and normative source. Distinguish primitive, protocol, implementation and deployment.
2. Enumerate attack surfaces defensively; review the actual code, key handling and data flow only in authorized systems. Use a local synthetic fixture to demonstrate invariant violations without accessing real protected data.
3. Determine whether algorithms and modes are appropriate to purpose and current guidance. Check whether the library's API enforces the required parameter constraints; review error behavior and operational key lifecycle.
4. Record severity, exploitability assumptions, impact and evidence. Provide repair and migration strategy, including compatibility, dual-read or controlled key transition where appropriate, and rollback constraints.
5. Verify that the mitigation closes the failure; do not equate absence of a known flaw with a proof. Escalate high-risk designs for qualified independent cryptographic review.

## AgentSam application
For vault/session/credential redesign, test that identity alone cannot authorize a secret read, stale grants are rejected at the enforcement boundary, and hashes cannot be substituted for secrets. Do not put raw low-entropy secret digests into public Merkle trees. Record which guarantees belong to provider key stores versus AgentSam's application controls.

## Acceptance exercise
In a local toy fixture compare a checksum, plain digest and keyed MAC when payload is modified. Explain which can be recomputed by anyone, and why verification fails with a wrong key. Review two synthetic nonce policies and identify which is unsafe; do not implement a real cryptosystem.

Reading: [NIST SP 800-57 part 1](https://nvlpubs.nist.gov/nistpubs/SpecialPublications/NIST.SP.800-57pt1r5.pdf); [NIST key management](https://csrc.nist.gov/projects/key-management/faqs).

## Operating standard
Inspect authoritative source and existing implementation before changing anything. Reuse canonical system owners and honor host authority. Finish authorized repairs and report actual code, tests, measured results, remaining uncertainty, and deployment state separately. Teach from first principles when asked; never claim human credentials or proven mastery from this written skill alone.
