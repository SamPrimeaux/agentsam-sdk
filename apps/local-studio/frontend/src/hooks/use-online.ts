import { useSyncExternalStore } from "react";
import { isOffline, subscribeConnectivity } from "@/lib/connectivity";

/** Always `true` on SSR and first client paint to avoid hydration mismatch. */
export function useOnline() {
  return useSyncExternalStore(subscribeConnectivity, () => !isOffline(), () => true);
}
