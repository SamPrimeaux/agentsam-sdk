import type {
  AgentHookRuntimeDefinition,
  AgentHookRuntimeDispatchResult,
  AgentHookRuntimeEnvelope,
  AgentHookRuntimeErrorHandlingDecision,
  AgentHookRuntimeEvent,
  AgentHookRuntimeFailureMode,
  AgentHookRuntimeHandler,
  AgentHookRuntimeInvocation,
  AgentHookRuntimeOutput,
  AgentHookRuntimePermissionDecision,
  AgentHookRuntimePort,
  AgentHookRuntimeReceipt,
  AgentHookRuntimeStopDecision,
} from '@inneranimalmedia/agentsam-contracts/hooks';

/** Lifecycle protocol vocabulary is owned by @inneranimalmedia/agentsam-contracts. */
export type HookEvent = AgentHookRuntimeEvent;
export type PermissionDecision = AgentHookRuntimePermissionDecision;
export type ErrorHandlingDecision = AgentHookRuntimeErrorHandlingDecision;
export type StopDecision = AgentHookRuntimeStopDecision;
export type HookFailureMode = AgentHookRuntimeFailureMode;
export type HookInvocation = AgentHookRuntimeInvocation;
export type HookEnvelope<TInput extends Record<string, unknown> = Record<string, unknown>> = AgentHookRuntimeEnvelope<TInput>;
export type HookOutput = AgentHookRuntimeOutput;
export type HookHandler = AgentHookRuntimeHandler;
export type HookDefinition = AgentHookRuntimeDefinition;
export type HookReceipt = AgentHookRuntimeReceipt;
export type HookDispatchResult = AgentHookRuntimeDispatchResult;
export interface HookRuntime extends AgentHookRuntimePort {}

export const HOOK_PROTOCOL_SCHEMA: 'agentsam.hook.v1';
export const HOOK_CONFIG_SCHEMA: 'agentsam.hooks.config.v1';
export const HOOK_RECEIPT_SCHEMA: 'agentsam.hook.receipt.v1';
export const HOOK_EVENTS: readonly HookEvent[];
export const PERMISSION_DECISIONS: readonly PermissionDecision[];
export const ERROR_HANDLING_DECISIONS: readonly ErrorHandlingDecision[];
export const STOP_DECISIONS: readonly StopDecision[];
export const HOOK_FAILURE_MODES: readonly HookFailureMode[];
export function normalizeHookEvent(value: string): HookEvent;
export function normalizeHookFailureMode(value: string | undefined, hook: HookEvent): HookFailureMode;
export function createHookInvocation(value?: HookInvocation): Readonly<HookInvocation>;
export function createHookEnvelope(event: string, input?: Record<string, unknown>, invocation?: HookInvocation, options?: { timestamp?: number; cwd?: string }): HookEnvelope;
export function normalizeHookOutput(event: string, value: HookOutput | null | undefined): Readonly<HookOutput>;
export function normalizeHookDefinition(event: string, value: HookDefinition | HookHandler, index?: number): Readonly<HookDefinition & { id: string; hook: HookEvent; timeout_ms: number; failure_mode: HookFailureMode }>;
export function createHookRuntime(options?: { hooks?: Record<string, HookDefinition | HookHandler | (HookDefinition | HookHandler)[]>; clock?: () => number; onReceipt?: (receipt: HookReceipt) => unknown }): HookRuntime;
export class AgentSamHooks implements HookRuntime {
  constructor(options?: { hooks?: Record<string, HookDefinition | HookHandler | (HookDefinition | HookHandler)[]>; clock?: () => number; onReceipt?: (receipt: HookReceipt) => unknown });
  register(event: HookEvent | string, definition: HookDefinition | HookHandler): this;
  unregister(event: HookEvent | string, id: string): boolean;
  list(event?: HookEvent | string): readonly Omit<HookDefinition, 'handler' | 'matches'>[];
  dispatch(event: HookEvent | string, input?: Record<string, unknown>, invocation?: HookInvocation, options?: { cwd?: string }): Promise<HookDispatchResult>;
}
export function ensureHookRuntime(value?: HookRuntime | Record<string, unknown>, options?: Record<string, unknown>): HookRuntime;
export function isHookRuntime(value: unknown): value is HookRuntime;
export class HookExecutionError extends Error { code: string; reason: string; error_code: string; hook: HookEvent; hook_id: string; }
export class HookPermissionError extends Error { code: string; kind: string; target: string; decision: string; }

export function createCallbackHookAdapter(handler: (input: Record<string, unknown>, invocation: HookInvocation, envelope: HookEnvelope) => unknown): HookHandler;
export function createCommandHookAdapter(options: { command: string; args?: string[]; cwd?: string; env?: Record<string, string>; inherit_environment?: boolean; timeout_ms?: number; max_output_bytes?: number }): HookHandler;
export function createHttpHookAdapter(options: { url: string; headers?: Record<string, string>; timeout_ms?: number; max_response_bytes?: number; fetchImpl?: typeof fetch }): HookHandler;
export function findHookConfig(startDirectory?: string, options?: Record<string, unknown>): string | null;
export function loadHookConfig(filename?: string, options?: Record<string, unknown>): Record<string, unknown>;
export function normalizeHookConfig(value: Record<string, unknown>, options?: Record<string, unknown>): Record<string, unknown>;
export function createConfiguredHookAdapter(definition: Record<string, unknown>, configDirectory: string, options?: Record<string, unknown>): HookHandler;
export function createHookRuntimeFromConfig(configOrFilename?: string | Record<string, unknown>, options?: Record<string, unknown>): { runtime: HookRuntime; config: Record<string, unknown> };

