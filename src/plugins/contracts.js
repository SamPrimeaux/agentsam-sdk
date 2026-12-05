/**
 * Host plugin-installation manifest normalizer.
 * The snake_case tool rows emitted here are a D1 persistence projection, not a
 * portable AgentToolDefinition. Portable tool contracts are owned by
 * @inneranimalmedia/agentsam-contracts.
 */
export const AGENTSAM_PLUGIN_SCHEMA_VERSION = 1;

const KINDS = new Set(['mcp', 'api', 'oauth', 'native', 'webhook', 'database', 'storage', 'ai']);
const TRANSPORTS = new Set(['remote_jsonrpc', 'iam_mcp_catalog', 'http_rest', 'http_graphql', 'webhook', 'workers_binding', 'native', 'none']);
const AUTH_TYPES = new Set(['none', 'bridge', 'oauth', 'oauth_via_iam', 'bearer_secret', 'api_key_secret', 'workers_binding']);
const DISPATCH_TARGETS = new Set(['native', 'internal', 'plugin', 'mcp', 'codemode', 'workflow']);
const MUTATING_VERBS = new Set(['write', 'create', 'update', 'delete', 'remove', 'send', 'modify', 'sync', 'publish', 'deploy', 'execute', 'manage', 'restore', 'commit', 'approve', 'migrate', 'run']);

function clean(value) { return value == null ? '' : String(value).trim(); }
function object(value) { return Boolean(value) && typeof value === 'object' && !Array.isArray(value); }
function stringList(value) {
  if (Array.isArray(value)) return value.map(clean).filter(Boolean);
  if (typeof value !== 'string' || !value.trim()) return [];
  try {
    const parsed = JSON.parse(value);
    return Array.isArray(parsed) ? parsed.map(clean).filter(Boolean) : [];
  } catch {
    return [];
  }
}

function normalizeCapability(value) {
  const source = typeof value === 'string' ? { capability_key: value } : value;
  if (!object(source)) throw new TypeError('plugin_capability_definition_required');
  const capabilityKey = clean(source.capability_key || source.key);
  if (!capabilityKey) throw new Error('plugin_capability_key_required');
  const parts = capabilityKey.split('.').filter(Boolean);
  const inferredDomain = parts[0] || 'general';
  const domain = clean(source.domain) || inferredDomain;
  const inferredVerb = domain === inferredDomain ? parts.slice(1).join('.') : parts.join('.');
  const verb = clean(source.verb) || inferredVerb || 'use';
  const lastVerb = verb.split('.').at(-1).toLowerCase();
  const isMutating = typeof source.is_mutating === 'boolean' ? source.is_mutating : MUTATING_VERBS.has(lastVerb);
  return Object.freeze({
    capability_key: capabilityKey,
    domain,
    verb,
    description: clean(source.description) || `${domain} ${verb.replaceAll('.', ' ')}`,
    is_mutating: isMutating,
  });
}

