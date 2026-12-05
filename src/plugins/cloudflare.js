import { normalizePluginManifest } from './contracts.js';

export const CLOUDFLARE_PLUGIN_MANIFEST = normalizePluginManifest({
  plugin_key: 'cloudflare',
  provider_key: 'cloudflare',
  plugin_kind: 'oauth',
  category: 'developer_platform',
  display_name: 'Cloudflare',
  short_name: 'Cloudflare',
  description: 'Connect a Cloudflare account to AgentSam through the centralized OAuth approval flow.',
  mention_aliases: ['@cloudflare', 'cloudflare'],
  endpoint_url: 'https://api.cloudflare.com/client/v4',
  transport: 'http_rest',
  auth_type: 'oauth',
  oauth_connect_url: '/api/connections/cloudflare/start',
  capabilities: [
    { capability_key: 'cloudflare.api.docs', domain: 'cloudflare', verb: 'read', description: 'Search Cloudflare developer documentation.', is_mutating: false },
    { capability_key: 'cloudflare.api.search', domain: 'cloudflare', verb: 'search', description: 'Search the Cloudflare OpenAPI operation catalog.', is_mutating: false },
    { capability_key: 'cloudflare.api.execute', domain: 'cloudflare', verb: 'execute', description: 'Execute a bounded Cloudflare API Code Mode program.', is_mutating: true },
  ],
  tool_lanes: ['typed', 'mcp', 'api', 'codemode'],
  resource_scope: { owner: 'account', credential_authority: 'agentsam_plugin_oauth_grants' },
  config: {
    oauth_authority: 'cloudflare',
    oauth_client_id: 'c0704bd7a7aab7216b362603e1985499',
    client_name: 'AgentSam Local Studio',
    client_uri: 'https://agentsam.inneranimalmedia.com',
    callback_url: 'https://agentsam.inneranimalmedia.com/api/connections/cloudflare/callback',
    authorization_endpoint: 'https://dash.cloudflare.com/oauth2/auth',
    token_endpoint: 'https://dash.cloudflare.com/oauth2/token',
    revoke_endpoint: 'https://dash.cloudflare.com/oauth2/revoke',
    userinfo_endpoint: 'https://dash.cloudflare.com/oauth2/userinfo',
    jwks_uri: 'https://dash.cloudflare.com/.well-known/jwks.json',
    openid_configuration: 'https://dash.cloudflare.com/.well-known/openid-configuration',
    token_auth_method: 'none_pkce',
    disconnect_url: '/api/connections/cloudflare/disconnect',
    status_url: '/api/connections/cloudflare',
  },
  metadata: { execution_strategy: 'runtime_selected', code_mode_is_plugin: false },
  health_strategy: 'none',
  tools: [
    {
      tool_key: 'cloudflare.docs', tool_name: 'cloudflare_docs', display_name: 'Cloudflare docs',
      description: 'Search Cloudflare developer documentation.', dispatch_target: 'mcp',
      capability_key: 'cloudflare.api.docs', handler_config: { server_url: 'https://mcp.cloudflare.com/mcp', remote_tool: 'docs' },
      input_schema: { type: 'object', properties: { query: { type: 'string' } }, required: ['query'], additionalProperties: false },
      risk_level: 'low', connector_access_class: 'read', intent_tags: ['cloudflare', 'docs', 'search'],
    },
    {
      tool_key: 'cloudflare.search', tool_name: 'cloudflare_search', display_name: 'Search Cloudflare API',
      description: 'Search Cloudflare’s current OpenAPI spec for operations before executing code.', dispatch_target: 'plugin',
      capability_key: 'cloudflare.api.search', handler_config: { server_url: 'https://mcp.cloudflare.com/mcp', remote_tool: 'search', network: 'none' },
      input_schema: { type: 'object', properties: { query: { type: 'string' } }, required: ['query'], additionalProperties: false },
      risk_level: 'low', connector_access_class: 'read', intent_tags: ['cloudflare', 'openapi', 'search'],
    },
    {
      tool_key: 'cloudflare.execute', tool_name: 'cloudflare_execute', display_name: 'Execute Cloudflare API',
      description: 'Run an approved AgentSam Cloudflare program with the connected OAuth token kept outside generated code.', dispatch_target: 'codemode',
      capability_key: 'cloudflare.api.execute', handler_config: { server_url: 'https://mcp.cloudflare.com/mcp', remote_tool: 'execute', network: 'cloudflare_api_only' },
      input_schema: { type: 'object', properties: { code: { type: 'string' }, account_id: { type: 'string' } }, required: ['code'], additionalProperties: false },
      risk_level: 'high', requires_approval: true, requires_confirmation: true, connector_access_class: 'write', intent_tags: ['cloudflare', 'api', 'execute'],
    },
  ],
});

// Backward-compatible export name for early SDK adopters. The installed
// identity is @cloudflare; Cloudflare is the provider and OAuth authority.
// Deprecated source-level alias. The parent plugin identity is cloudflare; the internal runtime is cloudflare-api-runtime.
export const AGENTSAM_MCP_PLUGIN_MANIFEST = CLOUDFLARE_PLUGIN_MANIFEST;

