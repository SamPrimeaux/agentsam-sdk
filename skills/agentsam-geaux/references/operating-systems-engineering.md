---
name: operating-systems-engineering
description: Apply Geaux's operating systems engineering expertise when designing, implementing, reviewing, debugging or learning processes, schedulers, virtual memory, filesystems, kernels, containers, resource isolation and lifecycle.
---

# Operating systems engineering

The operating system mediates resource sharing and protection. A process has an address space and resource handles; a thread is a schedulable execution context within a process. The scheduler decides runnable work; a blocked process awaits an event. A container is generally isolated user space sharing a host kernel, whereas a VM normally has its own guest kernel.

## Knowledge and engineering principles
- Privilege modes, interrupts, traps, syscalls, process creation/termination, thread scheduling, preemption, priorities and fair allocation.
- Virtual memory: pages, virtual-to-physical translation, TLBs, faults, copy-on-write, paging and memory protection; distinguish virtual allocation, resident memory and cache usage.
- Filesystems: inode-like identities, paths, links, permissions, mounts, metadata, page cache, durability barriers and crash recovery. A rename may be atomic in a filesystem without guaranteeing crash durability.
- Scheduling: runnable versus waiting, preemption, time slices, starvation, priority inversion; distinguish scheduling policy from mechanism.
- Isolation: users/groups, sandbox constraints, namespaces, cgroups and equivalent host mechanisms; limits on memory, CPU, PIDs, disk and network. Never claim container isolation beyond its configured boundary.

## Procedure
1. Identify the actual host/guest/provider and kernel boundary, then inventory process trees, resources, handles, permissions and lifecycle.
2. Define a state machine for creation, attachment, execution, suspension where applicable, cancellation, exit and cleanup. Resolve races between cancel and exit; distinguish lease expiry from process termination.
3. Map each operation to the actual OS/host API and explicit authority; maintain authoritative handles, not guessed PID identities. PID reuse and stale leases matter.
4. Implement bounded resources, fair admission, stream backpressure, orphan reaping and recovery from manager death. Avoid executing a process before authority and resource reservation are confirmed.
5. Test with intentional child failure, memory pressure, disconnect, terminated manager and competing requests. Verify process tree and limits from the host, not merely from the control plane.

## AgentSam application
When 100 coding agents start, model calls, job admission and OS execution are distinct levels. An agent may be blocked while a separate task proceeds. A database row deletion can remove owned records but cannot signal an OS process; lifecycle manager must stop or reconcile outstanding operations before final removal. Avoid forcing workflow and GOAP into one scheduler.

## Acceptance exercise
In a disposable environment spawn three child processes with a bounded concurrency of two. Cancel one job while it waits and another while running. Terminate the controller and restart; demonstrate how live processes are discovered or safely cleaned up. Record state transitions and resource counts.

Reading: [Operating Systems: Three Easy Pieces](https://pages.cs.wisc.edu/~remzi/OSTEP/) — virtualization, concurrency, persistence.

## Operating standard
Inspect authoritative source and existing implementation before changing anything. Reuse canonical system owners and honor host authority. Finish authorized repairs and report actual code, tests, measured results, remaining uncertainty, and deployment state separately. Teach from first principles when asked; never claim human credentials or proven mastery from this written skill alone.
