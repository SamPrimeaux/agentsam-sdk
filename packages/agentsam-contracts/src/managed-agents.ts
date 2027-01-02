import type { AgentEnvironmentSelection, AgentEnvironmentResource } from './agent-environments';
import type { AgentRunV1 } from './run';

/** Authority is established by the server, not by request parameters. */
export interface AgentProjectScope {
  account_id: string;
  project_id: string;
}

/** A human user and a service account are principals. Neither is a machine or connection. */
export type AgentApiKeyOwner =
  | { type: 'user'; user_id: string }
  | { type: 'service_account'; service_account_id: string };

export type AgentApiCredential =
  | { purpose: 'user_api'; env: 'AGENTSAM_API_KEY'; owner: Extract<AgentApiKeyOwner, {type:'user'}> }
  | { purpose: 'service_api'; env: 'AGENTSAM_BRIDGE_KEY'; owner: Extract<AgentApiKeyOwner, {type:'service_account'}> };

/** Enrollment credentials authenticate only executor attachment, not API requests. */
export interface AgentEnvironmentGrant extends AgentProjectScope {
  purpose: 'environment_connect';
  environment_id: string;
  expires_at: number;
}

/** Read-only persisted metadata; never serialize the secret or its verifier. */
export type AgentApiKeyMetadata = AgentApiCredential & AgentProjectScope & {
  id: string;
  label: string;
  preview: string;
  scopes: readonly string[];
  created_at: number;
  expires_at: number | null;
  revoked_at: number | null;
  last_used_at: number | null;
};

export type AgentMcpConnection =
  | { type: 'http'; connection_origin: 'service'; server_url: string; credential_id?: string; allowed_tools?: string[]; required?: boolean }
  | { type: 'http'; connection_origin: 'environment'; server_url: string; allowed_tools?: string[]; required?: boolean }
  | { type: 'stdio'; command: string; cwd: string; args?: string[]; env_vars?: string[]; allowed_tools?: string[]; required?: boolean };

export interface ManagedAgentDefinitionInput {
  name: string;
  instructions: string;
  model: string;
  /** Tool registry IDs, not raw executable credentials. */
  tool_ids?: string[];
  mcp?: AgentMcpConnection[];
  multi_agent?: { enabled: boolean };
  reasoning?: { effort: string };
}

export interface ManagedAgentDefinition extends ManagedAgentDefinitionInput, AgentProjectScope {
  id: string;
  revision: number;
  created_at: number;
  updated_at: number;
}

export interface ManagedAgentSessionInput {
  agent_id: string;
  environment: AgentEnvironmentSelection;
  vault_ids?: string[];
  input?: string;
  stream?: boolean;
}

export interface ManagedAgentSession extends AgentProjectScope {
  id: string;
  agent_id: string;
  agent_revision: number;
  environment: { type: 'none' } | AgentEnvironmentResource;
  status: 'idle' | 'in_progress' | 'requires_action' | 'failed' | 'cancelled';
  vault_ids: string[];
  created_at: number;
  updated_at: number;
}

/** A turn references the existing run spine; no duplicate execution record. */
export interface ManagedAgentTurn {
  id: string;
  session_id: string;
  run: AgentRunV1;
}

export interface ManagedVault extends AgentProjectScope {
  id: string;
  name: string;
  created_at: number;
}

/** Safe metadata only; provider credentials are owned and resolved by agentsam-vault. */
export type ManagedVaultCredentialMetadata = {
  id: string;
  vault_id: string;
  name: string;
  status: 'active' | 'expired' | 'revoked';
} & (
  | { auth_type: 'static_bearer' | 'mcp_oauth'; server_url: string }
  | { auth_type: 'environment_variable'; secret_name: string; allowed_hosts: string[] }
);

/** Public API design registry, not a claim that handlers or policy grants are deployed. */
export const MANAGED_AGENT_API_ROUTES = [
  ['GET', '/v1/agents', 'api.agents.read'],
  ['POST', '/v1/agents', 'api.agents.write'],
  ['GET', '/v1/agents/{agent_id}', 'api.agents.read'],
  ['POST', '/v1/agents/{agent_id}', 'api.agents.write'],
  ['DELETE', '/v1/agents/{agent_id}', 'api.agents.write'],
  ['GET', '/v1/agents/environments', 'api.agents.environments.read'],
  ['POST', '/v1/agents/environments', 'api.agents.environments.write'],
  ['GET', '/v1/agents/environments/{environment_id}', 'api.agents.environments.read'],
  ['POST', '/v1/agents/environments/{environment_id}', 'api.agents.environments.write'],
  ['DELETE', '/v1/agents/environments/{environment_id}', 'api.agents.environments.write'],
  ['POST', '/v1/agents/environments/{environment_id}/connect', 'api.agents.environments.connect'],
  ['GET', '/v1/agents/environments/templates', 'api.agents.environments.read'],
  ['POST', '/v1/agents/environments/templates', 'api.agents.environments.write'],
  ['GET', '/v1/agents/environments/templates/{template_id}', 'api.agents.environments.read'],
  ['POST', '/v1/agents/environments/templates/{template_id}', 'api.agents.environments.write'],
  ['DELETE', '/v1/agents/environments/templates/{template_id}', 'api.agents.environments.write'],
  ['GET', '/v1/agents/sessions', 'api.agents.read'],
  ['POST', '/v1/agents/sessions', 'api.agents.write'], // Initial input additionally requires api.responses.write.
  ['GET', '/v1/agents/sessions/{session_id}', 'api.agents.read'],
  ['POST', '/v1/agents/sessions/{session_id}', 'api.agents.write'],
  ['DELETE', '/v1/agents/sessions/{session_id}', 'api.agents.write'],
  ['GET', '/v1/agents/sessions/{session_id}/turns', 'api.agents.read'],
  ['POST', '/v1/agents/sessions/{session_id}/turns', 'api.agents.write', 'api.responses.write'],
  ['GET', '/v1/agents/sessions/{session_id}/turns/{turn_id}', 'api.agents.read'],
  ['POST', '/v1/agents/sessions/{session_id}/turns/{turn_id}/cancel', 'api.agents.write'],
  ['POST', '/v1/agents/sessions/{session_id}/turns/{turn_id}/steer', 'api.agents.write', 'api.responses.write'],
  ['GET', '/v1/agents/sessions/{session_id}/items', 'api.agents.read'],
  ['GET', '/v1/agents/sessions/{session_id}/events', 'api.agents.read'],
  ['GET', '/v1/agents/sessions/{session_id}/artifacts', 'api.agents.read'],
  ['GET', '/v1/agents/sessions/{session_id}/artifacts/{artifact_id}', 'api.agents.read'],
  ['GET', '/v1/vaults', 'api.vaults.read'],
  ['POST', '/v1/vaults', 'api.vaults.write'],
  ['GET', '/v1/vaults/{vault_id}', 'api.vaults.read'],
  ['POST', '/v1/vaults/{vault_id}', 'api.vaults.write'],
  ['DELETE', '/v1/vaults/{vault_id}', 'api.vaults.write'],
  ['GET', '/v1/vaults/{vault_id}/credentials', 'api.vaults.read'],
  ['POST', '/v1/vaults/{vault_id}/credentials', 'api.vaults.write'],
  ['GET', '/v1/vaults/{vault_id}/credentials/{credential_id}', 'api.vaults.read'],
  ['POST', '/v1/vaults/{vault_id}/credentials/{credential_id}', 'api.vaults.write'],
  ['DELETE', '/v1/vaults/{vault_id}/credentials/{credential_id}', 'api.vaults.write'],
] as const;
