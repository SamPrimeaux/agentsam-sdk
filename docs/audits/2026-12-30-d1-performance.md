# D1 hot query performance wave — 2026-12-30

## Ownership and scope

Local Studio's existing D1 binding remains the only relational owner. This
wave adds no D1 databases, tables, duplicated grants, caching of authorization
decisions, or service bindings. No historical migration is modified. The
index-only migration has a separately stored rollback, with no data deletion.

## Production baseline (read-only observations)

The supplied seven-day D1 Insights report identifies:
- OAuth schema discovery: 8,241 executions, 27,325,941 rows read.
- Tool registry: 16,704 executions, 15,072,648 rows read.
- Refresh-family revocation: 8,540 executions, 8,942,786 rows read.
- Table introspection: 103,570 calls, 3,617,134 rows read.
- GitHub delivery diagnostics: 131 executions, 5,170,314 rows read.
- Error aggregation and security discovery: multiple global scans; retention
  queries also scan the error table even when deleting no records.

Cloudflare read-only D1 query results: 3,319 rows read for the original
OAuth DDL lookup, 1,571 for the equivalent two-table LIMIT 2 lookup.
The live auth_sessions table has every field in the explicit current-schema
session projection. The database has 755 tables and read replication disabled.
No credentials or application-row contents were exported.

## Implementation

- IAM session reads use the existing explicit projection in one statement.
  An exact missing-optional-column error activates the established legacy
  schema adapter; mandatory-column or transport errors still fail closed.
  Write paths needing several optional fields take one schema snapshot.
- RC schema shape has a positive-only 30-second per-binding cache; a new
  binding/version has no cache. The registrant must be active on **every**
  request, and resource, membership, key, scopes and grants remain live.
  Failed probes are not memoized. The cold DDL check retains all prior gates.
- Tool discovery starts from distinct account installations, then makes
  disjoint indexed account/global tool lookups. This preserves multiple
  installations, disabled-plugin behavior and tenant isolation.
- GitHub delivery diagnostics factor common trusted-provider/signature/valid-
  JSON/app/hook predicates, preserving account ownership and the unassigned
  receiver restriction; malformed JSON is guarded.
- Nine targeted non-unique indexes cover OAuth families, error aggregation
  and narrowly scoped retention, security tenant discovery and audit counts,
  active plugin tools, and verified GitHub events. A proposed second
  secret-audit date-first index was discarded after the benchmark demonstrated
  the tenant/date covering index supports both query shapes with statistics.

## Verification and release gate

The focused regression suite includes real SQLite query plans and before/after
row parity, rollback, duplicate plugin installs and tenant scoping, invalid
metadata, missing schema and inactive registrants, existing OAuth consent and
native PKCE paths, and 10,000 session resolutions over fresh binding wrappers:
exactly one query each, no probes. Synthetic plans demonstrate access paths;
they are not production performance measurements.

Cloudflare recommends PRAGMA optimize after index creation. Run it only after
the approved migration is applied, then compare D1 Insights in a fresh window.
Do not apply all unrecorded migrations blindly: a read-only comparison found
26 active historical Local Studio migrations absent from the D1 ledger,
including 1500_rc_cimd_client_auth.sql whose schema effects are already live.
Audit and reconcile each independently; replaying non-idempotent ALTER TABLE
statements on production is not a safe repair. Do not mark unknown history as
applied. The new index-only migration is independent of those data changes and
must be reviewed against the live DDL, tracked by the normal D1 ledger, and
run only from the synchronized canonical main revision.

No read replication, analytics migration, webhook retention policy, or
terminal heartbeat semantics are changed by this wave. Those require actual
workload and owner-specific contract evidence; the few global diagnostic
terminal_jobs scans do not justify a new index or a new database.

