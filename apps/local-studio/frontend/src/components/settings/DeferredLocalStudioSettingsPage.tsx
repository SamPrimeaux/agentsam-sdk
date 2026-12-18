import { useEffect, useState, type ComponentProps } from "react";
import { loadSettingsPageModule } from "@/lib/settings-page-loader.js";
type SettingsPageType = typeof import("./LocalStudioSettingsPage").LocalStudioSettingsPage;

/** All Settings routes and embedded panes share one retryable, client-only import. */
export function LocalStudioSettingsPage(props: ComponentProps<SettingsPageType>) {
  // The Settings frontend has browser-only dependencies: client-hydrate them
  // instead of importing them into the hosted SSR module graph.
  const [Page, setPage] = useState<SettingsPageType | null>(null);
  const [loadFailed, setLoadFailed] = useState(false);
  const [loadAttempt, setLoadAttempt] = useState(0);
  useEffect(() => {
    let active = true;
    setLoadFailed(false);
    loadSettingsPageModule(() => import("./LocalStudioSettingsPage"))
      .then(module => { if (active) setPage(() => module.LocalStudioSettingsPage); })
      .catch(() => { if (active) setLoadFailed(true); });
    return () => { active = false; };
  }, [loadAttempt]);
  if (!Page) return (
    <main
      className="flex min-h-full w-full items-center justify-center bg-background px-6 py-10 text-foreground"
      role={loadFailed ? "alert" : "status"}
      aria-live={loadFailed ? "assertive" : "polite"}
    >
      <section className="w-full max-w-md rounded-2xl border border-border bg-card p-7 shadow-sm">
        <div className="flex items-start gap-4">
          <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl border border-border bg-muted">
            {loadFailed
              ? <span aria-hidden="true" className="text-lg font-semibold">!</span>
              : <span aria-hidden="true" className="h-5 w-5 animate-spin rounded-full border-2 border-muted-foreground/30 border-t-primary" />}
          </div>
          <div className="min-w-0">
            <h1 className="text-lg font-semibold tracking-tight">Settings</h1>
            <p className="mt-1 text-sm text-muted-foreground">
              {loadFailed
                ? "The settings interface did not finish loading. Check your connection and try again."
                : "Preparing your account settings…"}
            </p>
          </div>
        </div>
        {loadFailed ? (
          <button
            type="button"
            onClick={() => setLoadAttempt(attempt => attempt + 1)}
            className="mt-6 inline-flex min-h-10 items-center justify-center rounded-lg border border-border bg-background px-4 text-sm font-medium text-foreground transition-colors hover:bg-muted focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring"
          >
            Try again
          </button>
        ) : (
          <div className="mt-6 h-1 overflow-hidden rounded-full bg-muted">
            <div className="h-full w-1/3 animate-pulse rounded-full bg-primary" />
          </div>
        )}
      </section>
    </main>
  );
  return <Page {...props} />;
}
