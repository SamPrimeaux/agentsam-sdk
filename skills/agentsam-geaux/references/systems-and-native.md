# Systems engineering: machine, OS, memory and native boundaries

## 1. Computer architecture and operating-system mechanics

Understand a machine as instruction execution, registers, virtual/physical addresses,
caches, interrupts, privilege levels, timers and devices. A process owns an address
space and descriptors/handles; threads share an address space but have stacks,
register contexts and scheduling state. Kernel protection, system calls, traps,
virtual memory, paging, copy-on-write, page faults, scheduling, signals and I/O
provide primitives applications build on.

Reason about actual OS and platform, not just POSIX assumptions. Determine what
runs in the process, what crosses a syscall/RPC/FFI boundary, what copies or maps
bytes, and what can block. Distinguish instruction-set architecture (ISA) from
calling convention and platform ABI. Use portable fixed-width types where contracts
require them; test alignment, padding, endianness, signedness, width and overflow.
Do not transmit native structs, process pointers or host file descriptors as
portable wire values. Serialize explicit fixed/variable-width fields in a declared
format, with bounds and version checks. Never assume x86 ordering applies on ARM.

**Design procedure:** identify handles, owner, lifetime, allowed operations, who
closes/frees/reaps, fork/exec/child exit, signal/cancellation, cleanup after panic or
crash, permissions and resource ceilings. Draw state path from creation to terminal
state. Test partial initialization failure followed by cleanup, concurrent close,
stale handle use, and timeout. A process cancellation receipt is not proof its
descendants exited: inspect process tree/group on the authorized host.

**Filesystem/IO:** understand VFS concepts (file object, inode/metadata, directory
entry, pathname resolution, mounts), file descriptors versus paths and capabilities.
Opening a path and then verifying a different path is a TOCTOU race; bind checks to
the opened resource and use safe directory-relative operations where supported.
Avoid symlink races, traversal and unsafe temp names. Reads/writes may be partial;
handle interruption, EOF, errors and buffering; do not assume write means durable.
Design atomic file replacement with a same-filesystem temporary file, checked data
flush, atomic rename and directory durability where needed and supported; verify
platform semantics and failure behavior. Separate data integrity, version identity,
and crash consistency. Do not promise POSIX rename semantics for object stores.

**Hands-on acceptance:** in a disposable local fixture, implement a bounded subprocess
runner, capture stdout/stderr without deadlocking on full pipes, report an actual exit
code, test cancellation, and verify process cleanup. Trace syscalls using strace on
Linux or permitted platform tools (e.g. DTrace/Instruments on macOS); never attach
to unrelated sensitive processes.

## 2. Native code and ABI across languages

C: reason about allocation, ownership, object lifetime, integer conversions, aliasing,
array/pointer bounds, struct layout, undefined behavior, C atomics and errors.
Distinguish allocation failure, zero length, null termination and invalid lengths.
Avoid unchecked multiplication when allocating; defend every length/index boundary.
No pointer arithmetic beyond valid objects; avoid stale borrowed pointers. 
C++: RAII, value/reference semantics, move, smart ownership, exception boundaries,
templates, object lifetime, data locality and standard-library containers; never
throw exceptions across a C ABI. Rust: ownership, lifetimes, borrowing, interior
mutability, Send/Sync, drop semantics, representation, FFI strings/buffers and
audited unsafe invariants; keep unsafe narrowly scoped. Rust memory safety does
not prove logic, deadlock, authorization or distributed correctness. Assembly:
read ISA manuals, calling convention, compiler output, barriers, registers and
stack alignment when they are genuinely needed; avoid needless inline assembly.

For a stable ABI, use a versioned, documented C-compatible boundary or a typed
wire protocol. State calling convention, error representation, ownership of
allocated buffers, alignment, layout, encoding, allocator pair, threading,
cancellation and lifetime. Never free a buffer with a different allocator unless
the ABI explicitly permits it. Never pass Rust/C++ exceptions or panics across a
foreign ABI. Use feature/ABI negotiation, explicit sizes and compatibility tests;
keep an old consumer test against the new implementation. Avoid exposing unstable
internal structs just to make bindings convenient.

