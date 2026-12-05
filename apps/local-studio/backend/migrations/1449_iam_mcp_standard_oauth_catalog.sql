-- IAM MCP publishes RFC 9728 resource metadata and RFC 8414 issuer metadata.
-- It uses its own interactive OAuth consent flow, not Studio's private SSO handoff.
-- Keep the existing account-bound state/PKCE grant lifecycle and published scopes.
UPDATE agentsam_plugins
SET metadata_json = json_set(metadata_json,
      '$.standard_mcp', json('true'),
      '$.identity_mode', 'oauth_state_bound'),
    config_json = json_set(config_json,
      '$.oauth_resource', 'https://mcp.inneranimalmedia.com/mcp',
      '$.oauth_scopes', json_array('iam:profile','iam:workspaces','mcp:tools','mcp:userinfo')),
    updated_at = unixepoch()
WHERE id = 'plg_b585c9b098db105c'
  AND plugin_key = 'inneranimalmedia-mcp-server'
  AND plugin_kind = 'mcp'
  AND auth_type = 'oauth'
  AND endpoint_url = 'https://mcp.inneranimalmedia.com/mcp'
  AND json_valid(metadata_json) AND json_valid(config_json)
  AND json_type(metadata_json) = 'object' AND json_type(config_json) = 'object'
  AND json_extract(metadata_json, '$.first_party') IS NULL
  AND json_extract(metadata_json, '$.identity_mode') IS NULL
  AND json_extract(metadata_json, '$.standard_mcp') IS NULL;
