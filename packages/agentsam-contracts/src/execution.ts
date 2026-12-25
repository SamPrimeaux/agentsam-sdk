import type { AgentSamErrorEnvelope } from './errors';

export type AgentExecutionStatus =
  | 'queued'
  | 'running'
  | 'retrying'
  | 'awaiting_input'
  | 'completed'
  | 'failed'
  | 'cancelled'
  | 'timed_out';

export interface AgentToolInvocation<TInput = unknown> {
  id: string;
  toolKey: string;
  input: TInput;
  requestedAt: number;
  accountId?: string;
  correlationId?: string;
  causationId?: string;
  idempotencyKey?: string;
  metadata?: Record<string, unknown>;
}

export interface AgentToolExecutionResult<TOutput = unknown> {
  output?: TOutput;
  providerRequestId?: string;
  usage?: Record<string, unknown>;
  metadata?: Record<string, unknown>;
}

export interface AgentToolExecutionReceipt<TOutput = unknown> {
  invocationId: string;
  toolKey: string;
  status: AgentExecutionStatus;
  ok: boolean;
  attempt: number;
  queuedAt?: number;
  startedAt?: number;
  completedAt?: number;
  durationMs?: number;
  provider?: string;
  input?: unknown;
  output?: TOutput;
  error?: AgentSamErrorEnvelope;
  emittedEventIds?: string[];
  providerRequestId?: string;
  usage?: Record<string, unknown>;
  metadata?: Record<string, unknown>;
}

/** Explicit measurement absence is a fact, not zero or a successful probe. */
export type AgentRuntimeMeasurement = 'duration_ms' | 'exit_code' | 'output_bytes' | 'challenge_bytes' | 'http_status';
export interface AgentRuntimeProbeStage {
  ok: boolean;
  state: string;
  reason?: string;
  observed_at_unix_ms: number;
  duration_ms: number | null;
  exit_code: number | null;
  output_bytes: number | null;
  challenge_bytes: number | null;
  http_status: number | null;
  unavailable: Partial<Record<AgentRuntimeMeasurement, string>>;
}
export interface AgentRuntimeVerifyResult {
  schema: 'agentsam.runtime.v1';
  result_schema: 'agentsam.runtime.verify.v1';
  pid: number;
  ppid: number | null;
  unavailable: { ppid?: string };
  ready_local: boolean;
  liveness: AgentRuntimeProbeStage;
  authentication: AgentRuntimeProbeStage;
  execution: AgentRuntimeProbeStage;
  connectivity: AgentRuntimeProbeStage;
}
export interface AgentRuntimeHealthResult {
  schema: 'agentsam.runtime.v1';
  result_schema: 'agentsam.runtime.health.v1';
  ok: true;
  implementation: 'agentsamd';
  role: 'machine';
  service: 'agentsamd';
  language: 'go' | 'rust' | 'python';
  runtime: 'go' | 'rust' | 'python';
  target: string;
  pid: number;
}