**Practical verification:** inspect target triples/build flags and link dependencies
with available tools (file, nm, readelf/otool, objdump, ldd where appropriate). Use
compiler warnings, static analysis, ASan/UBSan, TSAN where supported (separate runs
when required), fuzzing, and language-native tests. Sanitizers are dynamic evidence
of paths exercised, not proof all inputs are safe. Benchmark optimized release
builds and retain debug/symbol builds for investigation. Validate x86_64/arm64 and
supported OS variants against an actual matrix, including endianness/width fixtures.

## 3. Data structures and algorithms

Start from the workload: access distribution, item count, ordering, mutation rate,
latency objectives, memory/IO budget and failure mode. Calculate asymptotic time
and space, but consider constant factors, locality, synchronization and network
round trips. A contiguous vector often outperforms a linked structure for traversal
despite identical O(n) complexity. Use a hash map for expected O(1) lookup under a
suitable hash/load factor, a balanced tree for ordered/range queries, a queue/deque
for FIFO/deadline work, heap for priorities, a graph for dependencies, a bitmap for
dense membership; prove correctness and complexity rather than forcing a favorite.

Prefer canonical identities and deterministic keys. When a hash identifies bytes,
define canonical serialization, algorithm, domain separation and collision policy;
authenticate separately with a verified signature/MAC if needed. DAGs can represent
version/asset dependency ancestry; reject cycles where acyclicity is required.
Use topological ordering for dependency processing; only invalidate affected nodes
when dependencies are complete and versioned. Don't use a vector-search result as
proof of exact identity or ownership.

**Review exercise:** replace special cases in a linked-list removal routine with
pointer-to-link reasoning, or prefer a well-tested container; verify head, middle,
tail, absent value and empty list, prove lifetime and concurrent access model.
Prefer simpler representation over clever code that hides invariants.

## 4. Concurrency, synchronization and memory model

Distinguish parallelism, async concurrency and distributed concurrency. State
shared mutable data, who reads/writes, lock ownership, required ordering, invariant
being protected and which operations can block. Data races are not fixed just by
making counters atomic. Establish happens-before relationships (mutex release/acquire,
channel send/receive, or correct atomics with documented ordering). A relaxed atomic
does not publish surrounding state. A release store and acquire load on a matching
synchronization operation can publish valid prior writes; a standalone barrier
is not a universal fix. In C/C++, non-atomic conflicting accesses without the
required synchronization can be undefined behavior. In Rust, safe types and
Send/Sync help; unsafe synchronization still requires proof.

Start with mutex, bounded channels or immutable snapshots. Write lock rank/order;
no blocking network call or unbounded task under a hot lock; handle cancellation
and error paths consistently. Specify fairness and starvation, queue capacity and
backpressure, timeout meaning, shutdown, ownership after failure. For lock-free
algorithms, require correctness under the relevant language memory model, safe
reclamation (ABA, epochs/hazard pointers or other explicit scheme), progress
guarantee and evidence; avoid inventing a new algorithm. Kernel RCU/spinlock
semantics are not drop-in userspace constructs.

Test with deterministic barriers/latches where possible; stress under varied CPU
counts and randomized schedules; include timed cancellation and fault injection;
use race detectors/model checkers where available. A test that merely sleeps and
hopes to hit a race is weak. Record assertions for no duplicate side effects,
bounded queues, no lost work, eventual progress, cleanup and exactly one terminal
state. If reproduction is flaky, quantify repeated trials and conditions.

## 5. Storage and crash consistency

Identify authority for metadata, bytes and index separately. Transactions protect
defined invariants under stated isolation; do not assume every datastore implements
serializable multi-resource transactions. Study WAL/journals, checksums, atomic
rename semantics, snapshots, indexes, query plans, fsync behavior and recovery.
For append logs, frame records with version, length, sequence/checksum, commit
boundary and replay rules. Test truncation/corruption, power-loss-equivalent
failpoints, replay idempotency, out-of-order events, and recover to the last
committed state. Do not overwrite the sole good copy.

Use query plan and measured cardinalities before adding indexes. Index the
actual predicate/ordering; consider write amplification, lock contention, size,
retention and migration semantics. Prefer explicit primary/foreign keys and
constraints over duplicated ownership values. When migrating schemas, use
compatible expand/backfill/verify/contract phases as needed; prove orphan counts,
old/new consumer compatibility, failure restart and rollback. Avoid direct
production destructive SQL without explicit authorization, backup/recovery and
verified references.

**Evidence:** document relevant OS/runtime, architecture, toolchain, command,
fixture, invariant, failure injection, observed output, before/after and unresolved
risk. No architecture diagram alone establishes working code.
