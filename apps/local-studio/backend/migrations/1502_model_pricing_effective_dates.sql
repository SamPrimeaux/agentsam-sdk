-- agentsam-engine: d1
-- Reconcile the 1501 migration (already deployed independently of the Worker).
-- Provider list-price changes are dated, not activated merely by source verification.
UPDATE agentsam_model_pricing SET effective_to='2026-12-29 00:00:00',
  cache_write_5m_rate_per_mtok=0, updated_at=CURRENT_TIMESTAMP
 WHERE provider='google' AND pricing_kind='standard'
   AND model_key IN ('gemini-4-carbon','gemini-4-neon','gemini-4-hydrogen','gemini-helium','gemini-3.8-flash','gemini-3.6-flash')
   AND datetime(effective_from)<datetime('2026-12-29 00:00:00')
   AND (effective_to IS NULL OR datetime(effective_to)>datetime('2026-12-29 00:00:00'));

INSERT INTO agentsam_model_pricing (
  id, provider, model_key, pricing_kind, currency, input_rate_per_mtok, output_rate_per_mtok,
  cache_read_rate_per_mtok, cache_write_5m_rate_per_mtok, cache_write_1h_rate_per_mtok, supports_prompt_cache,
  effective_from, effective_to, source_url, source_label, notes, modality, billing_unit, source_verified_at
) VALUES
  ('google:gemini-4-carbon:standard:20261229','google','gemini-4-carbon','standard','USD',4,20,0.2,0,0,1,'2026-12-29 00:00:00','2027-01-12 00:00:00','https://ai.google.dev/gemini-api/docs/pricing','Published list price',NULL,'text','per_1m_tokens','2026-12-29'),
  ('google:gemini-4-carbon:standard:20270112','google','gemini-4-carbon','standard','USD',4,20,0.2,5,0,1,'2027-01-12 00:00:00',NULL,'https://ai.google.dev/gemini-api/docs/pricing','Published list price',NULL,'text','per_1m_tokens','2026-12-29'),
  ('google:gemini-4-neon:standard:20261229','google','gemini-4-neon','standard','USD',3,15,0.15,0,0,1,'2026-12-29 00:00:00','2027-01-12 00:00:00','https://ai.google.dev/gemini-api/docs/pricing','Published list price',NULL,'text','per_1m_tokens','2026-12-29'),
  ('google:gemini-4-neon:standard:20270112','google','gemini-4-neon','standard','USD',3,15,0.15,3.75,0,1,'2027-01-12 00:00:00',NULL,'https://ai.google.dev/gemini-api/docs/pricing','Published list price',NULL,'text','per_1m_tokens','2026-12-29'),
  ('google:gemini-4-hydrogen:standard:20261229','google','gemini-4-hydrogen','standard','USD',1.5,7.5,0.075,0,0,1,'2026-12-29 00:00:00','2027-01-12 00:00:00','https://ai.google.dev/gemini-api/docs/pricing','Published list price',NULL,'text','per_1m_tokens','2026-12-29'),
  ('google:gemini-4-hydrogen:standard:20270112','google','gemini-4-hydrogen','standard','USD',1.5,7.5,0.075,1.875,0,1,'2027-01-12 00:00:00',NULL,'https://ai.google.dev/gemini-api/docs/pricing','Published list price',NULL,'text','per_1m_tokens','2026-12-29'),
  ('google:gemini-helium:standard:20261229','google','gemini-helium','standard','USD',1.5,7.5,0.075,0,0,1,'2026-12-29 00:00:00','2027-01-12 00:00:00','https://ai.google.dev/gemini-api/docs/pricing','Published list price',NULL,'text','per_1m_tokens','2026-12-29'),
  ('google:gemini-helium:standard:20270112','google','gemini-helium','standard','USD',1.5,7.5,0.075,1.875,0,1,'2027-01-12 00:00:00',NULL,'https://ai.google.dev/gemini-api/docs/pricing','Published list price',NULL,'text','per_1m_tokens','2026-12-29'),
  ('google:gemini-3.8-flash:standard:20261229','google','gemini-3.8-flash','standard','USD',0.75,3.75,0.075,0,0,1,'2026-12-29 00:00:00','2027-01-01 00:00:00','https://ai.google.dev/gemini-api/docs/pricing','Published list price',NULL,'text','per_1m_tokens','2026-12-29'),
  ('google:gemini-3.8-flash:standard:20270101','google','gemini-3.8-flash','standard','USD',1.5,7.5,0.15,0,0,1,'2027-01-01 00:00:00',NULL,'https://ai.google.dev/gemini-api/docs/pricing','Published list price',NULL,'text','per_1m_tokens','2026-12-29'),
  ('google:gemini-3.6-flash:standard:20261229','google','gemini-3.6-flash','standard','USD',0.75,3.75,0.075,0,0,1,'2026-12-29 00:00:00','2027-01-01 00:00:00','https://ai.google.dev/gemini-api/docs/pricing','Published list price',NULL,'text','per_1m_tokens','2026-12-29'),
  ('google:gemini-3.6-flash:standard:20270101','google','gemini-3.6-flash','standard','USD',1.5,7.5,0.15,0,0,1,'2027-01-01 00:00:00',NULL,'https://ai.google.dev/gemini-api/docs/pricing','Published list price',NULL,'text','per_1m_tokens','2026-12-29')
