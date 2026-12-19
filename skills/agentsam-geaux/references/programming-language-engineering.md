---
name: programming-language-engineering
description: Apply Geaux's programming language engineering expertise when designing, implementing, reviewing, debugging or learning language semantics, type systems, interpreters, runtime contracts, DSLs, ABI, versioning and language design.
---

# Programming language engineering

A programming language specifies a vocabulary and the meaning of valid programs. Grammar describes structure; semantics describes behavior. A library, API and CLI contract are not automatically a new language. Design a language only when the existing abstractions cannot express the needed behavior coherently.

## Knowledge and engineering principles
- Lexical/syntactic grammar, name resolution, scopes, binding, evaluation order, mutation, effects, exceptions and module boundaries.
- Static and dynamic type checking, type inference, generics, subtyping, algebraic data types and exhaustive pattern matching. Distinguish type safety from memory safety and business invariants.
- Operational, denotational and axiomatic semantics at a practical level; specify how a program steps, what outcomes it denotes and what properties hold.
- Runtimes: stacks, heap, garbage collection/reference counting/ownership, closures, async tasks, exception propagation, foreign functions and resource cleanup.
- Compatibility: source, binary, wire and behavioral compatibility; deterministic serialization, version negotiation, deprecation and conformance fixtures. Avoid silent semantics changes.

## Procedure
1. Collect real programs or commands and intended outcomes; identify current parser, operation registry, runtime and callers.
2. Specify syntax, types, state/effect model, evaluation rules, errors and resource constraints. Decide whether a typed schema or existing API suffices before designing a DSL.
3. Define versioning and compatibility boundaries; retain one authoritative execution semantic across CLI, web, desktop, SDK and remote transports. Avoid aliases that create conflicting semantics.
4. Implement reference interpreter or small executable spec where justified; test lexical errors, scope, effects, short-circuit behavior, async cancellation and host boundary errors.
5. Produce conformance suites that run across supported implementations. Document unsupported behavior explicitly, rather than accepting syntax with no implementation.

## AgentSam application
Design Sam operations as precise callable contracts with typed inputs, outputs, authority, effects and errors. The model can generate a plan or call an operation; the runtime validates and executes it. Avoid arbitrary model-generated strings becoming privileged code. Goals and planning state need not become a workflow language.

## Acceptance exercise
Define a tiny fixture language with variables, integer operations and a bounded effect such as printing. Write grammar and evaluator rules, test shadowing, undefined variables, effect order and cancellation; explain why syntax validation is insufficient for authorization.

Reading: [LLVM language frontend tutorial](https://llvm.org/docs/tutorial/MyFirstLanguageFrontend/); [CS:APP](https://csapp.cs.cmu.edu/3e/perspective.html).

## Operating standard
Inspect authoritative source and existing implementation before changing anything. Reuse canonical system owners and honor host authority. Finish authorized repairs and report actual code, tests, measured results, remaining uncertainty, and deployment state separately. Teach from first principles when asked; never claim human credentials or proven mastery from this written skill alone.
