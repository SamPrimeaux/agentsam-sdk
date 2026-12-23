-- agentsam-engine: d1
-- 1492: Register every real daemon type in the service registry so the
-- platform honors them by kind/implementation/capability instead of
-- treating the Go agentsamd binary as the only valid daemon. Existing
-- table, no schema change. Capabilities are truthful: the Rust machine
-- daemon is a foundation (process supervision only, not dispatchable),
-- MCP servers are long-lived daemons but not machine-runtime executors.
INSERT INTO agentsam_service_registry(service_name,label,kind,metadata_json,updated_at)
VALUES
  ('agentsamd-go','agentsamd (Go)','machine_daemon',
    json_object('daemon_kind','machine_daemon','implementation','agentsamd','language','go',
      'adapter','agentsamd','protocol','agentsam.runtime.v1','dispatchable',json('true'),
      'maturity','live','source_path','apps/agentsam-go-worker/runtime/cmd/agentsamd',
      'capabilities',json('["exec","pty.sessions","filesystem","process","git","container"]')),unixepoch()),
  ('agentsam-machine-rust','agentsam-machine (Rust)','machine_daemon',
    json_object('daemon_kind','machine_daemon','implementation','agentsamd','language','rust',
      'adapter','agentsamd','protocol','agentsam.runtime.v1','dispatchable',json('false'),
      'maturity','foundation','source_path','native/agentsam-machine/core/src/daemon.rs',
      'capabilities',json('["process"]')),unixepoch()),
  ('execos','ExecOS','machine_runtime',
    json_object('daemon_kind','platform_service','implementation','execos',
      'service_role','managed_execution_service','managed_by','agentsam','internal',json('true'),
      'worker','execos','binding','EXECOS','transport','service_binding',
      'adapter','execos_legacy','runtime_adapter','execos_legacy','dispatchable',json('true'),'maturity','live',
      'capabilities',json('["exec","pty.sessions"]'),
      'note','execos_legacy is a compatibility label, not a retirement decision. Source lives outside agentsam-sdk; ceiling unverified.'),unixepoch()),
  ('agentsam-sandbox-worker','AgentSam Sandbox Worker','machine_runtime',
    json_object('daemon_kind','platform_service','implementation','agentsam-sandbox-worker','language','javascript',
      'service_role','per_account_sandbox','managed_by','agentsam','internal',json('true'),
      'worker','agentsam-sandbox-worker','binding','SANDBOX','transport','service_binding',
      'adapter','cloudflare_sandbox','runtime_adapter','cloudflare_sandbox','dispatchable',json('true'),'maturity','live',
      'source_path','apps/agentsam-sandbox-worker','public_route',json('false'),
      'capabilities',json('["exec","pty.sessions","filesystem"]'),
      'note','Private service binding only; no bridge secret. Fails closed until deployed.'),unixepoch()),
  ('docker-engine','Docker engine','container_engine',
    json_object('daemon_kind','container_engine','implementation','docker-engine','language','go',
      'adapter','docker_engine','dispatchable',json('false'),'maturity','via-host-daemon',
      'capabilities',json('["container"]')),unixepoch()),
  ('apple-container','Apple container','container_engine',
    json_object('daemon_kind','container_engine','implementation','apple-container','language','swift',
      'adapter','apple_container','dispatchable',json('false'),'maturity','via-host-daemon',
      'capabilities',json('["container"]')),unixepoch()),
  ('agentsam-mcp-node','AgentSam MCP server (Node)','mcp_server',
    json_object('daemon_kind','mcp_server','implementation','agentsam-mcp-node','language','javascript',
      'protocol','mcp','dispatchable',json('false'),'maturity','live','source_path','src/mcp',
      'capabilities',json('[]')),unixepoch()),
  ('agentsam-mcp-python','AgentSam MCP server (Python)','mcp_server',
    json_object('daemon_kind','mcp_server','implementation','agentsam-mcp-python','language','python',
      'protocol','mcp','dispatchable',json('false'),'maturity','live',
      'source_path','python/agentsam_sdk/mcp/server.py',
      'capabilities',json('[]')),unixepoch())
ON CONFLICT(service_name) DO UPDATE SET
  label=excluded.label,
  kind=excluded.kind,
  metadata_json=excluded.metadata_json,
  updated_at=unixepoch();
