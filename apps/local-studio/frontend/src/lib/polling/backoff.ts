/**
 * Shared poller discipline (10k load budget, docs/architecture/LOAD_10K_CONCURRENT.md).
 *
 * Every client poller multiplies by concurrent users against the same
 * Worker/D1. Fixed-rate polling has two failure modes at scale:
 * synchronized herds (every tab polls on the same cadence after a deploy
 * or outage) and retry storms (a failing backend gets hit at full rate
 * by every client, forever). The rules here: jitter every delay,
 * back off exponentially on failure, honor Retry-After, and let callers
 * skip fetches entirely while the tab is hidden.
 */
export type PollDelayOptions = {
  /** Normal cadence when healthy. */
  baseMs: number;
  /** Consecutive failures so far (0 = healthy). */
  failures?: number;
  /** Backoff ceiling. Default 5 minutes. */
  maxMs?: number;
  /** Server-provided Retry-After, in milliseconds, when present. */
  retryAfterMs?: number | null;
  /** Injectable for tests. */
  random?: () => number;
};

/**
 * Delay before the next poll: base cadence jittered ±25% when healthy;
 * exponential backoff (base * 2^failures, capped) with full jitter when
 * failing, so 10k clients recovering from an outage spread out instead
 * of arriving in one wave. Retry-After is a floor, never shortened.
 */
export function pollDelayMs({
  baseMs,
  failures = 0,
  maxMs = 300_000,
  retryAfterMs = null,
  random = Math.random,
}: PollDelayOptions): number {
  const floor = retryAfterMs != null && Number.isFinite(retryAfterMs) && retryAfterMs > 0
    ? retryAfterMs
    : 0;
  if (failures <= 0) {
    return Math.max(floor, Math.round(baseMs * (0.75 + random() * 0.5)));
  }
  const ceiling = Math.min(maxMs, baseMs * 2 ** Math.min(failures, 10));
  // Full jitter: uniform in [baseMs, ceiling].
  const jittered = baseMs + random() * Math.max(0, ceiling - baseMs);
  return Math.max(floor, Math.round(jittered));
}

/** Parse a Retry-After header (seconds form) into milliseconds. */
export function retryAfterMsFromHeader(value: string | null | undefined): number | null {
  if (!value) return null;
  const seconds = Number(value);
  if (Number.isFinite(seconds) && seconds >= 0) return Math.round(seconds * 1000);
  const at = Date.parse(value);
  if (Number.isFinite(at)) return Math.max(0, at - Date.now());
  return null;
}

/** True when the tab is hidden and polling would burn budget unseen. */
export function documentHidden(): boolean {
  return typeof document !== "undefined" && document.hidden;
}
