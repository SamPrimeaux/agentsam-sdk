-- agentsam-engine: d1
-- Keep agentsam_model_catalog as the only canonical model-definition table.
-- Replace the closed provider enum with a normalized open provider key.
-- FKs reference catalog id/model_key, not provider, so this preserves historical rows.
DROP INDEX IF EXISTS idx_agentsam_model_catalog_provider_active;
ALTER TABLE agentsam_model_catalog RENAME COLUMN provider TO provider_legacy;
ALTER TABLE agentsam_model_catalog
  ADD COLUMN provider TEXT NOT NULL DEFAULT 'unknown'
  CHECK(length(trim(provider)) > 0 AND provider = trim(provider));
UPDATE agentsam_model_catalog
   SET provider = CASE provider_legacy
     WHEN 'workers_ai' THEN 'cloudflare'
     ELSE provider_legacy
   END;
ALTER TABLE agentsam_model_catalog DROP COLUMN provider_legacy;
CREATE INDEX idx_agentsam_model_catalog_provider_active
  ON agentsam_model_catalog(provider, is_active);

-- The service registry remains the provider/runtime directory.
-- Local runtime records are separate from credential-backed AI API providers.
INSERT INTO agentsam_service_registry
  (service_name, label, kind, metadata_json, updated_at)
VALUES
  ('ollama', 'Ollama', 'local_model_runtime',
   '{"provider_id":"ollama","runtime_adapter":"ollama","runtime_kind":"local_inference"}', unixepoch()),
  ('mlx-lm', 'MLX-LM', 'local_model_runtime',
   '{"provider_id":"mlx-lm","runtime_adapter":"mlx-lm","runtime_kind":"local_inference"}', unixepoch()),
  ('llama.cpp', 'llama.cpp', 'local_model_runtime',
   '{"provider_id":"llama.cpp","runtime_adapter":"llama.cpp","runtime_kind":"local_inference"}', unixepoch())
ON CONFLICT(service_name) DO UPDATE SET
  label = excluded.label,
  kind = excluded.kind,
  metadata_json = excluded.metadata_json,
  updated_at = unixepoch();

-- Preserve the existing Google/Gemini split: Google is the provider,
-- Gemini API is one of its API surfaces/adapter implementations.
UPDATE agentsam_service_registry
   SET metadata_json = json_patch(
         CASE WHEN json_valid(metadata_json) THEN metadata_json ELSE '{}' END,
         '{"canonical_provider_id":"google","api_platform":"gemini_api"}'
       ),
       updated_at = unixepoch()
 WHERE service_name IN ('google', 'gemini');

-- Cloudflare is the provider; Workers AI is the API platform.
UPDATE agentsam_service_registry
   SET metadata_json = json_patch(
         CASE WHEN json_valid(metadata_json) THEN metadata_json ELSE '{}' END,
         '{"canonical_provider_id":"cloudflare","api_platform":"workers_ai"}'
       ),
       updated_at = unixepoch()
 WHERE service_name = 'cloudflare';

INSERT OR IGNORE INTO d1_migrations (name)
VALUES ('1419_model_catalog_provider_alignment.sql');
