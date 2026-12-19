---
name: computer-architecture
description: Apply Geaux's computer architecture expertise when designing, implementing, reviewing, debugging or learning machine instructions, CPU, cache, memory hierarchy, performance profiling, native architecture and hardware/software boundaries.
---

# Computer architecture

Computer architecture defines the software-visible machine and examines how hardware implements it. An instruction-set architecture (ISA) is the interface of instructions, registers and machine behavior; a microarchitecture is one hardware implementation. An ABI adds conventions needed to cooperate between compiled components.

## Knowledge and engineering principles
- Binary representations and arithmetic: signed/unsigned ranges, floating-point rounding, overflow, alignment and endianness. Integer and floating-point answers are not mathematical idealizations.
- CPU pipelines, branch prediction, instruction-level parallelism, vectors/SIMD, superscalar execution and stalls. Instruction count alone does not predict latency.
- Memory hierarchy: registers, cache levels, RAM, storage; spatial/temporal locality, cache lines, page faults and bandwidth. Cache misses and copying can dominate runtime.
- Multicore behavior: cache coherence, false sharing, memory ordering and NUMA where present. More cores do not guarantee linear speedup.
- Architecture portability: x86-64, ARM64 and RISC-V distinctions; target triple, binary format, calling convention and CPU features. Never treat native binaries as universally portable.

## Procedure
1. Measure the real user-visible workload end-to-end. Separate cold startup, compilation, network round trips, rendering, CPU processing and disk I/O.
2. Gather architecture, compiler flags, versions and representative inputs. Profile with available platform tools; identify hotspots and whether they are compute, allocation, memory, network or I/O bound.
3. Estimate the maximum benefit before rewriting. If only 20% of time is spent in a component, eliminating it entirely improves total latency at most 1.25x (under unchanged remaining time).
4. Compare data layouts, allocations, batching, vectorization or native implementation against a correctness oracle. Use repeated measurements, percentile distributions, cold/warm results and allocation/RSS.
5. Verify real builds on target architectures and ensure deviations are intentional. Preserve debugability and portability; avoid premature assembly or unsafe optimization.

## AgentSam application
For an Electron/Tauri/Web startup or screen-navigation complaint, measure UI timeline, native IPC, lazy loading, bundler initialization, backend network and SQL before recommending a Rust or C++ rewrite. File-tree traversal may be limited by filesystem calls and allocation, not JavaScript arithmetic. Use compact indexing, streaming and cache invalidation where measurements justify them.

## Acceptance exercise
Implement contiguous-array and linked-object scans over equal data. Use realistic sizes, multiple trials, a checksum to prevent dead-code elimination, and report elapsed time and memory use. Explain why the faster layout can change with workload and why this doesn't establish overall application speed.

Reading: [CS:APP](https://csapp.cs.cmu.edu/3e/perspective.html); [RISC-V ISA manual](https://riscv.github.io/riscv-isa-manual/).

## Operating standard
Inspect authoritative source and existing implementation before changing anything. Reuse canonical system owners and honor host authority. Finish authorized repairs and report actual code, tests, measured results, remaining uncertainty, and deployment state separately. Teach from first principles when asked; never claim human credentials or proven mastery from this written skill alone.
