# Load budget: 10,000 concurrent users

Acceptance criteria for hot-path work. D1 is the constraint: one writer,
bounded reads. Workers scale isolates; D1 does not scale with them, so
every per-user steady-state cost is multiplied by 10,000 against the same
database. Measured Dec 2026 baseline (essentially one user): 105k
requests/7d, 318M D1 rows read, 663k write queries — query amplification,
not JS speed.

## Budgets (steady state, per user unless stated)

| Path | Budget |
| --- | --- |
| Registry read (`GET /api/connections`), unchanged grant/pack state | **0 D1 writes**, bounded reads, singleflight per account |
| Machine heartbeat (30s cadence) | ≤2 writes/min/machine; unchanged tunnel = 0 writes |
| Session resolution | ≤2 D1 statements (no per-column schema probes) |
| Any poller | pauses when tab hidden, jittered, exponential backoff on failure; no fixed-rate retry against a failing backend |
| Expensive fanouts | bounded concurrency per isolate; excess sheds as 503 + `Retry-After`, never unbounded queueing |
| Reads in general | no writes as a side effect of a GET when state is unchanged |

At 10k users these budgets bound steady state to roughly: heartbeats
≤333 writes/s worst case (10k machines), registry reads read-only,
pollers desynchronized. Anything above that is a bug against this doc,
not a tuning preference.

## Rules

- **No schema invented to meet a budget.** Caches are isolate-local with
  TTLs and fingerprint inputs read from existing rows; a Durable Object
  or new table needs its own agreement (storage law: DOs are opt-in for
  a proven distributed-actor requirement, never a default dependency).
- **Reconciliation is fingerprint-gated.** If every input to a reconcile
  is readable, unchanged inputs skip the writes. Explicit user actions
  (authorize, connect, toggle) always bypass the gate.
- **Coalesce liveness writes** to the freshness window consumers actually
  use (heartbeat fresh = 300s, so writes coalesce to 120s), with
  conditional `WHERE` guards so no-op updates never dirty pages.
- **Singleflight before caching**: concurrent identical loads share one
  execution; caching then only needs to cover sequential repeats.
- **Shed honestly**: 503 + `Retry-After` + `retryable:true`. A shed
  request the client can retry beats a queued request that times out
  and retries anyway, twice.

## Proof

Each slice ships a load-budget test counting D1 statements/writes
against a fake D1 at 10k concurrent calls (see
`apps/local-studio/backend/worker/load-budget-registry.test.mjs`), not a
benchmark against production. Merged is not live: deploy + live proof
remain the owner's step.

## Known remaining pressure (not yet budgeted)

- RTC signaling polls at 400ms while connecting / 2s idle per peer;
  `/api/rtc` has no Worker route in this repo today (frontend contract
  only) — whoever lands that backend owns its budget (DO per room is
  the natural shape, needs agreement).
- `listPluginTools` returns every active tool row per registry load;
  row count grows with catalog, not users. Projection/pagination is a
  follow-up if catalog growth makes payloads the bottleneck.
- Cron runs every minute; its fanout must stay O(due work), never
  O(users).
