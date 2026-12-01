import { useCallback, useEffect, useRef, useState } from 'react';

export type DesignEntry = { route: string; activeId: string; boardId?: string };

const same = (a?: DesignEntry, b?: DesignEntry) => Boolean(a && b && a.route === b.route && a.activeId === b.activeId && (a.boardId || '') === (b.boardId || ''));

export function hashFor(entry: DesignEntry): string {
  if (entry.route === 'references') return entry.boardId ? '#/library/' + encodeURIComponent(entry.boardId) : '#/library';
  if (entry.route === 'brands') return '#/brand';
  if (entry.route === 'editor' && entry.activeId) return '#/design/' + encodeURIComponent(entry.activeId);
  return '#/';
}

/** Reads the initial route from the URL hash (standalone only). */
export function entryFromHash(hash: string): Partial<DesignEntry> | null {
  const [, area, id] = hash.split('/');
  if (area === 'library') return id ? { route: 'references', boardId: decodeURIComponent(id) } : { route: 'gallery', activeId: '' };
  if (area === 'brand') return { route: 'brands' };
  return null;
}

/**
 * Back/forward for the Design workspace. Standalone it mirrors every view into
 * the browser history (hash routes + popstate); embedded it keeps a private
 * stack so the host app's router is never disturbed.
 */
export function useDesignHistory(embedded: boolean, current: DesignEntry, apply: (entry: DesignEntry) => void) {
  const stack = useRef<DesignEntry[]>([current]);
  const pos = useRef(0);
  const [, tick] = useState(0);
  const applyRef = useRef(apply);
  applyRef.current = apply;

  useEffect(() => {
    if (embedded || typeof window === 'undefined') return;
    window.history.replaceState({ dcx: 0 }, '', hashFor(stack.current[0]));
    const onPop = (event: PopStateEvent) => {
      const next = event.state && typeof event.state.dcx === 'number' ? event.state.dcx : -1;
      const entry = stack.current[next];
      if (!entry) return;
      pos.current = next;
      applyRef.current(entry);
      tick(value => value + 1);
    };
    window.addEventListener('popstate', onPop);
    return () => window.removeEventListener('popstate', onPop);
  }, [embedded]);

  useEffect(() => {
    if (same(stack.current[pos.current], current)) return;
    stack.current = [...stack.current.slice(0, pos.current + 1), current];
    pos.current += 1;
    if (!embedded && typeof window !== 'undefined') window.history.pushState({ dcx: pos.current }, '', hashFor(current));
    tick(value => value + 1);
  }, [current.route, current.activeId, current.boardId, embedded]);

  const go = useCallback((delta: number) => {
    const target = pos.current + delta;
    if (target < 0 || target >= stack.current.length) return;
    if (!embedded && typeof window !== 'undefined') { window.history.go(delta); return; }
    pos.current = target;
    applyRef.current(stack.current[target]);
    tick(value => value + 1);
  }, [embedded]);

  return {
    canBack: pos.current > 0,
    canForward: pos.current < stack.current.length - 1,
    back: () => go(-1),
    forward: () => go(1),
  };
}
