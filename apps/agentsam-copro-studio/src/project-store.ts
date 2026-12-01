import { BrowserLocalStorageProjectStore, MemoryProjectStore } from "@inneranimalmedia/copro-storage";

/**
 * MovieMode can be imported by the host's SSR bundle. Keep browser persistence
 * out of module initialization on the server, while retaining localStorage for
 * the actual browser session.
 */
type MovieModeProjectStoreOptions = {
  isBrowser?: boolean;
  storage?: Storage;
};

/** Read a MovieMode project deep link without requiring a browser during SSR. */
export function getInitialProjectId(search = typeof window === "undefined" ? "" : window.location.search) {
  return new URLSearchParams(search).get("project");
}

export function createMovieModeProjectStore({
  isBrowser = typeof window !== "undefined",
  storage,
}: MovieModeProjectStoreOptions = {}) {
  if (!isBrowser) return new MemoryProjectStore();
  return new BrowserLocalStorageProjectStore({
    storage,
    prefix: "agentsam.copro.project:",
  });
}
