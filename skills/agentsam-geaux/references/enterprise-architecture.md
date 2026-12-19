---
name: enterprise-architecture
description: "Align business capabilities, data ownership, applications, interfaces and technology across a portfolio; design transformation and interoperability."
---

# Enterprise architecture
## Procedure
1. Identify business capabilities and stakeholders. Map current applications, canonical data entities, resource identities, security boundaries, integrations and operational ownership.
2. Trace representative cross-system transactions from caller to authoritative data and execution. Record duplicate authorities, inconsistent identity, lifecycle mismatches and coupling.
3. Define target capability boundaries and shared contracts with explicit ownership. Distinguish enterprise capability architecture from detailed subsystem design; use software-architecture for implementation contracts.
4. Produce transition states, consumer migration sequence, interoperability and backward compatibility. Assess account isolation, data migration, failure containment and operating cost.
5. Validate target architecture against real scenarios and measurable outcomes; verify migration progressively and retire superseded components after consumer evidence.
## Deliver
Capability and application maps, ownership matrix, target/transition architecture, decisions, integration acceptance and risks.
## Example
One canonical account authority should govern desktop, CLI and web consumers through shared contracts rather than separate identity implementations.
## Worked example or failure check
Walk login through account selection, membership resolution, credential use, run creation and tool execution. Detect any point that silently substitutes user identity for account authority.
## Reference
- [NIST Baldrige systems perspective](https://www.nist.gov/baldrige/about-baldrige-excellence-framework)
- [NIST cybersecurity framework](https://www.nist.gov/cyberframework)
