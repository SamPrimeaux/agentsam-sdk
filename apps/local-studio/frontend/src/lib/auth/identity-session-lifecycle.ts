import { createSessionRefreshManager } from "better-auth/client";
import { atom } from "nanostores";

/**
 * Better Auth owns client refresh scheduling, focus/reconnect and cross-window
 * invalidation. IAM (or the explicitly selected standalone preview host) owns
 * session issuance, verification, expiry and revocation. This adapter never
 * creates an identity, token, cookie, account table, or credential.
 */
export function createIdentitySessionLifecycle(refresh: () => Promise<void>) {
  const manager = createSessionRefreshManager({
    fetchSession: refresh,
    sessionSignal: atom(false),
    options: { sessionOptions: { refetchInterval: 120, refetchOnWindowFocus: true, refetchWhenOffline: false } },
  });
  // Better Auth watches visibility; an already-visible window can also gain
  // focus without a visibility change (notably native desktop windows).
  const onFocus = () => manager.triggerRefetch({ event: "visibilitychange" });
  return {
    start() {
      manager.init();
      if (typeof window !== "undefined") window.addEventListener("focus", onFocus);
    },
    stop() {
      if (typeof window !== "undefined") window.removeEventListener("focus", onFocus);
      manager.cleanup();
    },
    announce(trigger: "signout" | "getSession" | "updateUser") {
      manager.broadcastSessionUpdate(trigger);
    },
  };
}
