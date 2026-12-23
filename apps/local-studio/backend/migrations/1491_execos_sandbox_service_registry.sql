-- agentsam-engine: d1
-- 1491: Register the two execution services that existed only as Worker
-- bindings (EXECOS service binding, SANDBOX service binding) in the service
-- registry, beside agentsam-go-worker (1490). Existing table, no schema
-- change. Operator-specific tunnel/VPC inventory (iam-vpc, the
-- inneranimalmedia and samsmac tunnels) is production registry data, not a
-- fresh-install seed: see docs/architecture/TUNNELS_AND_VPC.md.
INSERT INTO agentsam_service_registry(service_name,label,kind,metadata_json,updated_at)
VALUES
  ('execos','ExecOS','machine_runtime',
    json_object(
      'service_role','managed_execution_service',
      'managed_by','agentsam',
      'internal',json('true'),'credential_storage','none',
      'worker','execos',
      'binding','EXECOS',
      'transport','service_binding',
      'runtime_adapter','execos_legacy',
      'note','execos_legacy is a compatibility label, not a retirement decision. Source lives outside agentsam-sdk; ceiling unverified.'
    ),unixepoch()),
  ('agentsam-sandbox-worker','AgentSam Sandbox Worker','machine_runtime',
    json_object(
      'service_role','per_account_sandbox',
      'managed_by','agentsam',
      'internal',json('true'),'credential_storage','none',
      'worker','agentsam-sandbox-worker',
      'binding','SANDBOX',
      'transport','service_binding',
      'runtime_adapter','cloudflare_sandbox',
      'source_path','apps/agentsam-sandbox-worker',
      'public_route',json('false'),
      'note','Private service binding only; no bridge secret. Fails closed until deployed.'
    ),unixepoch())
ON CONFLICT(service_name) DO UPDATE SET
  label=excluded.label,
  kind=excluded.kind,
  metadata_json=excluded.metadata_json,
  updated_at=unixepoch();