ON CONFLICT(provider,model_key,pricing_kind,effective_from) DO UPDATE SET
  input_rate_per_mtok=excluded.input_rate_per_mtok, output_rate_per_mtok=excluded.output_rate_per_mtok,
  cache_read_rate_per_mtok=excluded.cache_read_rate_per_mtok,
  cache_write_5m_rate_per_mtok=excluded.cache_write_5m_rate_per_mtok,
  effective_to=excluded.effective_to, source_url=excluded.source_url,
  source_verified_at=excluded.source_verified_at, updated_at=CURRENT_TIMESTAMP, is_active=1;

-- Keep known model size facts in the existing canonical table. Availability remains
-- account-scoped and must come from authenticated discovery, never this migration.
UPDATE agentsam_model_catalog SET context_window=1050000, max_output_tokens=128000, updated_at=unixepoch()
 WHERE provider='openai' AND model_key IN ('gpt-6.3-astra','gpt-6.2-astra','gpt-6.2-sol','gpt-6.1-sol','gpt-6.1-terra');
UPDATE agentsam_model_catalog SET context_window=1000000, max_output_tokens=128000, updated_at=unixepoch()
 WHERE provider='anthropic' AND model_key IN ('claude-fable-5-2','claude-opus-5-6','claude-sonnet-5-6','claude-haiku-5-5','claude-mythos-5-2','claude-fable-5-1','claude-mythos-5-1','claude-fable-5','claude-mythos-5','claude-opus-5-5','claude-opus-5','claude-opus-4-8','claude-opus-4-7','claude-opus-4-6','claude-sonnet-5-5','claude-sonnet-5','claude-sonnet-4-6');
UPDATE agentsam_model_catalog SET context_window=1048576, max_output_tokens=524288, updated_at=unixepoch()
 WHERE provider='meta' AND model_key IN ('muse-ember-1.0','muse-ember-1.1');

