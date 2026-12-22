/**
 * One way to surface a fixable connection problem: a modal with a plain
 * explanation and a one-click repair, never a dead-end error bubble.
 * Agent/runtime error paths dispatch this; ConnectionFixHost renders it.
 */
export type ConnectionFixDetail = {
  kind: "plugin" | "workspace";
  title: string;
  description: string;
  /** OAuth reconnect / setup URL when the registry provides one. */
  setupUrl?: string;
  actionLabel?: string;
};

export const CONNECTION_FIX_EVENT = "agentsam:connection-fix";

export function openConnectionFix(detail: ConnectionFixDetail): void {
  if (typeof window === "undefined") return;
  window.dispatchEvent(new CustomEvent<ConnectionFixDetail>(CONNECTION_FIX_EVENT, { detail }));
}

export function openWorkspaceFix(description: string): void {
  openConnectionFix({
    kind: "workspace",
    title: "Reconnect your workspace",
    description,
    actionLabel: "Reconnect workspace",
  });
}
