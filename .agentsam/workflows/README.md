# AgentSam distribution verification workflows

These are executable, checked-in **project-local** workflows. They are not
GitHub Actions, hosted Canvas drafts, or automatic publishers.

```sh
# From a trusted clean checkout with the shipped CLI:
agentsam workflows local list
agentsam workflows local review distribution-all
agentsam workflows local run distribution-npm
agentsam workflows local run distribution-pypi
agentsam workflows local run distribution-crates
agentsam workflows local run distribution-desktop   # macOS only
agentsam workflows local run distribution-all
agentsam workflows local verify /absolute/path/to/receipt.json

# Before the updated CLI is installed, bypass the installed launcher:
node scripts/ci/distribution.mjs run distribution-all
```

The exact current commit is the source. Optional `--source FULL_SHA` must
agree with checked-out HEAD. Dirty source is refused. If a step changes tracked source or HEAD, further execution is stopped and the receipt fails. Runs execute in a new
detached worktree, with the project's locked Node version, isolated temporary
HOME and package caches, and without inheriting registry or cloud secrets.
This is **not an OS security sandbox**; only run trusted reviewed source on
an authorized machine. Untrusted PR code requires a separate restricted VM or
container. The runner is local and intentionally does not auto-upload evidence.

## Current required lanes

| Workflow | Required gates |
|---|---|
| distribution-npm | Locked root/app dependencies, existing release train and public package verification, pack/security checks, actual npm tarballs for complete public inventory |
| distribution-pypi | Python 3.12 venv, pinned direct build tooling, full SDK tests including the source-matched JS bridge, wheel + sdist, Twine strict metadata and existing dist checks, clean installed-wheel CLI/import smoke |
| distribution-crates | Rust toolchain discovery, locked tests of the explicit distribution crates, verified Cargo packaging, exact .crate archives and lock hashes |
| distribution-desktop | macOS only, never part of `distribution-all`: toolchain check (Xcode Swift, codesign, Rust), locked installs, the real `bundle:app:local` build, then a bundle check driven by `manifests/local-studio.json` (`native` sidecars, background-service plist Label and BundleProgram, bundle identifier, version, `codesign --verify --deep --strict`) |
| distribution-all | All required steps in the npm, PyPI and crates lanes; independent lanes still execute after another fails |

The desktop lane builds with an isolated HOME and no signing identity, so it is signed ad hoc. It proves the app builds and is internally consistent; Developer ID signing and notarization stay with whoever holds the credentials. Its evidence records digests only, never a certificate name.

Crate candidates: agentsam-machine-core, agentsam-machine-cli, agentsam-hooks,
agentsam-rapid-rust. The CAD kernel, Tauri desktop application and echo fixture
are not selected as crates.io distribution products. The Rust hooks library now has a checked-in lockfile generated during the
first real CI run; all selected crates test and package with locked dependencies. Python records the resolved dependency freeze;
the direct build tools are pinned but transitive dependency resolution still
depends on the registry. npm uses the checked-in lockfiles and exact packageManager pin. PyPI standalone verification installs locked JavaScript dependencies for the cross-runtime bridge tests; the aggregate workflow reuses the prepared bridge from its npm lane.

The npm verification lane builds the canonical native OCCT executable from the exact
checkout before running public-package tests, and uses that executable again for
packing. A C++20 compiler, CMake, OCCT development libraries and Boost headers must
already be installed. On macOS the runner discovers Homebrew prefixes; Linux
supports standard system headers or explicit absolute paths via
`AGENTSAM_OCCT_PREFIX`, `AGENTSAM_OCCT_LIBDIR`, and `AGENTSAM_BOOST_INCLUDE_DIR`.
It never installs system libraries or trusts an existing user-home executable.
The binary digest and doctor result are local evidence, not an installer artifact.

The npm verification and packing order covers the complete public-intent inventory,
independent of registry publication eligibility. The separate publish planner
continues to require verified registry provenance.

The workflow runner captures each log and artifact's SHA-256 and byte size
using the existing AgentSam receipt envelope and local receipt sink. Logs,
artifacts, and receipts are private per-run directories beneath
`~/.agentsam/distribution-ci/`. Failed runs preserve their source workspace.
Successful runs remove only their own detached checkout and ephemeral caches.
Local receipt verification rehashes evidence and checks required step coverage;
it does not authenticate the writer or qualify as signed attestation.

