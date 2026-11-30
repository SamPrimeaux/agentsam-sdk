import type { AgentSamErrorEnvelope } from './errors';

export type AgentSamWidgetSize = 'small' | 'medium' | 'large';

export type AgentSamWidgetKind =
  | 'countdown'
  | 'clock'
  | 'metric'
  | 'list'
  | 'launcher'
  | 'brand'
  | (string & {});

export interface AgentSamWidgetDataSource {
  /** Existing route key, tool operation id, or host-owned projection id. */
  source: string;
  /** Host-defined refresh class, such as realtime, short, medium, or manual. */
  refresh?: string;
}

/** Host-owned live data access. Provider credentials and network clients stay outside Workbench. */
export interface AgentSamWidgetDataHost {
  load(widgetId: string, signal?: AbortSignal): Promise<unknown>;
}

export interface AgentSamWidgetDefinition {
  id: string;
  kind: AgentSamWidgetKind;
  title: string;
  description?: string;
  icon?: string;
  sizes: readonly AgentSamWidgetSize[];
  /** Gallery taxonomy; layout and presentation must not depend on route names. */
  category?: 'utility' | 'glance' | 'navigation' | 'content' | 'agent/runtime' | 'weather';
  tags?: readonly string[];
  /** Preview-only items must never be offered as live/installed capabilities. */
  availability?: 'ready' | 'demo';
  /** Proposed package authority for graduating a donor widget. */
  ownerPackage?: string;
  /** Provider whose host-resolved account data this widget renders. */
  requiredProvider?: AgentSamWidgetProvider;
  /** Stable compiled renderer ID; catalog values never become dynamic imports. */
  componentKey?: string;
  data?: AgentSamWidgetDataSource;
  /** Route key or host-resolved deep link. Do not put credentials or raw provider secrets here. */
  deeplink?: string;
}

export interface AgentSamWidgetReadyState {
  status: 'ready';
  updated_at?: string;
}

export interface AgentSamWidgetStaleState {
  status: 'stale';
  updated_at: string;
  error: AgentSamErrorEnvelope;
}

export interface AgentSamWidgetEmptyState {
  status: 'empty';
  updated_at?: string;
}

export interface AgentSamWidgetErrorState {
  status: 'error';
  error: AgentSamErrorEnvelope;
}

export type AgentSamWidgetState =
  | AgentSamWidgetReadyState
  | AgentSamWidgetStaleState
  | AgentSamWidgetEmptyState
  | AgentSamWidgetErrorState;


/** Providers whose account data a host may project into a widget. Credentials never cross this boundary. */
export type AgentSamWidgetProvider = 'cloudflare' | 'github' | 'google_drive';

/** Host-resolved, read-only provider data for a widget. `source: "fixture"` marks sample data. */
export interface AgentSamWidgetProviderData {
  provider: AgentSamWidgetProvider;
  status: 'loading' | 'ready' | 'not_connected' | 'unsupported' | 'error';
  source?: 'live' | 'fixture';
  accountLabel?: string;
  message?: string;
  updatedAt?: string;
  data?: Record<string, unknown>;
}
