/** A session-only cache of disposable derived data, never original bytes.
 * Active leases survive eviction pressure. Expired/released entries may be
 * reclaimed; no filesystem or cloud destination is chosen by this cache. */
type Entry<T> = { pending: Promise<T>; leases: number; bytes: number; expires: number; touched: number };
export function createResourceLeaseCache<T>(options: {
  maxBytes: number; maxEntries: number; ttlMs: number; size: (value: T) => number; now?: () => number;
}) {
  const entries = new Map<string, Entry<T>>();
  const now = options.now ?? Date.now;
  function reconcile() {
    const time = now();
    for (const [key, entry] of entries) if (!entry.leases && entry.expires <= time) entries.delete(key);
    let bytes = [...entries.values()].reduce((sum, entry) => sum + entry.bytes, 0);
    const disposable = [...entries.entries()].filter(([,entry]) => !entry.leases).sort((a,b) => a[1].touched-b[1].touched);
    for (const [key, entry] of disposable) {
      if (entries.size <= options.maxEntries && bytes <= options.maxBytes) break;
      entries.delete(key); bytes -= entry.bytes;
    }
  }
  return {
    reconcile,
    async acquire(key: string, load: () => Promise<T>) {
      reconcile();
      let entry = entries.get(key);
      if (!entry) {
        entry = {pending: Promise.resolve().then(load),leases:0,bytes:0,expires:now()+options.ttlMs,touched:now()};
        entries.set(key,entry);
        const captured = entry;
        void entry.pending.then(value => {
          captured.bytes = options.size(value);
          reconcile();
        }, () => { if (entries.get(key) === captured) entries.delete(key); });
      }
      entry.leases++;
      entry.touched=now();
      const leased = entry;
      let released = false;
      const release = () => {
        if (released) return;
        released = true;
        leased.leases--;
        leased.expires=now()+options.ttlMs;
        leased.touched=now();
        reconcile();
      };
      try { return { value: await leased.pending, release }; }
      catch (error) { release(); throw error; }
    },
    stats() { return { entries: entries.size, leases: [...entries.values()].reduce((n,e)=>n+e.leases,0) }; },
  };
}
