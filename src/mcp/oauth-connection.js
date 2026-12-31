/**
 * Compatibility boundary for the existing IAM resource OAuth adapter.
 * Generic MCP OAuth is being developed in native/agentsam-machine/rmcp-client.
 * Do not add provider-specific authority here or switch existing consumers
 * until the native auth lifecycle is integrated and verified.
 */
export {
  IAM_MCP_RESOURCE,
  IAM_MCP_SCOPE,
  IAM_MCP_WRITE_SCOPE,
  IAM_MCP_SERVER,
  McpResourceError,
  mcpOAuthHasWriteScope,
  mcpConnectionStatus,
  describeMcpServer,
  resolveMcpResourceServer,
} from './iam-resource-oauth.js';
