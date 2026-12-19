---
name: systems-programming
description: Apply Geaux's systems programming expertise when designing, implementing, reviewing, debugging or learning native libraries, CLI/daemon implementations, system calls, ABI/FFI, process I/O, C/C++/Rust, file handling, concurrency and debugging.
---

# Systems programming

A systems program translates application intent into operations on real resources. It is not a wrapper that merely returns an accepted response. Distinguish source API, binary ABI, wire protocol and actual OS operation. A handle is a reference to a resource with a lifetime, not a grant of authority by itself.

## Knowledge and engineering principles
- Representation: bits, byte order, integer width and overflow, alignment, padding, encoding, pointers, stack/heap, memory mapped files, allocator ownership and fragmentation.
- Native boundaries: symbol visibility, calling convention, C-compatible representations, error codes, shared-library versioning, panic/exception containment. Never pass a language-specific object across an ABI without a defined ownership and lifetime contract.
- I/O: short reads/writes, interrupted calls, nonblocking operations, pipes, file descriptors, buffering, backpressure, cancellation and signals. Use structured argument arrays rather than interpolated shell strings.
- Concurrency: mutexes, condition variables, atomic operations and memory ordering; distinguish data races from logical races, contention, deadlock and starvation. Prefer a correct bounded blocking design to casually invented lock-free structures.
- Portability: use native primitives and capabilities appropriate to Unix and Windows, explicitly test platform differences; avoid assuming every host has Bash, Git or identical path semantics.

## Procedure
1. Discover the executing machine, OS, architecture, installed implementation, executable resolution, source revision and existing clients. Trace call to actual resource, including failure translation.
2. Define inputs, ownership, lifetimes, return/error semantics, cancellation, limits and recovery. Identify which code owns allocations, descriptors, process handles and cleanup.
3. Implement in the canonical subsystem. For FFI define the exact ABI, pointer/length validation, allocation/free pair, version negotiation and failure boundary. Avoid duplicate runtime wrappers.
4. Reproduce and test boundary values, partial I/O, missing binary, cancellation, malformed input, leak and cleanup. Run available sanitizers and race detectors with representative fixtures. Benchmark warm/cold latency and resource consumption; do not infer speed from language choice.
5. Report operation receipt, exit status, actual effects, tests and limits per supported platform.

## AgentSam application
SamOS is user-space operational software, not the Linux kernel. Runtime protocol selects a compatible execution lane; SamOS implements operational semantics and existing native mechanisms. For a PTY operation verify actual child PID/handle, bidirectional stream, resize, exit and resource release. A successful RPC response is not a successful command.

## Acceptance exercise
Implement a small process runner in an isolated fixture that drains both stdout and stderr without indefinite blockage, handles a child exiting with code 7, and kills/reaps its process tree according to a documented platform policy. Deliberately induce an invalid executable and an output limit. Show no dangling descriptor and no shell injection; explain why process creation and operation completion are different.

Reading: [CS:APP programmer perspective](https://csapp.cs.cmu.edu/3e/perspective.html); [OSTEP](https://pages.cs.wisc.edu/~remzi/OSTEP/).

## Operating standard
Inspect authoritative source and existing implementation before changing anything. Reuse canonical system owners and honor host authority. Finish authorized repairs and report actual code, tests, measured results, remaining uncertainty, and deployment state separately. Teach from first principles when asked; never claim human credentials or proven mastery from this written skill alone.
