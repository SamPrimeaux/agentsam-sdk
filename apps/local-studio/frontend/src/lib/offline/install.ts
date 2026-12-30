/**
 * PWA install: capture the browser's install prompt so Settings/banner can
 * offer a real Install action instead of hoping the browser chrome does.
 * iOS Safari never fires this event; there the install tutorial route
 * (?install=1&platform=ios) remains the path, and `canInstall` stays false.
 */
type InstallPromptEvent = Event & {
  prompt: () => Promise<void>;
  userChoice: Promise<{ outcome: "accepted" | "dismissed" }>;
};

let deferred: InstallPromptEvent | null = null;
let installed = false;
let capturing = false;
const listeners = new Set<(canInstall: boolean) => void>();

function emit() {
  for (const listener of listeners) listener(Boolean(deferred) && !installed);
}

export function captureInstallPrompt() {
  if (typeof window === "undefined" || capturing) return;
  capturing = true;
  window.addEventListener("beforeinstallprompt", (event) => {
    event.preventDefault();
    deferred = event as InstallPromptEvent;
    emit();
  });
  window.addEventListener("appinstalled", () => {
    installed = true;
    deferred = null;
    emit();
  });
}

export function subscribeCanInstall(listener: (canInstall: boolean) => void): () => void {
  listeners.add(listener);
  listener(Boolean(deferred) && !installed);
  return () => listeners.delete(listener);
}

export async function promptInstall(): Promise<"accepted" | "dismissed" | "unavailable"> {
  if (!deferred) return "unavailable";
  const prompt = deferred;
  deferred = null;
  emit();
  await prompt.prompt();
  const choice = await prompt.userChoice.catch(() => ({ outcome: "dismissed" as const }));
  return choice.outcome;
}

export function isStandaloneDisplay(): boolean {
  if (typeof window === "undefined") return false;
  return window.matchMedia?.("(display-mode: standalone)").matches
    || (navigator as { standalone?: boolean }).standalone === true;
}

export const MAC_DOWNLOAD_PATH = "/download/mac";

/**
 * A Mac browser can download native AgentSam.app alongside the web app.
 * False inside the app itself, and on iPad (which reports a Macintosh UA).
 */
export function offersMacDownload(
  env: { userAgent: string; maxTouchPoints?: number; native: boolean } | null =
    typeof window === "undefined"
      ? null
      : {
          userAgent: navigator.userAgent,
          maxTouchPoints: navigator.maxTouchPoints,
          native: "__TAURI_INTERNALS__" in window,
        },
): boolean {
  if (!env || env.native || (env.maxTouchPoints ?? 0) > 1) return false;
  return env.userAgent.includes("Macintosh");
}
