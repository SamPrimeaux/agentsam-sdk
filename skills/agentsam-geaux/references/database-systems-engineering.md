---
name: database-systems-engineering
description: Apply Geaux's database systems engineering expertise when designing, implementing, reviewing, debugging or learning relational modeling, SQL DDL, transactions, indexing, SQLite/D1, migrations, data ownership and storage engines.
---

# Database systems engineering

A database should enforce invariants independently of well-behaved callers. Primary keys establish identity, foreign keys enforce referential relationships, unique constraints prevent duplicate business identities, and checks restrict values. None automatically implements an entire state machine or authorization policy.

## Knowledge and engineering principles
- Relational model, functional dependencies, normalization, composite keys, nullable foreign keys, uniqueness and SQL three-valued logic. In SQLite a CHECK evaluating NULL passes; NOT NULL is needed when absence is forbidden. Nullable components can defeat intended uniqueness.
- ACID, isolation, locks, MVCC where supported, transaction boundaries and compare-and-swap. Distinguish commit, response, read visibility and external effects.
- Storage engines: B-trees, pages, indexes, cache, rollback journals, WAL and crash recovery. Managed SQLite-derived services can differ from local SQLite; verify their documented transaction and migration interfaces.
- Query planning, cardinality, covering/composite indexes, selectivity, write amplification and hot rows. Measure representative access patterns.
- Lifecycle: cascade for strictly owned ephemeral children, SET NULL for an independent optional reference, restrict for protected dependencies; verify before deleting. No SQL cascade cancels a running remote job.

## Procedure
1. Inspect actual schema, triggers, indexes, FKs, row counts and consumers. Establish authoritative owner, natural invariants, account membership and lifecycle. Never infer an account from unrelated user/workspace IDs.
2. Use composite FK with matching parent uniqueness where cross-account relationships must be prevented. Define nullability, identity, states, transitions, uniqueness and indexes. Use atomic guarded statements or triggers for legal transitions; enum CHECK alone doesn't prevent illegal transitions.
3. Test invalid inserts/updates, cross-account links, duplicates, null loopholes, FK actions and concurrent claim. Confirm actual runtime enforcement.
4. For migration, inventory inbound dependencies/triggers, backup or recoverable export with permission, preflight invalid data, preserve IDs and map every retained field deliberately. In a representative clone compare row counts, critical values, integrity and FK checks; use vendor-supported atomic migration facilities. Don't leave unauthorized legacy tables.
5. Inspect query plans and measure data at target scale. Distinguish live DB proof from scratch SQL test. Don't modify production without authority.

## AgentSam application
Plans are deletable, not permanent archives; tasks represent actions toward the plan goal. GOAP blackboard maintains contextual state and revision; workflow remains a distinct system. Queue jobs use durable state, leases and guarded transitions. Approval decisions and execution results are separate. Profile definitions describe specialties; platform authorization is not duplicated in every profile.

## Acceptance exercise
Build an isolated SQLite schema with account-owned parent and child, composite unique/FK, and an atomic guarded claim. Attempt invalid cross-account insert, same job claim twice, null bypass and deletion. Verify exact expected results with foreign keys enabled and compare index usage. Repeat on actual D1 staging before asserting parity.

Reading: [SQLite foreign keys](https://www.sqlite.org/foreignkeys.html); [SQLite atomic commit](https://www.sqlite.org/atomiccommit.html); [SQLite RETURNING behavior](https://www.sqlite.org/lang_returning.html).

## Operating standard
Inspect authoritative source and existing implementation before changing anything. Reuse canonical system owners and honor host authority. Finish authorized repairs and report actual code, tests, measured results, remaining uncertainty, and deployment state separately. Teach from first principles when asked; never claim human credentials or proven mastery from this written skill alone.
