/**
 * `navigator.onLine === false` is only a hint: desktop browsers can report it
 * (VPN and virtual adapters) while the server is perfectly reachable. Offline is
 * declared only after a same-origin request also fails.
 */
let reachable = true;
let probe: Promise<void> | null = null;
let attached = false;
let timer: ReturnType<typeof setTimeout> | undefined;
const listeners = new Set<() => void>();

export function isOffline(): boolean {
  return typeof navigator !== "undefined" && !navigator.onLine && !reachable;
}

function publish(next: boolean) {
  const changed = reachable !== next;
  reachable = next;
  if (changed) listeners.forEach((listener) => listener());
}

export function checkConnectivity(): Promise<void> {
  clearTimeout(timer);
  if (navigator.onLine) {
    publish(true);
    return Promise.resolve();
  }
  // Native asset origins can answer /health locally without reaching Studio.
  // The existing desktop service transport handles /api paths and performs a
  // real hosted request. HEAD to the existing identity route has no mutation.
  const nativeTransport = typeof window !== "undefined" &&
    Boolean((window as Window & { __AGENTSAM_DESKTOP_API_FETCH_INSTALLED__?: boolean }).__AGENTSAM_DESKTOP_API_FETCH_INSTALLED__);
  probe ??= fetch(nativeTransport ? "/api/auth/me" : "/health", {
    method: "HEAD", credentials: "omit", cache: "no-store", signal: AbortSignal.timeout(5000),
  })
    // Any HTTP answer proves the network path; only a transport failure does not.
    .then(() => true, () => false)
    .then((ok) => {
      probe = null;
      publish(navigator.onLine || ok);
      // Keep checking while the browser's own flag cannot be trusted or no one answers.
      if (!navigator.onLine) timer = setTimeout(() => void checkConnectivity(), 15_000);
    });
  return probe;
}

export function subscribeConnectivity(listener: () => void): () => void {
  listeners.add(listener);
  if (!attached) {
    attached = true;
    window.addEventListener("online", () => void checkConnectivity());
    window.addEventListener("offline", () => void checkConnectivity());
  }
  void checkConnectivity();
  return () => {
    listeners.delete(listener);
  };
}
