import {
  RUNTIME_PROVIDERS, RUNTIME_SUBSTRATES, RUNTIME_LIFECYCLES,
  RUNTIME_ADAPTERS, RUNTIME_TRANSPORTS, RUNTIME_CAPABILITY_KEYS,
} from './runtime-vocabulary';

/** The hosting party, not the network distance, client UI or isolation mechanism. */
export const AGENT_ENVIRONMENT_TYPES = ['none', 'agentsam_hosted', 'self_hosted'] as const;
export type AgentEnvironmentType = typeof AGENT_ENVIRONMENT_TYPES[number];
export type RuntimeProvider = typeof RUNTIME_PROVIDERS[number];
export type RuntimeSubstrate = typeof RUNTIME_SUBSTRATES[number];
export type RuntimeLifecycle = typeof RUNTIME_LIFECYCLES[number];
export type RuntimeAdapter = typeof RUNTIME_ADAPTERS[number];
export type RuntimeTransport = typeof RUNTIME_TRANSPORTS[number];
export type RuntimeCapability = typeof RUNTIME_CAPABILITY_KEYS[number];

export interface AgentComputeDescriptor {
  provider: RuntimeProvider;
  substrate: RuntimeSubstrate;
  lifecycle: RuntimeLifecycle;
  adapter: RuntimeAdapter;
  transport: RuntimeTransport;
  /** Only observed, verified capabilities can be advertised as true. */
  capabilities?: Partial<Record<RuntimeCapability, boolean>>;
}

/** A session may have no execution filesystem; service-origin tools remain available. */
export type AgentEnvironmentSelection =
  | { type: 'none' }
  | { type: 'agentsam_hosted'; environment_id?: string; environment_template_id?: string }
  | { type: 'self_hosted'; environment_id?: string; workspace_directory: string };

export function assertAgentEnvironmentSelection(value: unknown): asserts value is AgentEnvironmentSelection {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('invalid_agent_environment');
  const env = value as Record<string, unknown>;
  if (!AGENT_ENVIRONMENT_TYPES.includes(env.type as AgentEnvironmentType)) throw new Error('invalid_agent_environment_type');
  const allowed = env.type === 'none' ? ['type']
    : env.type === 'agentsam_hosted' ? ['type', 'environment_id', 'environment_template_id']
    : ['type', 'environment_id', 'workspace_directory'];
  if (Object.keys(env).some(key => !allowed.includes(key))) throw new Error('invalid_agent_environment_field');
  for (const key of ['environment_id', 'environment_template_id']) {
    if (key in env && (typeof env[key] !== 'string' || !(env[key] as string).trim())) throw new Error('invalid_agent_environment_reference');
  }
  if (env.type === 'agentsam_hosted' && env.environment_id && env.environment_template_id) throw new Error('ambiguous_agent_environment');
  if (env.type === 'self_hosted' && (typeof env.workspace_directory !== 'string' || !env.workspace_directory.trim())) throw new Error('workspace_directory_required');
}

/** A persistent device registration or a provisioned instance can be referenced independently of sessions. */
export interface AgentEnvironmentResource {
  id: string;
  type: Exclude<AgentEnvironmentType, 'none'>;
  compute: AgentComputeDescriptor;
  provisioning_status: 'pending' | 'preparing' | 'ready' | 'failed' | 'stopped';
  connection_status: 'pending' | 'connected' | 'disconnected' | 'failed';
}