-- Additional published Workers AI text-token rates, not an availability grant.
INSERT INTO agentsam_model_pricing (
  id,provider,model_key,pricing_kind,currency,input_rate_per_mtok,output_rate_per_mtok,
  cache_read_rate_per_mtok,supports_prompt_cache,effective_from,source_url,source_label,
  modality,billing_unit,source_verified_at
) VALUES
  ('cloudflare:@cf/meta/llama-3.2-1b-instruct:standard:20261229','cloudflare','@cf/meta/llama-3.2-1b-instruct','standard','USD',0.027,0.201,0,0,'2026-12-29 00:00:00','https://developers.cloudflare.com/workers-ai/platform/pricing/','Published list price','text','per_1m_tokens','2026-12-29'),
  ('cloudflare:@cf/meta/llama-3.2-3b-instruct:standard:20261229','cloudflare','@cf/meta/llama-3.2-3b-instruct','standard','USD',0.051,0.335,0,0,'2026-12-29 00:00:00','https://developers.cloudflare.com/workers-ai/platform/pricing/','Published list price','text','per_1m_tokens','2026-12-29'),
  ('cloudflare:@cf/meta/llama-3.1-8b-instruct-fp8-fast:standard:20261229','cloudflare','@cf/meta/llama-3.1-8b-instruct-fp8-fast','standard','USD',0.045,0.384,0,0,'2026-12-29 00:00:00','https://developers.cloudflare.com/workers-ai/platform/pricing/','Published list price','text','per_1m_tokens','2026-12-29'),
  ('cloudflare:@cf/meta/llama-3.1-70b-instruct-fp8-fast:standard:20261229','cloudflare','@cf/meta/llama-3.1-70b-instruct-fp8-fast','standard','USD',0.293,2.253,0,0,'2026-12-29 00:00:00','https://developers.cloudflare.com/workers-ai/platform/pricing/','Published list price','text','per_1m_tokens','2026-12-29'),
  ('cloudflare:@cf/meta/llama-3.3-70b-instruct-fp8-fast:standard:20261229','cloudflare','@cf/meta/llama-3.3-70b-instruct-fp8-fast','standard','USD',0.293,2.253,0,0,'2026-12-29 00:00:00','https://developers.cloudflare.com/workers-ai/platform/pricing/','Published list price','text','per_1m_tokens','2026-12-29'),
  ('cloudflare:@cf/deepseek-ai/deepseek-r1-distill-qwen-32b:standard:20261229','cloudflare','@cf/deepseek-ai/deepseek-r1-distill-qwen-32b','standard','USD',0.497,4.881,0,0,'2026-12-29 00:00:00','https://developers.cloudflare.com/workers-ai/platform/pricing/','Published list price','text','per_1m_tokens','2026-12-29'),
  ('cloudflare:@cf/deepseek-ai/deepseek-v4.1-flash-1017:standard:20261229','cloudflare','@cf/deepseek-ai/deepseek-v4.1-flash-1017','standard','USD',0.3,1.2,0.006,1,'2026-12-29 00:00:00','https://developers.cloudflare.com/workers-ai/platform/pricing/','Published list price','text','per_1m_tokens','2026-12-29'),
  ('cloudflare:@cf/deepseek-ai/deepseek-v4.1-flash-1214:standard:20261229','cloudflare','@cf/deepseek-ai/deepseek-v4.1-flash-1214','standard','USD',0.3,1.2,0.006,1,'2026-12-29 00:00:00','https://developers.cloudflare.com/workers-ai/platform/pricing/','Published list price','text','per_1m_tokens','2026-12-29'),
  ('cloudflare:@cf/mistral/mistral-7b-instruct-v0.1:standard:20261229','cloudflare','@cf/mistral/mistral-7b-instruct-v0.1','standard','USD',0.11,0.19,0,0,'2026-12-29 00:00:00','https://developers.cloudflare.com/workers-ai/platform/pricing/','Published list price','text','per_1m_tokens','2026-12-29'),
  ('cloudflare:@cf/mistralai/mistral-small-3.1-24b-instruct:standard:20261229','cloudflare','@cf/mistralai/mistral-small-3.1-24b-instruct','standard','USD',0.351,0.555,0,0,'2026-12-29 00:00:00','https://developers.cloudflare.com/workers-ai/platform/pricing/','Published list price','text','per_1m_tokens','2026-12-29'),
  ('cloudflare:@cf/meta/llama-3.1-8b-instruct:standard:20261229','cloudflare','@cf/meta/llama-3.1-8b-instruct','standard','USD',0.282,0.827,0,0,'2026-12-29 00:00:00','https://developers.cloudflare.com/workers-ai/platform/pricing/','Published list price','text','per_1m_tokens','2026-12-29'),
  ('cloudflare:@cf/meta/llama-3.1-8b-instruct-fp8:standard:20261229','cloudflare','@cf/meta/llama-3.1-8b-instruct-fp8','standard','USD',0.152,0.287,0,0,'2026-12-29 00:00:00','https://developers.cloudflare.com/workers-ai/platform/pricing/','Published list price','text','per_1m_tokens','2026-12-29'),
  ('cloudflare:@cf/meta/llama-3.1-8b-instruct-awq:standard:20261229','cloudflare','@cf/meta/llama-3.1-8b-instruct-awq','standard','USD',0.123,0.266,0,0,'2026-12-29 00:00:00','https://developers.cloudflare.com/workers-ai/platform/pricing/','Published list price','text','per_1m_tokens','2026-12-29'),
  ('cloudflare:@cf/meta/llama-3-8b-instruct:standard:20261229','cloudflare','@cf/meta/llama-3-8b-instruct','standard','USD',0.282,0.827,0,0,'2026-12-29 00:00:00','https://developers.cloudflare.com/workers-ai/platform/pricing/','Published list price','text','per_1m_tokens','2026-12-29'),
  ('cloudflare:@cf/meta/llama-3-8b-instruct-awq:standard:20261229','cloudflare','@cf/meta/llama-3-8b-instruct-awq','standard','USD',0.123,0.266,0,0,'2026-12-29 00:00:00','https://developers.cloudflare.com/workers-ai/platform/pricing/','Published list price','text','per_1m_tokens','2026-12-29'),
  ('cloudflare:@cf/meta/llama-2-7b-chat-fp16:standard:20261229','cloudflare','@cf/meta/llama-2-7b-chat-fp16','standard','USD',0.556,6.667,0,0,'2026-12-29 00:00:00','https://developers.cloudflare.com/workers-ai/platform/pricing/','Published list price','text','per_1m_tokens','2026-12-29'),
  ('cloudflare:@cf/meta/llama-guard-3-8b:standard:20261229','cloudflare','@cf/meta/llama-guard-3-8b','standard','USD',0.484,0.03,0,0,'2026-12-29 00:00:00','https://developers.cloudflare.com/workers-ai/platform/pricing/','Published list price','text','per_1m_tokens','2026-12-29'),
  ('cloudflare:@cf/google/gemma-3-12b-it:standard:20261229','cloudflare','@cf/google/gemma-3-12b-it','standard','USD',0.345,0.556,0,0,'2026-12-29 00:00:00','https://developers.cloudflare.com/workers-ai/platform/pricing/','Published list price','text','per_1m_tokens','2026-12-29'),
  ('cloudflare:@cf/qwen/qwq-32b:standard:20261229','cloudflare','@cf/qwen/qwq-32b','standard','USD',0.66,1,0,0,'2026-12-29 00:00:00','https://developers.cloudflare.com/workers-ai/platform/pricing/','Published list price','text','per_1m_tokens','2026-12-29'),
  ('cloudflare:@cf/qwen/qwen3-30b-a3b-fp8:standard:20261229','cloudflare','@cf/qwen/qwen3-30b-a3b-fp8','standard','USD',0.051,0.335,0,0,'2026-12-29 00:00:00','https://developers.cloudflare.com/workers-ai/platform/pricing/','Published list price','text','per_1m_tokens','2026-12-29'),
  ('cloudflare:@cf/openai/gpt-oss-20b:standard:20261229','cloudflare','@cf/openai/gpt-oss-20b','standard','USD',0.2,0.3,0,0,'2026-12-29 00:00:00','https://developers.cloudflare.com/workers-ai/platform/pricing/','Published list price','text','per_1m_tokens','2026-12-29'),
  ('cloudflare:@cf/aisingapore/gemma-sea-lion-v4-27b-it:standard:20261229','cloudflare','@cf/aisingapore/gemma-sea-lion-v4-27b-it','standard','USD',0.351,0.555,0,0,'2026-12-29 00:00:00','https://developers.cloudflare.com/workers-ai/platform/pricing/','Published list price','text','per_1m_tokens','2026-12-29'),
  ('cloudflare:@cf/ibm-granite/granite-4.0-h-micro:standard:20261229','cloudflare','@cf/ibm-granite/granite-4.0-h-micro','standard','USD',0.017,0.112,0,0,'2026-12-29 00:00:00','https://developers.cloudflare.com/workers-ai/platform/pricing/','Published list price','text','per_1m_tokens','2026-12-29'),
  ('cloudflare:@cf/zai-org/glm-4.7-flash:standard:20261229','cloudflare','@cf/zai-org/glm-4.7-flash','standard','USD',0.06,0.4,0,0,'2026-12-29 00:00:00','https://developers.cloudflare.com/workers-ai/platform/pricing/','Published list price','text','per_1m_tokens','2026-12-29'),
  ('cloudflare:@cf/zai-org/glm-5.2:standard:20261229','cloudflare','@cf/zai-org/glm-5.2','standard','USD',1.4,4.4,0.26,1,'2026-12-29 00:00:00','https://developers.cloudflare.com/workers-ai/platform/pricing/','Published list price','text','per_1m_tokens','2026-12-29'),
  ('cloudflare:@cf/zai-org/glm-5.3-flash:standard:20261229','cloudflare','@cf/zai-org/glm-5.3-flash','standard','USD',0.15,0.5,0.03,1,'2026-12-29 00:00:00','https://developers.cloudflare.com/workers-ai/platform/pricing/','Published list price','text','per_1m_tokens','2026-12-29'),
  ('cloudflare:@cf/nvidia/nemotron-3-120b-a12b:standard:20261229','cloudflare','@cf/nvidia/nemotron-3-120b-a12b','standard','USD',0.5,1.5,0,0,'2026-12-29 00:00:00','https://developers.cloudflare.com/workers-ai/platform/pricing/','Published list price','text','per_1m_tokens','2026-12-29'),
  ('cloudflare:@cf/moonshotai/kimi-k2.5:standard:20261229','cloudflare','@cf/moonshotai/kimi-k2.5','standard','USD',0.6,3,0.1,1,'2026-12-29 00:00:00','https://developers.cloudflare.com/workers-ai/platform/pricing/','Published list price','text','per_1m_tokens','2026-12-29'),
  ('cloudflare:@cf/moonshotai/kimi-k2.6:standard:20261229','cloudflare','@cf/moonshotai/kimi-k2.6','standard','USD',0.95,4,0.16,1,'2026-12-29 00:00:00','https://developers.cloudflare.com/workers-ai/platform/pricing/','Published list price','text','per_1m_tokens','2026-12-29'),
  ('cloudflare:@cf/google/gemma-4-26b-a4b-it:standard:20261229','cloudflare','@cf/google/gemma-4-26b-a4b-it','standard','USD',0.1,0.3,0,0,'2026-12-29 00:00:00','https://developers.cloudflare.com/workers-ai/platform/pricing/','Published list price','text','per_1m_tokens','2026-12-29'),
  ('cloudflare:@cf/daily-co/phonellm-mini-alpha-2:standard:20261229','cloudflare','@cf/daily-co/phonellm-mini-alpha-2','standard','USD',0.06,0.24,0,0,'2026-12-29 00:00:00','https://developers.cloudflare.com/workers-ai/platform/pricing/','Published list price','text','per_1m_tokens','2026-12-29'),
  ('cloudflare:@cf/thinkingmachines/inkling-2-small:standard:20261229','cloudflare','@cf/thinkingmachines/inkling-2-small','standard','USD',0.3,1,0.1,1,'2026-12-29 00:00:00','https://developers.cloudflare.com/workers-ai/platform/pricing/','Published list price','text','per_1m_tokens','2026-12-29')
ON CONFLICT(provider,model_key,pricing_kind,effective_from) DO NOTHING;

UPDATE agentsam_model_catalog SET context_window=1048576, max_output_tokens=65536, updated_at=unixepoch()
 WHERE provider='google' AND model_key IN ('gemini-4-carbon','gemini-4-neon','gemini-4-hydrogen','gemini-helium');
UPDATE agentsam_model_catalog SET context_window=500000, updated_at=unixepoch()
 WHERE provider='xai' AND model_key IN ('grok-4.7','grok-4.6','grok-4.5');
UPDATE agentsam_model_catalog SET context_window=1000000, updated_at=unixepoch()
 WHERE provider='xai' AND model_key='grok-4.3';

INSERT OR IGNORE INTO d1_migrations (name) VALUES ('1502_model_pricing_effective_dates.sql');