export interface StoredHook {
  id: string;
  owner_id: string;
  hook_key: string;
  event_type: HookEvent;
  source_kind: 'stored' | 'config' | 'code' | 'system';
  scope_type: 'global' | 'account' | 'repository' | 'project' | 'session';
  scope_ref: string | null;
  handler_type: string;
  handler_config: Record<string, unknown>;
  match: Record<string, unknown>;
  failure_mode: HookFailureMode;
  priority: number;
  timeout_ms: number;
  is_active: boolean;
  workflow_id: string | null;
  description: string | null;
  metadata: Record<string, unknown>;
  revision: number;
}
export interface HookStore {
  readonly ownerId: string;
  listHooks(query?: Record<string, unknown>): Promise<readonly StoredHook[]>;
  getHook(id: string): Promise<StoredHook | null>;
  upsertHook(value: Record<string, unknown>): Promise<StoredHook>;
  setHookActive(id: string, active: boolean): Promise<boolean>;
  removeHook(id: string): Promise<boolean>;
  recordExecution(receipt: HookReceipt, correlation?: Record<string, unknown>): Promise<string>;
  listExecutions(query?: Record<string, unknown>): Promise<readonly Record<string, unknown>[]>;
}
export function createHookStore(db: { prepare(sql: string): unknown }, options?: { ownerId?: string }): HookStore;
export function matchesHookInput(match?: Record<string, unknown>, input?: Record<string, unknown>): boolean;
export function registerStoredHooks(runtime: HookRuntime, store: HookStore, options?: Record<string, unknown>): Promise<readonly StoredHook[]>;

export interface CapabilityAdapter {
  toolDescriptors(options?: Record<string, unknown>): Array<{ name: string; description?: string; input_schema?: Record<string, unknown>; [key: string]: unknown }>;
  canInvoke?(id: string): boolean;
  invoke(id: string, input?: Record<string, unknown>, context?: Record<string, unknown>): Promise<unknown>;
}
export interface ProviderAdapter {
  provider?: string;
  create(params?: Record<string, unknown>): Promise<Record<string, unknown>>;
  continueWithToolOutputs(params?: Record<string, unknown>): Promise<Record<string, unknown>>;
  compact?(params?: Record<string, unknown>): Promise<Record<string, unknown>>;
}
export interface HookPermissionRequest {
  kind: 'tool' | 'model';
  name: string;
  reason: string | null;
  envelope: HookDispatchResult;
}
export interface HookedAdapterOptions {
  hooks?: unknown;
  hookRuntime?: HookRuntime;
  invocation?: HookInvocation;
  cwd?: string;
  /** Maximum additional attempts; each retry hook can further reduce this limit. */
  maxRetries?: number;
  requestPermission?: (request: HookPermissionRequest) => unknown | Promise<unknown>;
}
export function canRetryHookOperation(error: unknown): boolean;
export function createHookedCapabilityAdapter(base: CapabilityAdapter, options?: HookedAdapterOptions): CapabilityAdapter;
export function createHookedProviderAdapter(base: ProviderAdapter, options?: HookedAdapterOptions): ProviderAdapter;
export function createCompositeCapabilityAdapter(adapters: CapabilityAdapter[]): CapabilityAdapter;
export function createMcpCapabilityAdapter(options: Record<string, unknown>): Promise<CapabilityAdapter>;
export function createLspCapabilityAdapter(options: Record<string, unknown>): CapabilityAdapter;
export interface SubagentHookRunOptions {
  hooks?: unknown;
  hookRuntime?: unknown;
  agentId?: string;
  agent_id?: string;
  task: string;
  context?: Record<string, unknown>;
  invocation?: Record<string, unknown>;
  cwd?: string;
  run: (input: { task: string; context: Record<string, unknown>; invocation: Record<string, unknown> }) => Promise<unknown> | unknown;
}
export function runWithSubagentHooks(options: SubagentHookRunOptions): Promise<unknown>;
export function createAgentCapabilityAdapter(options: Record<string, unknown>): CapabilityAdapter;

export const RULES_SCHEMA: 'agentsam.rules.v1';
export interface HookRule {
  readonly id: string;
  readonly event: 'agent_stop';
  readonly effect: 'notify';
  readonly reason: string;
  readonly enabled: boolean;
  readonly source: string | null;
}
export interface RulesEvaluationOptions { cwd?: string }
export function normalizeRules(document: unknown, options?: { source?: string }): readonly HookRule[];
export function loadRulesFile(filename: string, options?: { optional?: boolean }): readonly HookRule[];
export function extractToolFacts(args?: unknown): { paths: string[]; commands: string[]; contents: string[] };
export function evaluateRules(rules: readonly HookRule[], envelope: { hook: string; cwd?: string; input?: Record<string, unknown> }, options?: RulesEvaluationOptions): Record<string, unknown>;
export function createRulesHandler(rules: readonly HookRule[] | (() => Promise<readonly HookRule[]> | readonly HookRule[]), options?: RulesEvaluationOptions): HookHandler;
export function createStoredRuleResolver(options?: RulesEvaluationOptions): (row: { handler_type: string; hook_key: string; event_type: string; handler_config: Record<string, unknown> }) => HookHandler | undefined;
