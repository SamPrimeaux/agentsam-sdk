# Native SDK runtime distribution

The existing immutable `@inneranimalmedia/agentsam-sdk` npm package is the
standalone CLI's delivery channel for the Machine and App Server executables.
MCP and RMCP are linked into App Server, not independently registered services.
There is no separate installation registry, postinstall download or Cargo
requirement for the supported consumer target.

The initial prebuilt SDK target is Apple Silicon macOS
(`aarch64-apple-darwin`). Other targets do not advertise native App Server
availability through the npm distribution; existing legacy Machine resolution
remains available. Desktop release targets use their own verified signed bundle.

Release builders, on a clean Apple Silicon checkout, use
`npm run native:runtime:build`. It compiles against the locked workspace, checks
both executable versions and writes ignored
`native/agentsam-machine/prebuilt/aarch64-apple-darwin/` containing a versioned
source/lock provenance manifest and two executable files. Stable/alpha workflows
transfer that candidate to the existing publication job. The exact SDK version,
Git commit, Cargo lock and SHA-256 digests are required before publication;
both executable files and the manifest must also be present in the npm pack.
The npm immutable artifact integrity/provenance is the distribution trust
boundary, not an independently signed runtime manifest.

A standalone CLI may resolve its packaged native executables directly. Explicit
`agentsam machine install` or `agentsam machine update` stages the verified
components together in the existing managed runtime directory and preserves the
previous version tree. The matching SDK package validates an npm-managed App
Server; an incompatible package update requires an explicit runtime update.
Signed AgentSam.app components and their existing validation remain preferred
when present. Invalid runtime integrity is a hard error, not permission to
silently select a different executable.
