import { useCallback, useEffect, useState } from 'react';
import type { Page } from '@inneranimalmedia/agentsam-payments';

const message = (error: unknown) => (error instanceof Error ? error.message : 'Something went wrong.');

export function useLoad<T>(load: () => Promise<T>, key: string) {
  const [attempt, setAttempt] = useState(0);
  const [state, setState] = useState<{ data?: T; error?: string }>({});
  useEffect(() => {
    let current = true;
    setState((previous) => ({ data: previous.data }));
    load().then(
      (data) => current && setState({ data }),
      (error) => current && setState({ error: message(error) }),
    );
    return () => {
      current = false;
    };
  }, [key, attempt]);
  const reload = useCallback(() => setAttempt((n) => n + 1), []);
  return { ...state, reload };
}

/** Cursor pagination that keeps the rows already shown when a later page fails. */
export function usePages<T>(load: (cursor?: string) => Promise<Page<T>>, key: string) {
  const first = useLoad(() => load(), key);
  const [more, setMore] = useState<{ base?: Page<T>; items: T[]; nextCursor: string | null; error?: string; pending: boolean }>({
    items: [],
    nextCursor: null,
    pending: false,
  });
  // Extra pages belong to the first page they followed; drop them on reload.
  const extra = more.base === first.data ? more : undefined;
  const items = first.data ? [...first.data.items, ...(extra?.items ?? [])] : undefined;
  const nextCursor = extra ? extra.nextCursor : (first.data?.nextCursor ?? null);

  const loadMore = async () => {
    const base = first.data;
    if (!base || !nextCursor || extra?.pending) return;
    const kept = extra?.items ?? [];
    setMore({ base, items: kept, nextCursor, pending: true });
    try {
      const page = await load(nextCursor);
      setMore({ base, items: [...kept, ...page.items], nextCursor: page.nextCursor, pending: false });
    } catch (error) {
      setMore({ base, items: kept, nextCursor, pending: false, error: message(error) });
    }
  };

  return { items, error: first.error, moreError: extra?.error, hasMore: nextCursor !== null, pending: extra?.pending ?? false, loadMore, reload: first.reload };
}
