# Runtime conformance: Git and PTY

Run against a committed revision, without touching a developer's working tree
or publishing packages:

```sh
bash scripts/test-runtime-container.sh HEAD            # Docker
bash scripts/test-runtime-container.sh HEAD --apple    # Docker + Apple Container
bash scripts/test-runtime-sandbox-image.sh HEAD        # packaged Go daemon smoke test
```

The first runner builds an isolated image from a Git archive, links the
checked-in Vault workspace required by the real PTY Worker, and runs both
suites with no implementation skips. The base image manifests are pinned;
OS security packages resolve at build time. Record the image ID and reported
tool versions with results. The sandbox smoke test separately verifies the
runtime image (as its non-root user) exposes Git and executes an authenticated
native Git request; testing in the compiler image alone cannot catch missing
runtime dependencies.

## Native VM / prebuilt binary acceptance

On a clean Linux VM with Node 24+, Go 1.26+, Rust stable, Python 3 and Git,
link the Vault workspace (or install the repository's workspace dependencies),
then run:

```sh
unset AGENTSAM_CONFORMANCE_SKIP
node --test --test-concurrency=1 test/conformance/git-runtime.test.mjs test/conformance/pty-spine.test.mjs
```

For a deployment substrate that should not compile Rust or Go at startup,
build both daemon binaries from the exact same source revision and target
architecture. Verify their SHA-256 checksums after transport, and set
`AGENTSAM_CONFORMANCE_GO_BIN` and `AGENTSAM_CONFORMANCE_RUST_BIN` to the
absolute executable paths. The same suites launch those binaries directly;
Python still runs its real native daemon from the checked-in package.
Only do this with binaries whose revision, OS, architecture and provenance
have been verified. Supplying these paths is not an implementation skip.

Both suites test real native processes, operation discovery, representative
Git commands, authorization/error paths, and the Worker/SQLite PTY session
lifecycle. A passing suite is not exhaustive certification of every Git
flag, third-party helper, remote provider, platform-specific permission
policy, ABI extension or production integration. Missing toolchains fail by
default. A release gate must report zero skips and actual process exit codes.