**No publish command, registry token, GitHub status update, database write,
deployment or merge permission is included.** Local receipts identify their
unverified local authority explicitly and never claim merge authority. The
separate managed account verifier and merge-gate integration must validate a
trusted runner's authenticated receipt against the precise merge candidate.

## Installed desktop process footprint (macOS, live diagnostic)

This is **not** a distribution lane. It intentionally samples the live user
session and installed application, rather than creating a detached checkout or
an isolated HOME. No installation, restart, privilege escalation, publishing,
deployment, credential read, or remote upload is performed.

Quit any other AgentSam builds, launch the installed application, then run:

~~~sh
agentsam workflows local review desktop-process-footprint
agentsam workflows local run desktop-process-footprint --duration 60 --phase idle
agentsam workflows local run desktop-process-footprint --duration 90 --phase interactive
~~~

For a source checkout before installing the updated CLI:

~~~sh
node bin/agentsam workflows local run desktop-process-footprint --duration 60 --phase interactive
# Direct diagnostic entry point, also works independently of the CLI build:
python3 -B scripts/performance/desktop_process_footprint.py run --duration 60 --phase interactive
~~~

Evidence is private in a new directory under ~/.agentsam/performance/.
Inspect summary.json, then samples.jsonl for individual process measurements.
Verify artifact integrity with:

~~~sh
agentsam workflows local verify /absolute/path/to/desktop-footprint-run
~~~

The default target is /Applications/AgentSam.app; an explicit --app override
supports other installations. An exact executable match and stable process
start identity are required. Competing desktop builds cause refusal or a
partial run, not a silent blended measurement. The runner uses the current
user's process table, descendant relationships, exact bundle paths, manifest-
declared launchd service PIDs, and optional macOS responsible-process
attribution for detached WebKit/XPC workers. Missing attribution never causes
unrelated WebKit processes to be included. The diagnostic reports unassigned
WebKit candidates separately; its optional responsibility API is non-public
and may be absent on another macOS release.

CPU is measured from own-process counter deltas (100% = one logical core).
Memory uses Darwin physical footprint counters and separately reports summed
RSS, neither a proof of unique physical pages. Read/write counters are sampled
deltas, not an exhaustive I/O trace. Newly started or exited processes can be
missed between samples. Shared daemon use can include unrelated AgentSam work;
GPU, network, energy, and cold launch require additional instrumented tests.
Evidence includes sample/counter coverage and SHA-256 digests, but does not
constitute signed attestation or claim release authority.

## Ecosystem evolution (read-only synthesis)

Use the same project-local workflow command; no new command family, scheduler,
checkout, database or release authority is required.

~~~sh
agentsam workflows local review ecosystem-evolution
agentsam workflows local run ecosystem-evolution
agentsam workflows local run ecosystem-evolution --base FULL_VERIFIED_SOURCE_SHA --json
~~~

The workflow reads the **committed** DAG and Git blobs, not editor buffers or
untracked files. It fingerprints declared repository contracts and computes a
wire-file inventory digest over tracked Git object identities. A byte hash is
not semantic compatibility. Its comparison defaults to the last locally
observed origin/main ref; use the exact previous verified source SHA for a
release delta. Missing or non-ancestor baselines broaden diagnostic impact.
CI and the local workflow share one npm reverse-dependency calculation; native,
dynamic, remote and unobserved relationships never authorize skipping work.

The JSON observation includes source and baseline, contract hashes and gaps,
affected packages, worktree registrations, a digest and explicit remaining
evidence gates. Re-running on identical observations gives the same digest.
The report intentionally excludes filesystem paths, remote credentials and
account IDs. A dirty checkout is reported but does not contaminate committed
source fingerprints. Successful invocation means observation succeeded, not
that a release passed.

This is the first local part of the evolution lifecycle. The authenticated
host remains the owner of account-scoped cross-repository edges, Merkle
snapshots and evidence ([Company Repository Graph](../../protocol/COMPANY_REPOSITORY_GRAPH_V1.md)).
Use the existing CI, distribution, product release and deployment health
authorities for subsequent gates. The delivery-closure audit determines
possible cleanup; a worktree inventory alone does not confer deletion authority.
No publish, deploy, remote probe, graph mutation, automatic cleanup or CI
selection occurs. A later authenticated host workflow can consume the
observation without duplicating these authorities.

The existing canonical CI plan job retains the same observation beside its CI
plan using the CI event range and already-computed package graph. No additional
runner, checkout, credential, CI verdict rule or deployment trigger is added.