export const CLOUDFLARE_API_RUNTIME_PLUGIN_MANIFEST = normalizePluginManifest({
  plugin_key: 'cloudflare-api-runtime',
  provider_key: 'cloudflare',
  plugin_kind: 'api',
  category: 'developer_platform',
  display_name: 'Cloudflare API Runtime',
  short_name: 'Cloudflare API',
  description: 'Internal Cloudflare API dispatcher. Domain-specific Cloudflare plugins own permission selection and connection status.',
  mention_aliases: ['@cloudflare-api-runtime', 'cloudflare api runtime'],
  endpoint_url: 'https://api.cloudflare.com/client/v4',
  transport: 'http_rest',
  auth_type: 'oauth',
  oauth_connect_url: null,
  // Capability definitions are seeded in agentsam_capabilities; this manifest
  // only references those keys from its tool definitions.
  capabilities: [],
  tool_lanes: ['typed', 'mcp', 'api', 'codemode'],
  resource_scope: { owner: 'account', credential_authority: 'agentsam_plugin_oauth_grants' },
  config: { token_source: 'agentsam_plugin_oauth_grants', permission_owner: 'cloudflare-domain-plugins' },
  composer_visible: false,
  settings_visible: false,

  metadata: { execution_strategy: 'runtime_selected', code_mode_is_plugin: false, system_runtime: true, permission_owner: 'cloudflare-domain-plugins' },
  health_strategy: 'none',
  tools: [
    {
      tool_key: 'cloudflare-api-runtime.docs', tool_name: 'cloudflare_api_runtime_docs', display_name: 'Cloudflare docs',
      description: 'Search Cloudflare developer documentation.', dispatch_target: 'mcp',
      capability_key: 'cloudflare.api.docs', handler_config: { server_url: 'https://mcp.cloudflare.com/mcp', remote_tool: 'docs' },
      input_schema: { type: 'object', properties: { query: { type: 'string' } }, required: ['query'], additionalProperties: false },
      risk_level: 'low', connector_access_class: 'read', intent_tags: ['cloudflare', 'docs', 'search'],
    },
    {
      tool_key: 'cloudflare-api-runtime.search', tool_name: 'cloudflare_api_runtime_search', display_name: 'Search Cloudflare API',
      description: 'Search Cloudflare’s current OpenAPI spec for operations before executing code.', dispatch_target: 'plugin',
      capability_key: 'cloudflare.api.search', handler_config: { server_url: 'https://mcp.cloudflare.com/mcp', remote_tool: 'search', network: 'none' },
      input_schema: { type: 'object', properties: { query: { type: 'string' } }, required: ['query'], additionalProperties: false },
      risk_level: 'low', connector_access_class: 'read', intent_tags: ['cloudflare', 'openapi', 'search'],
    },
    {
      tool_key: 'cloudflare-api-runtime.execute', tool_name: 'cloudflare_api_runtime_execute', display_name: 'Execute Cloudflare API',
      description: 'Run an approved AgentSam Cloudflare program with the connected OAuth token kept outside generated code.', dispatch_target: 'codemode',
      capability_key: 'cloudflare.api.execute', handler_config: { server_url: 'https://mcp.cloudflare.com/mcp', remote_tool: 'execute', network: 'cloudflare_api_only' },
      input_schema: { type: 'object', properties: { code: { type: 'string' }, account_id: { type: 'string' } }, required: ['code'], additionalProperties: false },
      risk_level: 'high', requires_approval: true, requires_confirmation: true, connector_access_class: 'write', intent_tags: ['cloudflare', 'api', 'execute'],
    },
  ],
});

// Inner Animal Media Platform owns a separate confidential Cloudflare OAuth
// client. It is a distinct installation from Local Studio's public PKCE client
// and deliberately has no SDK-dispatched tools.
export const INNERANIMALMEDIA_CLOUDFLARE_OAUTH_PLUGIN_MANIFEST = normalizePluginManifest({
  plugin_key: 'inneranimalmedia-cf-oauth',
  provider_key: 'cloudflare',
  installation_key: 'default',
  plugin_kind: 'oauth',
  category: 'developer_platform',
  display_name: 'Inner Animal Media Cloudflare OAuth',
  short_name: 'IAM Cloudflare',
  description: 'Inner Animal Media Platform confidential Cloudflare OAuth connection.',
  mention_aliases: ['@inneranimalmedia-cf-oauth'],
  endpoint_url: 'https://dash.cloudflare.com/oauth2/auth',
  transport: 'http_rest',
  auth_type: 'oauth_via_iam',
  oauth_connect_url: 'https://inneranimalmedia.com/api/oauth/cloudflare/start',
  capabilities: [],
  tool_lanes: [],
  resource_scope: { owner: 'account', token_authority: 'inneranimalmedia_platform' },
  config: {
    oauth_client_id: '0f2f3c826d800118b70863d8d59e12cc',
    client_name: 'Inner Animal Media Platform',
    client_uri: 'https://inneranimalmedia.com',
    callback_url: 'https://inneranimalmedia.com/api/oauth/cloudflare/callback',
    authorization_endpoint: 'https://dash.cloudflare.com/oauth2/auth',
    token_endpoint: 'https://dash.cloudflare.com/oauth2/token',
    token_auth_method: 'client_secret_basic',
    secret_authority: 'inneranimalmedia_platform_vault',
  },
  metadata: { execution_strategy: 'host_owned', client_visibility: 'public' },
  health_strategy: 'oauth_probe',
  tools: [],
});
