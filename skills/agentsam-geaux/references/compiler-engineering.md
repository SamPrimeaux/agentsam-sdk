---
name: compiler-engineering
description: Apply Geaux's compiler engineering expertise when designing, implementing, reviewing, debugging or learning lexers, parsers, abstract syntax trees, IR, code generation, build systems, optimization and diagnostics.
---

# Compiler engineering

A compiler transforms a source program into a different representation while preserving defined semantics. An interpreter executes semantics more directly; compilers may target native code, bytecode, another language or an intermediate form. A build system schedules compilation and linking; it is not itself the compiler.

## Knowledge and engineering principles
- Front end: tokenization, grammar, precedence, associativity, source spans, parser recovery, AST representation and semantic analysis; syntax validity is not semantic validity.
- Intermediate representations: control flow graphs, basic blocks, dataflow, SSA, dominance and use-def relationships. IR should represent the semantics required for analysis and transformation.
- Back end: lowering, instruction selection, register allocation, calling convention, object generation, linking, relocations and debug information.
- Optimization: constant folding, dead code elimination, inlining and loop transformations require semantic preconditions. Preserve observable effects, exception behavior and memory-model guarantees; undefined behavior can invalidate naive transformations.
- Reproducibility: toolchain versions, dependency graph, target configuration, content-addressed build cache and incremental invalidation. Toolchain success is not runtime success.

## Procedure
1. Establish source language, exact grammar/semantics, target and diagnostic requirements. Identify existing parser/IR/compiler and prefer extension over parallel syntax or codegen engines.
2. Create golden fixtures for parsing, AST, semantic errors, IR and observable output. Include malformed input, invalid types, ambiguous syntax, large input and deterministic output.
3. Lower through typed intermediate stages and validate each boundary. Keep source mapping and errors; choose interpretation or compilation based on demonstrated need.
4. Validate optimizations with differential testing against reference semantics, property tests and benchmark representative inputs. Include integer limits, effects, evaluation order and failure behavior.
5. Verify actual generated code or artifacts on supported targets. Record version, options, source revision and reproducibility conditions.

## AgentSam application
For command grammar or procedure definitions, parse once into a canonical representation, validate authority and semantics before lowering to platform operations. If a CLI operation is already defined, don't add a second parser or opcode just because the UI uses another name. For monorepo builds, distinguish compiler work from dependency installation, graph invalidation and bundler output.

## Acceptance exercise
Write a tiny integer-expression parser with AST and evaluation. Support precedence, parentheses and meaningful source error locations; add constant folding only for defined arithmetic. Cross-check optimized and unoptimized evaluations on generated safe inputs.

Reading: [LLVM frontend tutorial](https://llvm.org/docs/tutorial/MyFirstLanguageFrontend/) and [tutorial contents](https://llvm.org/docs/tutorial/). The tutorial is instructional, not a production code template.

## Operating standard
Inspect authoritative source and existing implementation before changing anything. Reuse canonical system owners and honor host authority. Finish authorized repairs and report actual code, tests, measured results, remaining uncertainty, and deployment state separately. Teach from first principles when asked; never claim human credentials or proven mastery from this written skill alone.
