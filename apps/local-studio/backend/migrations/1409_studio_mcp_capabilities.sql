-- agentsam-engine: d1
-- Capabilities for the Local Studio MCP server. Scopes come from this registry,
-- never from a constant: the OAuth server grants exactly these keys.
INSERT OR IGNORE INTO agentsam_capabilities (capability_key, domain, verb, description, is_mutating) VALUES
  ('mcp.servers.read',  'mcp.servers', 'read',  'List the account''s MCP servers and their connection health.', 0),
  ('mcp.servers.write', 'mcp.servers', 'write', 'Add, check and remove the account''s MCP servers.', 1);
