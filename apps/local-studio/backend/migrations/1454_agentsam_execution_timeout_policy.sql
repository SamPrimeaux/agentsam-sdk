-- agentsam-engine: d1
-- Align the existing runtime tool contracts with the SDK and agentsamd budgets.
UPDATE agentsam_tools
SET input_schema = json_set(input_schema,
  '$.properties.timeout_ms.maximum', 7200000,
  '$.properties.timeout_ms.default', 1800000,
  '$.properties.timeout_ms.description', 'Command execution budget in milliseconds; 30 minutes by default, up to 2 hours. This is not the MCP request deadline.')
WHERE handler_key = 'terminal.execute'
  AND json_valid(input_schema)
  AND json_type(input_schema, '$.properties.timeout_ms') = 'object';
