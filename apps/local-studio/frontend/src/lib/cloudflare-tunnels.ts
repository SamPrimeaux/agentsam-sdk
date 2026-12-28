/** Read-model client for the existing session-scoped Local Studio OAuth grant. */
export type TunnelRepair = {
  kind: "connect" | "reconnect" | "add_permission" | "choose_account" | "retry" | "not_found";
  title: string;
  description: string;
  action_label: string;
  capabilities: string[];
  connection_id?: string;
  missing_scopes?: string[];
  accounts?: { id: string; label: string }[];
};

export type TunnelSection<T> = ({ state: "ready" } & T) | { state: "repair"; repair: TunnelRepair };

export type CloudflareTunnel = {
  id: string;
  name: string;
  status: "healthy" | "degraded" | "down" | "inactive" | null;
  config_src: "cloudflare" | "local" | null;
  created_at: string | null;
  conns_active_at: string | null;
  conns_inactive_at: string | null;
  connection_count: number | null;
};
export type TunnelConnector = {
  id: string; arch: string | null; version: string | null; run_at: string | null;
  connection_count: number | null; locations: string[]; pending_reconnect: number | null;
};
export type TunnelNetworkRoute = {
  id: string; network: string | null; virtual_network_name: string | null; created_at: string | null;
};
export type TunnelInventory = {
  tunnels: CloudflareTunnel[]; page: number; per_page: number;
  total: number | null; next_page: number | null; truncated: boolean;
};
export type TunnelDetail = {
  tunnel: CloudflareTunnel;
  connectors: TunnelSection<{ rows: TunnelConnector[]; truncated: boolean }>;
  routes: TunnelSection<{ rows: TunnelNetworkRoute[]; truncated: boolean }>;
};
export type TunnelResponse = {
  ok: true;
  checked_at: number;
  account: { id: string; label: string } | null;
  connection: { state: "connected" } | { state: "repair"; repair: TunnelRepair };
  inventory: TunnelSection<TunnelInventory> | null;
  detail: TunnelSection<TunnelDetail> | null;
};

export const isTunnelId = (value: string | undefined): value is string =>
  typeof value === "string" && /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i.test(value);

export async function loadCloudflareTunnels(
  options: { page?: number; tunnelId?: string; signal?: AbortSignal } = {},
  fetchImpl: typeof fetch = fetch,
): Promise<TunnelResponse> {
  if (options.tunnelId != null && !isTunnelId(options.tunnelId)) throw new Error("Invalid tunnel identifier.");
  const query = new URLSearchParams(options.tunnelId
    ? { tunnel_id: options.tunnelId }
    : { page: String(options.page ?? 1) });
  const controller = new AbortController();
  const cancel = () => controller.abort();
  if (options.signal?.aborted) cancel();
  else options.signal?.addEventListener("abort", cancel, { once: true });
  const timer = setTimeout(cancel, 35_000);
  try {
    const response = await fetchImpl("/api/runtime/cloudflare/tunnels?" + query.toString(), {
      credentials: "same-origin", cache: "no-store",
      headers: { accept: "application/json" }, signal: controller.signal,
    });
    const payload = await response.json().catch(() => null) as TunnelResponse | null;
    if (!response.ok || !payload?.ok || !payload.connection ||
        (payload.connection.state === "connected" && !(options.tunnelId ? payload.detail : payload.inventory))) {
      throw new Error(response.status === 401
        ? "Sign in again to see your Cloudflare tunnels."
        : "AgentSam could not load Cloudflare tunnels. Try again.");
    }
    return payload;
  } catch (error) {
    if (controller.signal.aborted && !options.signal?.aborted) {
      throw new Error("Cloudflare took too long to answer. Try again.");
    }
    throw error;
  } finally {
    clearTimeout(timer);
    options.signal?.removeEventListener("abort", cancel);
  }
}
