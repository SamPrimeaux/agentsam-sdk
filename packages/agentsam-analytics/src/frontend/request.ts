/**
 * Bound an interactive dashboard read and suppress every result after cancel
 * or timeout, including a transport that ignores AbortSignal.
 */
export function startAnalyticsRequest<T>(
  read: (signal: AbortSignal) => Promise<T>,
  callbacks: { success: (value: T) => void; failure: (error: unknown) => void },
  timeoutMs = 20_000,
): () => void {
  const controller = new AbortController();
  let active = true;
  const finish = (callback: () => void) => {
    if (!active) return;
    active = false;
    clearTimeout(timeout);
    callback();
  };
  const timeout = setTimeout(() => {
    finish(() => {
      controller.abort();
      callbacks.failure(new Error("analytics_request_timeout"));
    });
  }, timeoutMs);
  Promise.resolve()
    .then(() => active ? read(controller.signal) : undefined)
    .then((value) => finish(() => callbacks.success(value as T)), (error) => finish(() => callbacks.failure(error)));
  return () => finish(() => controller.abort());
}
