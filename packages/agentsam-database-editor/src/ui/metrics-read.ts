/** State for the hosted database usage read, scoped to the existing client,
 * source and time range. Do not infer a measured zero from an absent response. */
export type MetricsScope<Client> = { client: Client; sourceId: string; range: string };
export type MetricsRead<Data, Client> = {
  scope: MetricsScope<Client>;
  status: "loading" | "ready" | "failed";
  data: Data | null;
  error?: string;
};
export function sameMetricsScope<Client>(left: MetricsScope<Client>, right: MetricsScope<Client>): boolean {
  return left.client === right.client && left.sourceId === right.sourceId && left.range === right.range;
}
export function selectMetricsRead<Data, Client>(
  state: MetricsRead<Data, Client> | null, scope: MetricsScope<Client>,
): MetricsRead<Data, Client> | null {
  return state && sameMetricsScope(state.scope, scope) ? state : null;
}
export function startMetricsRead<Data, Client>(
  previous: MetricsRead<Data, Client> | null, scope: MetricsScope<Client>,
): MetricsRead<Data, Client> {
  return { scope, status: "loading", data: selectMetricsRead(previous, scope)?.data ?? null };
}
