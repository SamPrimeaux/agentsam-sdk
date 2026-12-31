# AgentSam application instructions

Follow the canonical root `../../AGENTSAM.md` and `../../.agentsamrules` first. This directory is the shared application composition for the official AgentSam.app and hosted AgentSam, not a separate downloadable product or a third-party app-builder sandbox.

- Preserve the immutable `local-studio` application ID, registered OAuth identities and compatible deep-link scheme. The owner-approved native bundle identifier is `com.inneranimalmedia.agentsam`; the former identifier is supported only for migration/CLI compatibility. Do not release until existing data, credentials, permissions and background services pass the migration acceptance gate. User-facing product name: AgentSam.
- The macOS product is AgentSam.app, packaged via the desktop shell and existing DMG release tooling. The hosted application is served by the app's Worker. The npm preview is a developer/portable preview, not a native installer.
- Keep frontend composition here; use existing shared navigation, settings, workbench, identity, runtime, Vault and app contracts. Backend operations enforce account scope and authorization. Do not create another app shell or authority.
- Use the app-owned lockfile and declared workspace commands. Run targeted tests and builds, then the root delivery closure and release gates. Validate real packaged/hosted journeys, not just a development preview.
- Never source repository-local deployment credentials or put secrets into client bundles, receipts, logs, or distribution artifacts. Use the existing authorized credential stores and deployment process.
- Preserve existing routes and capability contracts; make unsupported/development-only features explicit. Maintain compatible desktop, hosted and mobile behaviors and do not claim unverified readiness.

See the root application contract and delivery closure standards for verification and release policy.
