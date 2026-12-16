import type { AgentArtifact } from './artifacts';
import type { AgentMessage, AgentRunStatus } from './agent';
import type { AgentToolCall } from './tools';

/**
 * Workbench-facing event stream retained for UI/runtime compatibility.
 */
export type AgentEvent =
  | { type: 'message'; message: AgentMessage }
  | { type: 'message.delta'; messageId: string; delta: string }
  | { type: 'run.status'; runId: string; status: AgentRunStatus; error?: string }
  | { type: 'tool'; toolCall: AgentToolCall }
  | { type: 'artifact'; artifact: AgentArtifact }
  | { type: 'error'; runId?: string; error: string };

export type AgentEventSourceKind =
  | 'webhook'
  | 'tool'
  | 'workflow'
  | 'provider'
  | 'system'
  | 'user';

export interface AgentEventSource {
  kind: AgentEventSourceKind;
  provider?: string;
  ref?: string;
  metadata?: Record<string, unknown>;
}

/**
 * Portable orchestration/domain event. Provider events can be retained while a host
 * additionally emits normalized domain events (for example completeful.order.created
 * followed by commerce.order.created).
 */
export interface AgentOrchestrationEvent<TPayload = unknown> {
  id: string;
  eventKey: string;
  occurredAt: number;
  source: AgentEventSource;
  payload: TPayload;
  accountId?: string;
  subject?: string;
  correlationId?: string;
  causationId?: string;
  metadata?: Record<string, unknown>;
}


/**
 * Canonical event catalog exposed to account-configured outbound webhook destinations.
 * Entries are listed only when a production event producer is wired to the shared
 * outbound delivery runtime; adding an event here requires wiring and testing its producer.
 */
export const AGENT_WEBHOOK_EVENT_CATALOG = Object.freeze([
  {
    value: 'workflow.completed',
    label: 'Workflow completed',
    description: 'A workflow run completed successfully.',
    source: 'workflows',
    default: true,
  },
  {
    value: 'workflow.failed',
    label: 'Workflow failed',
    description: 'A workflow run failed.',
    source: 'workflows',
    default: true,
  },
  {
    value: 'email.sent',
    label: 'Email sent',
    description: 'An outbound email was accepted by its provider.',
    source: 'communications',
    default: false,
  },
  {
    value: 'email.received',
    label: 'Email received',
    description: 'An inbound email was accepted by the communications runtime.',
    source: 'communications',
    default: false,
  },
  {
    value: 'email.delivered',
    label: 'Email delivered',
    description: 'The provider confirmed delivery of an outbound email.',
    source: 'communications',
    default: false,
  },
  {
    value: 'email.delivery_delayed',
    label: 'Email delivery delayed',
    description: 'The provider reported a temporary delivery delay.',
    source: 'communications',
    default: false,
  },
  {
    value: 'email.bounced',
    label: 'Email bounced',
    description: 'The recipient mail system rejected an outbound email.',
    source: 'communications',
    default: false,
  },
  {
    value: 'email.complained',
    label: 'Email complaint',
    description: 'The recipient reported an outbound email as unwanted.',
    source: 'communications',
    default: false,
  },
  {
    value: 'email.failed',
    label: 'Email failed',
    description: 'The provider could not deliver an outbound email.',
    source: 'communications',
    default: false,
  },
  {
    value: 'email.opened',
    label: 'Email opened',
    description: 'The provider reported an open event for an outbound email.',
    source: 'communications',
    default: false,
  },
  {
    value: 'email.clicked',
    label: 'Email link clicked',
    description: 'The provider reported a link click for an outbound email.',
    source: 'communications',
    default: false,
  },
] as const);

export type AgentWebhookEventType = typeof AGENT_WEBHOOK_EVENT_CATALOG[number]['value'];
