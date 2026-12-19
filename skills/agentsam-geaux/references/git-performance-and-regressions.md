# Git, performance engineering, debugging and release

## 1. Version control as an integrity and collaboration system

Git models snapshots using blobs, trees, commits and refs. A blob stores content;
a tree records names, modes and object references; a commit references one tree
and parent commits plus metadata. Branches are movable refs, not copies of the
filesystem; merges/rebases represent different history transformations. Objects
are content-addressed using the repository's configured format. Hashes detect
mismatches; signed tags/commits and trusted origin/identity provide separate
authenticity evidence. Do not equate a commit SHA with permission or an actually
deployed binary.

For every engineering task, first inspect repository/branch and dirt:

```sh
git status --short --branch
git worktree list --porcelain
git log -5 --oneline
git diff --stat
git diff --cached --stat
git rev-parse HEAD
```

Use Git itself for history, status, diff, blame, log, reachability and merge bases.
Use installed Git rather than reimplementing DAG logic in application code.
For triage, inspect `git log -- <path>`, `git show <sha>`, `git diff <good>..<bad> -- <path>`, and
`git merge-base <refs>`. Preserve dirty user state and do not automatically switch
branches or force-update refs. Work in independently owned worktrees when appropriate.
Coordinate concurrent changes against a named base and integrate only after checking
overlapping edits and dependency order.

Review a patch by semantics, not line count. Isolate the defect, represent a
single coherent change, explain why, add failing→passing proof, and include
dependency/compatibility decisions. Do not mix unrelated formatting, upgrade,
refactor and bug fix. Do not add speculative layers that are unused. Make
intermediate commits independently buildable where possible. For a dependency
change, justify version selection and lockfile diff; verify packaging/clean install.
Use ordinary non-destructive Git operations; destructive history rewrites,
unrelated checkout cleanup, secret removal or external publication require
appropriate authorization and impact review.

## 2. Debugging: reproduce, narrow, explain, fix

Start with symptom, environment, last-known-good state, expected vs observed behavior,
frequency, minimal safe fixture and reproduction command. Capture primary evidence
(exit code, stack, trace, timings, logs, affected state, request/receipt ID).
List competing hypotheses and next discriminating test. Do not conflate correlation
with cause, or treat symptom suppression as resolution.

Use source-level debugger (gdb/lldb, browser/Node inspector where appropriate),
logs, stack traces, system-call tracing, heap snapshots, core dumps or recording
only with scope and redaction. Distinguish compile/link/load failure, native fault,
resource exhaustion, deadlock, runtime binding, application logic, data mismatch,
network/authorization and UI rendering. Find the first boundary at which an invariant
stops holding. Verify a fix against the original reproducer, related tests, error
paths and relevant actual host(s).

For regressions, use bisection only after proving both endpoints and a deterministic
test. Use a disposable, isolated worktree with appropriate build environment:

```sh
git bisect start
git bisect bad <known-bad-commit>
git bisect good <known-good-commit>
# With a reliable non-destructive test, 0=good, 1..127 (except 125)=bad, 125=skip.
git bisect run ./reproduce-regression.sh
git bisect log
git bisect reset
```

Do not run this sequence against a dirty active workspace or production data.
Unbuildable unrelated revisions should be skipped, not marked bad. Confirm
candidate parent and commit with repeated tests; inspect the exact diff. If the
first bad change is not the true cause, continue the causal investigation.
Add regression coverage before the repair where possible. Fix promptly; if
complexity or risk prevents a safe timely fix, assess a scoped revert and its
dependencies. Protect data and stable contracts; a revert is not automatically
safe after a storage migration. Report remaining risk and last-good baseline.

## 3. Performance: measure what users experience

State metric, objective, workload, machine architecture, OS, runtime/compiler,
build, dataset, network, cache/warm-up and load profile. Measure cold start and
warm navigation separately; make versions and workload reproducible. Use enough
runs for variance, median and p95/p99 when sample size supports them; report
sample count and units. Never invent confidence or compare apples to oranges.

Break latency into the actual critical path: user input, layout/render/paint,
bundle/tree load, process boot, JIT/GC, queue wait, DB/query, network/transport,
auth, model/tool routing, native operation, serialization and response/render.
Collect time/CPU/memory/IO counters and traces; distinguish wall clock, CPU
time, memory RSS, allocation churn, peak memory, concurrency, I/O and throughput.
Use `perf stat`/`perf record` on authorized Linux processes or platform tools
such as Instruments, Node CPU profiles, browser Performance/Network, database
EXPLAIN and provider metrics where available. Verify tool availability and
permissions before use. Profiling overhead can alter behavior; confirm with
separate benchmark runs. Never expose sensitive profiles or credentials.

Optimize measured dominant cost. Remove unnecessary duplicated work and
round trips before micro-optimizing. Prefer lower allocation and contiguous data,
bounded batches, appropriate indexes/caches, lazy loading only where it improves
real interactions, amortized setup and explicit invalidation. Parallelism can
increase wait/pressure or reduce cache locality. If fraction p of time speeds up
by factor s, ideal overall speedup is 1/((1-p)+p/s); identify bottleneck before
changing languages. Compare optimized builds with baseline at compatible semantics.
A rewrite in Rust/C++ is not itself a performance result.

**Acceptance table:** change, benchmark command, commit, repeated baseline and
candidate, distribution/units, change %, correctness results, hardware/runtime,
conditions, and residual bottleneck. Include negative measurements.

## 4. Build, test, package, and release

Use the repository's real task graph/lockfiles, not guessed test scripts.
Run focused unit/contract tests, integration across actual boundaries, clean
build/pack/install, supported platform matrix, migration replay/recovery, negative
auth and cancellation tests as appropriate. Confirm dependency changes, compile
warnings, symbol and ABI compatibility, package contents and actual commands in
the distributed artifact. Tests must assert behavior, not merely status or existence.
When using mocks, label them and prove real integration separately.

Use existing progression guard, release hooks, CI and runtime receipts. Required
gate for a stable release: exact source and target, relevant checks passing,
actually installed/deployed revision, observable real user journey, persistence
and handoff where relevant, health metrics, rollback/recovery and known limitations.
Block advancement on a known regression or unverified critical contract; do not
change test expectations simply to get green. Rollback must address versioned
schemas and external side effects. Keep technical debt and blocked status visible.
