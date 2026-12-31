# AgentSam — delivery closure and evidence contract

Status: active. Scope: InnerAnimalMedia-owned development and releases, not a portable customer default.

## One canonical working source

1. Identify the current checkout, revision, dirty state, and relevant existing WIP with Git. Inspect remote PRs or sibling worktrees only when the task requires them. Preserve unrelated work.
2. Prefer the authorized existing checkout and resume overlapping WIP; do not create branches/worktrees automatically. If isolation or branch protection requires a new branch, agree on it before creating one.
3. Implement and test the real user journey, including recovery and permission paths. Reuse existing services and registries; a synthetic capability or a mock is not runtime proof.
4. Commit, push, merge, publish, or deploy only within the operator's authorization and repository gates. Do not treat routine session lifecycle as consent. For protected branches, use the approved lane. Do not force/reset or discard user work.
5. For a hosted release, verify the landed revision, actual authorized target, deployment receipt and relevant smoke tests. Record source SHA, deployed revision, date, tested route and failures. For docs-only or local tasks, verify the requested local result; do not deploy merely to close a checklist.
6. Complete the authorized scope. Label experiments prototype/not-integrated, link their canonical destination, and report gaps or blockers truthfully.

## Wording gates

- **Local:** changes exist in the working tree, not necessarily committed.
- **Implemented:** code exists; distinguish uncommitted from committed.
- **Verified:** evidence supports the specified behaviors against the stated revision/runtime.
- **Merged:** landed commit is reachable from canonical main.
- **Deployed:** receipt identifies a revision containing the landed commit.
- **Shipped/release-ready:** the actual product journey on the intended delivery surface passes relevant acceptance checks.
- **Blocked:** identify the failing gate and preserve recoverable work.

## Capture grammar

`<PROJECT>--<STORY>--<NN>--<STEP>--<YYYYMMDD>--<SOURCE_SHA>--<DEVICE>.<ext>`.
Recordings are at most 29 seconds; raw media is retained. A machine-readable `manifest.json` identifies time spans, shot labels, journey phase, commit, route, viewport, result, failure markers and simulated-vs-real distinctions. Keep secrets, private tokens and unrelated personal content out.

## Explicit maintenance

Run `node scripts/git/delivery-closure.mjs --json` for an audit when needed. The audit may inspect sibling worktrees and query GitHub for merged PR head SHAs. It is not a session-start/end operation.

Pass `--prune-merged` only with explicit authorization, confirmed merge evidence and no active sibling work. Preserve dirty, unavailable, unmerged and protected worktrees; never force-remove a worktree or delete remote branches as incidental cleanup. The script recognizes squashed branches only when the merged PR head matches the current branch tip. Its former `--hook` entry point is now a non-mutating compatibility no-op.

Normal hooks record compact source evidence, check diffs at agent stop, notify about unfinished Git state, and checkpoint Merkle at session end. Run a manual checkpoint when an earlier durable snapshot is needed. Existing account-controlled checkpoint publication policy is unchanged. Neither hook receipts nor Git cleanliness imply a CI or release pass.
