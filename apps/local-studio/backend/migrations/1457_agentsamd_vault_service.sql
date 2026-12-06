-- agentsam-engine: d1
-- Register the existing machine daemon as a Vault credential owner.
-- No new secret store, credential type or execution authority is introduced.
INSERT INTO agentsam_service_registry(service_name,label,kind,metadata_json,updated_at)
VALUES ('agentsamd','AgentSam machine runtime','other',
  json_object('service_role','machine_runtime','managed_by','agentsam','credential_storage','user_secrets'),unixepoch())
ON CONFLICT(service_name) DO NOTHING;
