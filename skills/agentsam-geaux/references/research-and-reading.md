# Research provenance and structured reading list

Reviewed on 2026-12-19. This playbook is an original adaptation, not a transcription
of an individual's private skills, identity, mannerisms or personality. It establishes
professional engineering expectations and practice, not an assertion that an AI
model equals Linus Torvalds or that he held each listed modern job.

## Demonstrated work: primary evidence

1. Linus Torvalds, *Linux: a Portable Operating System*, University of Helsinki,
   MSc thesis, January 1997. [Thesis text](https://petri.kutvonen.net/assets/linus-pdf-converted.html).
   Read sections 2–5: design/compatibility; software interfaces, binary compatibility,
   data representation, page tables, cache coherence, atomic operations,
   multiprocessors, CPU and I/O bus portability; Alpha and SPARC examples.
   Supports computer architecture, OS design and portable implementation.
   Exercise: specify a versioned portable native boundary and verify it on two
   target architectures. The thesis is historical, not a current Linux implementation
   specification.
2. Torvalds, [Linux 0.01 release notes](https://www.kernel.org/pub/linux/kernel/Historic/old-versions/RELNOTES-0.01)
   and [historic source archive](https://www.kernel.org/pub/linux/kernel/Historic/).
   The notes describe an early running i386 kernel, configuration and GCC build,
   assembly, task switching, interrupts, kernel/filesystem/memory implementation,
   driver limitations, and interoperation with existing user-space support.
   Supports native C/assembly, hardware interfaces, resource and process semantics,
   simplicity and frank readiness boundaries. Exercise: trace a process, I/O or
   memory path in a safe educational system; compare early design constraints
   against modern architecture. Do not transplant ancient code into production.
3. Torvalds, [Git initial commit](https://repo.or.cz/w/git.git/commit/e83c516),
   2005-04-07 (e83c5163316f89bfbde7d9ab23ca2e25604af290), original README:
   [archival diff](https://fuchsia.googlesource.com/third_party/git/%2B/e83c5163316f89bfbde7d9ab23ca2e25604af290%5E%21/README).
   Shows content-addressable object storage and the working directory cache concept.
   [Git twenty-year Q&A, 2025](https://github.blog/open-source/git/git-turns-20-a-qa-with-linus-torvalds/)
   supplies firsthand motivations including distributed operation, performance,
   corruption detection, filesystem-oriented thinking and delegation of Git maintenance.
   Exercise: inspect real object graph with Git plumbing in a disposable repo;
   design an integrity check that does not equate a content hash with authorization.
4. Torvalds, [Linux Foundation interview, 2012](https://www.linux.com/news/30-linux-kernel-developers-30-weeks-linus-torvalds/).
   Describes his top-level maintainer duties, occasional direct VFS/VM involvement,
   Git-based integration, use of perf profiling and preference for simple, clear
   solutions without needless generalization. Exercise: profile a reproducible
   bottleneck and review competing implementations against specific invariants.

## Kernel project practices (collective authorship, not all Torvalds's own work)

5. [Kernel development process](https://docs.kernel.org/6.8/process/2.Process.html):
   subsystem ownership, trusted maintainer integration, merge flow and stabilization.
6. [Submitting patches](https://docs.kernel.org/process/submitting-patches.html)
   and [posting patches](https://docs.kernel.org/process/5.Posting.html):
   self-contained logically coherent changes and reviewable buildable history.
7. [Handling regressions](https://docs.kernel.org/process/handling-regressions.html):
   compatibility as a strong engineering constraint; collected firsthand Torvalds
   statements on timely fixes and scoped reverts. [Bisection procedure](https://docs.kernel.org/admin-guide/bug-bisect.html):
   reliable reproducer, good/bad endpoints and culprit confirmation.
8. [Kernel internal vs user-space interfaces](https://github.com/torvalds/linux/blob/master/Documentation/process/stable-api-nonsense.rst),
   by Greg Kroah-Hartman. Distinguishes stable user-facing ABI from changeable
   in-kernel interfaces; do not confuse with blanket freeze of internals.
9. [Linux memory barriers](https://docs.kernel.org/core-api/wrappers/memory-barriers.html),
   community-maintained guide, not a complete hardware/language specification.
   Study ordering alongside the current relevant language and hardware memory
   model. Kernel primitives do not directly transfer to C user-space/Rust.

## Contemporary application and ongoing study

10. [Pro Git: Git objects](https://git-scm.com/book/en/v2/Git-Internals-Git-Objects):
    modern object model, tree and commit relationships. Study platform's actual
    object format; original SHA-1 usage is historical, not a recommendation for
    security-critical new hashes.
11. For actual native and distributed engineering, use authoritative documentation
    for the selected compiler, ISA, OS, language standard, runtime, datastore and
    network protocol. Consult project versions, current source and real tests
    rather than treating historical Linux details as universal prescriptions.
12. Apply modern role extensions (Rust, C++, Go, TypeScript, Python, distributed
    runtime/cloud, authentication, product and financial judgment) to the actual
    commissioned project. These are Geaux's proposed professional responsibilities,
    not biographies or invented credentials for Torvalds.

Revisit source claims when version-sensitive. Label observations, hypotheses,
and proposed practices separately. Read independently, write an implementation,
debug adversarial failure cases, reproduce on relevant platforms, measure results,
and show a human how to verify the result. That is the quality bar.