export function normalizePluginKey(value) {
  const key = clean(value).toLowerCase().replace(/^@/, '').replace(/^inneranimalmedia\//, '').replace(/[^a-z0-9._-]+/g, '-');
  if (!key || key.length > 80) throw new Error('invalid_plugin_key');
  return key;
}

export function normalizePluginManifest(value) {
  if (!object(value)) throw new TypeError('plugin_manifest_object_required');
  const pluginKey = normalizePluginKey(value.plugin_key || value.key);
  const kind = clean(value.plugin_kind || 'api');
  const transport = clean(value.transport || 'none');
  const authType = clean(value.auth_type || 'none');
  if (!KINDS.has(kind)) throw new Error(`invalid_plugin_kind:${kind}`);
  if (!TRANSPORTS.has(transport)) throw new Error(`invalid_plugin_transport:${transport}`);
  if (!AUTH_TYPES.has(authType)) throw new Error(`invalid_plugin_auth_type:${authType}`);
  const tools = (value.tools || []).map((tool) => {
    if (!object(tool)) throw new TypeError('plugin_tool_definition_required');
    const toolKey = clean(tool.tool_key || tool.tool_name);
    if (!toolKey.startsWith(`${pluginKey}.`) && !toolKey.startsWith(`${pluginKey}_`)) {
      throw new Error(`plugin_tool_key_must_start_with:${pluginKey}.`);
    }
    const dispatchTarget = clean(tool.dispatch_target) || null;
    if (dispatchTarget && !DISPATCH_TARGETS.has(dispatchTarget)) throw new Error(`invalid_dispatch_target:${dispatchTarget}`);
    const handlerKey = clean(tool.handler_key || toolKey);
    const capabilityKeys = [...new Set([
      ...stringList(tool.capability_keys || tool.required_capabilities),
      clean(tool.capability_key),
    ].filter(Boolean))];
    const primaryCapability = clean(tool.capability_key) || capabilityKeys[0] || toolKey;
    if (!capabilityKeys.includes(primaryCapability)) capabilityKeys.unshift(primaryCapability);
    const declaredOperations = stringList(tool.operations ?? tool.operations_json);
    const operations = [...new Set(declaredOperations.length ? declaredOperations : [toolKey, handlerKey])];
    return Object.freeze({
      tool_key: toolKey,
      tool_name: clean(tool.tool_name || toolKey.replaceAll('.', '_')),
      display_name: clean(tool.display_name || toolKey),
      description: clean(tool.description),
      tool_category: clean(tool.tool_category || 'integrations'),
      handler_key: handlerKey,
      dispatch_target: dispatchTarget,
      capability_key: primaryCapability,
      capability_keys: Object.freeze(capabilityKeys),
      requirement_type: clean(tool.requirement_type || 'required'),
      operations: Object.freeze(operations),
      input_schema: object(tool.input_schema) ? structuredClone(tool.input_schema) : { type: 'object', properties: {}, required: [], additionalProperties: false },
      output_schema: object(tool.output_schema) ? structuredClone(tool.output_schema) : null,
      handler_config: object(tool.handler_config) ? structuredClone(tool.handler_config) : {},
      intent_tags: Array.isArray(tool.intent_tags) ? [...tool.intent_tags] : [],
      risk_level: clean(tool.risk_level || 'low'),
      requires_approval: tool.requires_approval === true,
      requires_confirmation: tool.requires_confirmation === true,
      connector_visible: tool.connector_visible !== false,
      connector_access_class: clean(tool.connector_access_class || 'read'),
      is_active: tool.is_active !== false,
    });
  });
  const capabilityMap = new Map();
  for (const capability of (Array.isArray(value.capabilities) ? value.capabilities : [])) {
    const normalized = normalizeCapability(capability);
    capabilityMap.set(normalized.capability_key, normalized);
  }
  for (const tool of tools) {
    for (const capabilityKey of tool.capability_keys) {
      if (!capabilityMap.has(capabilityKey)) capabilityMap.set(capabilityKey, normalizeCapability(capabilityKey));
    }
  }
  return Object.freeze({
    schema_version: AGENTSAM_PLUGIN_SCHEMA_VERSION,
    plugin_key: pluginKey,
    provider_key: clean(value.provider_key || pluginKey),
    installation_key: clean(value.installation_key || 'default'),
    family_key: clean(value.family_key || 'connections'),
    version: clean(value.version || '1.0.0'),
    plugin_kind: kind,
    category: clean(value.category || 'integration'),
    display_name: clean(value.display_name || pluginKey),
    short_name: clean(value.short_name) || null,
    description: clean(value.description) || null,
    mention_aliases: Object.freeze(Array.isArray(value.mention_aliases) ? [...value.mention_aliases] : [`@${pluginKey}`]),
    endpoint_url: clean(value.endpoint_url) || null,
    transport,
    auth_type: authType,
    secret_ref: clean(value.secret_ref) || null,
    oauth_connect_url: clean(value.oauth_connect_url) || null,
    capabilities: Object.freeze([...capabilityMap.values()]),
    tool_lanes: Object.freeze(Array.isArray(value.tool_lanes) ? [...value.tool_lanes] : []),
    resource_scope: Object.freeze(object(value.resource_scope) ? structuredClone(value.resource_scope) : {}),
    config: Object.freeze(object(value.config) ? structuredClone(value.config) : {}),
    metadata: Object.freeze(object(value.metadata) ? structuredClone(value.metadata) : {}),
    icon_url: clean(value.icon_url) || null,
    icon_dark_url: clean(value.icon_dark_url) || null,
    icon_alt: clean(value.icon_alt) || null,
    icon_fit: clean(value.icon_fit || 'contain'),
    composer_visible: value.composer_visible !== false,
    settings_visible: value.settings_visible !== false,
    sort_priority: Number.isFinite(Number(value.sort_priority)) ? Number(value.sort_priority) : 50,
    health_strategy: clean(value.health_strategy || 'adapter'),
    tools: Object.freeze(tools),
  });
}
