/**
 * In-isolate backpressure for expensive read fanouts.
 *
 * D1 is a single writer with bounded read throughput; 10k concurrent users
 * must degrade as honest, retryable shedding instead of unbounded queueing
 * inside every isolate until requests time out and clients retry-storm.
 * Two mechanisms, both deliberately isolate-local (Cloudflare scales
 * isolates; this bounds what one isolate will pile onto D1):
 *
 * - singleflight: concurrent loads for the same key share one execution.
 *   Panel + Settings + composer asking for the same account registry at
 *   page load is one fanout, not three.
 * - bounded concurrency: at most `maxConcurrent` executions run at once,
 *   up to `maxQueue` waiters queue for at most `queueWaitMs`; beyond that
 *   the caller gets LoadShedError and answers 503 + Retry-After so the
 *   client backs off instead of amplifying.
 */
export class LoadShedError extends Error {
  constructor(retryAfterSeconds = 2) {
    super('load_shed');
    this.name = 'LoadShedError';
    this.code = 'load_shed';
    this.retryAfterSeconds = retryAfterSeconds;
  }
}

export function createLoadGuard({
  maxConcurrent = 32,
  maxQueue = 128,
  queueWaitMs = 3_000,
  retryAfterSeconds = 2,
} = {}) {
  let running = 0;
  const waiters = [];
  const inFlight = new Map();

  function acquire() {
    if (running < maxConcurrent) {
      running += 1;
      return Promise.resolve();
    }
    if (waiters.length >= maxQueue) return Promise.reject(new LoadShedError(retryAfterSeconds));
    return new Promise((resolve, reject) => {
      const waiter = { resolve, reject, timer: null };
      waiter.timer = setTimeout(() => {
        const at = waiters.indexOf(waiter);
        if (at !== -1) waiters.splice(at, 1);
        reject(new LoadShedError(retryAfterSeconds));
      }, queueWaitMs);
      waiters.push(waiter);
    });
  }

  function release() {
    const next = waiters.shift();
    if (next) {
      clearTimeout(next.timer);
      next.resolve(); // slot transfers; `running` unchanged
      return;
    }
    running -= 1;
  }

  async function run(fn) {
    await acquire();
    try {
      return await fn();
    } finally {
      release();
    }
  }

  /** Concurrent calls with the same key share one execution and result. */
  function singleflight(key, fn) {
    const existing = inFlight.get(key);
    if (existing) return existing;
    const promise = run(fn);
    inFlight.set(key, promise);
    const clear = () => {
      if (inFlight.get(key) === promise) inFlight.delete(key);
    };
    promise.then(clear, clear);
    return promise;
  }

  return {
    run,
    singleflight,
    stats: () => ({ running, queued: waiters.length, inFlight: inFlight.size }),
  };
}
