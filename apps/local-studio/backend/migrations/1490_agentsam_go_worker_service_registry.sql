-- agentsam-engine: d1
-- 1490: Register the deployed agentsam-go-worker in the service registry so
-- the platform can see/use it (vault service identity, /api/vault/services,
-- Machines & Runtimes inventory) instead of it existing only in Cloudflare.
-- Existing table, no schema change. Deployed 2026-12-22 from git:872c1f25,
-- version f9a5b71e-0dca-48a3-bb76-87566f335bff, validated live.
INSERT INTO agentsam_service_registry(service_name,label,kind,metadata_json,updated_at)
VALUES ('agentsam-go-worker','AgentSam Go Worker','machine_runtime',
  json_object(
    'service_role','native_compute_runtime',
    'managed_by','agentsam',
    'credential_storage','user_secrets',
    'internal',json('true'),
    'endpoint','https://runtime.inneranimalmedia.com',
    'worker','agentsam-go-worker',
    'container_app','agentsam-go-worker-agentsamgoruntime',
    'durable_object_class','AgentSamGoRuntime',
    'runtime','go/native-container',
    'capabilities',json('["health","runtime","capabilities","hash","inspect"]'),
    'source_path','apps/agentsam-go-worker',
    'deployed_source','git:872c1f25fb7c8bfd0f1dec186ff4c7065cbd66ff',
    'deployed_version_id','f9a5b71e-0dca-48a3-bb76-87566f335bff',
    'observability',json('{"logs":true,"traces":true,"container_logs":true}')
  ),unixepoch())
ON CONFLICT(service_name) DO UPDATE SET
  label=excluded.label,
  kind=excluded.kind,
  metadata_json=excluded.metadata_json,
  updated_at=unixepoch();
