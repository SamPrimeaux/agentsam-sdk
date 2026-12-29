-- agentsam-engine: d1
-- agentsam_model_pricing is the price authority for spend limits.
-- Fills missing providers and models from their published price pages (date read: source_verified_at)
-- and repairs rows whose dates or columns disagreed with their own verified rate card.
INSERT INTO agentsam_model_pricing (
  id, provider, model_key, pricing_kind, currency, input_rate_per_mtok, output_rate_per_mtok,
  cache_read_rate_per_mtok, cache_write_5m_rate_per_mtok, cache_write_1h_rate_per_mtok, supports_prompt_cache,
  effective_from, effective_to, source_url, source_label, notes,
  long_ctx_threshold_tokens, long_ctx_input_rate_per_mtok, long_ctx_output_rate_per_mtok,
  modality, billing_unit, source_verified_at
) VALUES
  ('anthropic:claude-fable-5-2:standard:20261228','anthropic','claude-fable-5-2','standard','USD',8,40,0.2,10,16,1,'2026-12-28 00:00:00',NULL,'https://platform.claude.com/docs/en/about-claude/pricing','Published list price',NULL,NULL,NULL,NULL,'text','per_1m_tokens','2026-12-28'),
  ('anthropic:claude-fable-5-1:standard:20261228','anthropic','claude-fable-5-1','standard','USD',10,50,0.25,12.5,20,1,'2026-12-28 00:00:00',NULL,'https://platform.claude.com/docs/en/about-claude/pricing','Published list price',NULL,NULL,NULL,NULL,'text','per_1m_tokens','2026-12-28'),
  ('anthropic:claude-mythos-5-2:standard:20261228','anthropic','claude-mythos-5-2','standard','USD',8,40,0.2,10,16,1,'2026-12-28 00:00:00',NULL,'https://platform.claude.com/docs/en/about-claude/pricing','Published list price',NULL,NULL,NULL,NULL,'text','per_1m_tokens','2026-12-28'),
  ('anthropic:claude-mythos-5-1:standard:20261228','anthropic','claude-mythos-5-1','standard','USD',10,50,0.25,12.5,20,1,'2026-12-28 00:00:00',NULL,'https://platform.claude.com/docs/en/about-claude/pricing','Published list price',NULL,NULL,NULL,NULL,'text','per_1m_tokens','2026-12-28'),
  ('anthropic:claude-mythos-5:standard:20261228','anthropic','claude-mythos-5','standard','USD',10,50,1,12.5,20,1,'2026-12-28 00:00:00',NULL,'https://platform.claude.com/docs/en/about-claude/pricing','Published list price',NULL,NULL,NULL,NULL,'text','per_1m_tokens','2026-12-28'),
  ('anthropic:claude-opus-5-6:standard:20261228','anthropic','claude-opus-5-6','standard','USD',4,20,0.2,5,8,1,'2026-12-28 00:00:00',NULL,'https://platform.claude.com/docs/en/about-claude/pricing','Published list price',NULL,NULL,NULL,NULL,'text','per_1m_tokens','2026-12-28'),
  ('anthropic:claude-opus-5-5:standard:20261228','anthropic','claude-opus-5-5','standard','USD',4,20,0.2,5,8,1,'2026-12-28 00:00:00',NULL,'https://platform.claude.com/docs/en/about-claude/pricing','Published list price',NULL,NULL,NULL,NULL,'text','per_1m_tokens','2026-12-28'),
  ('anthropic:claude-opus-5:standard:20261228','anthropic','claude-opus-5','standard','USD',5,25,0.5,6.25,10,1,'2026-12-28 00:00:00',NULL,'https://platform.claude.com/docs/en/about-claude/pricing','Published list price',NULL,NULL,NULL,NULL,'text','per_1m_tokens','2026-12-28'),
  ('anthropic:claude-opus-4-7:standard:20261228','anthropic','claude-opus-4-7','standard','USD',5,25,0.5,6.25,10,1,'2026-12-28 00:00:00',NULL,'https://platform.claude.com/docs/en/about-claude/pricing','Published list price',NULL,NULL,NULL,NULL,'text','per_1m_tokens','2026-12-28'),
  ('anthropic:claude-opus-4-6:standard:20261228','anthropic','claude-opus-4-6','standard','USD',5,25,0.5,6.25,10,1,'2026-12-28 00:00:00',NULL,'https://platform.claude.com/docs/en/about-claude/pricing','Published list price',NULL,NULL,NULL,NULL,'text','per_1m_tokens','2026-12-28'),
  ('anthropic:claude-opus-4-5:standard:20261228','anthropic','claude-opus-4-5','standard','USD',5,25,0.5,6.25,10,1,'2026-12-28 00:00:00',NULL,'https://platform.claude.com/docs/en/about-claude/pricing','Published list price',NULL,NULL,NULL,NULL,'text','per_1m_tokens','2026-12-28'),
  ('anthropic:claude-opus-4-1:standard:20261228','anthropic','claude-opus-4-1','standard','USD',15,75,1.5,18.75,30,1,'2026-12-28 00:00:00',NULL,'https://platform.claude.com/docs/en/about-claude/pricing','Published list price',NULL,NULL,NULL,NULL,'text','per_1m_tokens','2026-12-28'),
  ('anthropic:claude-opus-4:standard:20261228','anthropic','claude-opus-4','standard','USD',15,75,1.5,18.75,30,1,'2026-12-28 00:00:00',NULL,'https://platform.claude.com/docs/en/about-claude/pricing','Published list price',NULL,NULL,NULL,NULL,'text','per_1m_tokens','2026-12-28'),
  ('anthropic:claude-sonnet-5-6:standard:20261228','anthropic','claude-sonnet-5-6','standard','USD',2,10,0.1,2.5,4,1,'2026-12-28 00:00:00',NULL,'https://platform.claude.com/docs/en/about-claude/pricing','Published list price',NULL,NULL,NULL,NULL,'text','per_1m_tokens','2026-12-28'),
  ('anthropic:claude-sonnet-5-5:standard:20261228','anthropic','claude-sonnet-5-5','standard','USD',2,10,0.1,2.5,4,1,'2026-12-28 00:00:00',NULL,'https://platform.claude.com/docs/en/about-claude/pricing','Published list price',NULL,NULL,NULL,NULL,'text','per_1m_tokens','2026-12-28'),
  ('anthropic:claude-sonnet-4-5:standard:20261228','anthropic','claude-sonnet-4-5','standard','USD',3,15,0.3,3.75,6,1,'2026-12-28 00:00:00',NULL,'https://platform.claude.com/docs/en/about-claude/pricing','Published list price',NULL,NULL,NULL,NULL,'text','per_1m_tokens','2026-12-28'),
  ('anthropic:claude-sonnet-4:standard:20261228','anthropic','claude-sonnet-4','standard','USD',3,15,0.3,3.75,6,1,'2026-12-28 00:00:00',NULL,'https://platform.claude.com/docs/en/about-claude/pricing','Published list price',NULL,NULL,NULL,NULL,'text','per_1m_tokens','2026-12-28'),
  ('anthropic:claude-haiku-5-5:standard:20261228','anthropic','claude-haiku-5-5','standard','USD',0.1,0.5,0.01,0.125,0.2,1,'2026-12-28 00:00:00',NULL,'https://platform.claude.com/docs/en/about-claude/pricing','Published list price',NULL,100000,0.5,2.5,'text','per_1m_tokens','2026-12-28'),
  ('google:gemini-3.1-flash-lite:standard:20261228','google','gemini-3.1-flash-lite','standard','USD',0.5,1.5,0.05,0,0,1,'2026-12-28 00:00:00',NULL,'https://ai.google.dev/gemini-api/docs/pricing','Published list price','Input and cache carry the audio rate, the highest input rate on the card.',NULL,NULL,NULL,'text','per_1m_tokens','2026-12-28'),
  ('google:gemini-3.1-pro-preview:standard:20261228','google','gemini-3.1-pro-preview','standard','USD',2,12,0.2,0,0,1,'2026-12-28 00:00:00',NULL,'https://ai.google.dev/gemini-api/docs/pricing','Published list price',NULL,200000,4,18,'text','per_1m_tokens','2026-12-28'),
  ('google:gemini-3-flash-preview:standard:20261228','google','gemini-3-flash-preview','standard','USD',1,3,0.1,0,0,1,'2026-12-28 00:00:00',NULL,'https://ai.google.dev/gemini-api/docs/pricing','Published list price','Input and cache carry the audio rate, the highest input rate on the card.',NULL,NULL,NULL,'text','per_1m_tokens','2026-12-28'),
  ('xai:grok-4.7:standard:20261228','xai','grok-4.7','standard','USD',2,6,0.5,0,0,1,'2026-12-28 00:00:00',NULL,'https://docs.x.ai/developers/pricing','Published list price',NULL,199999,4,12,'text','per_1m_tokens','2026-12-28'),
  ('xai:grok-4.6:standard:20261228','xai','grok-4.6','standard','USD',2,6,0.5,0,0,1,'2026-12-28 00:00:00',NULL,'https://docs.x.ai/developers/pricing','Published list price',NULL,199999,4,12,'text','per_1m_tokens','2026-12-28'),
  ('xai:grok-4.5:standard:20261228','xai','grok-4.5','standard','USD',2,6,0.3,0,0,1,'2026-12-28 00:00:00',NULL,'https://docs.x.ai/developers/pricing','Published list price',NULL,199999,4,12,'text','per_1m_tokens','2026-12-28'),
  ('xai:grok-4.3:standard:20261228','xai','grok-4.3','standard','USD',1.25,2.5,0.2,0,0,1,'2026-12-28 00:00:00',NULL,'https://docs.x.ai/developers/pricing','Published list price',NULL,199999,2.5,5,'text','per_1m_tokens','2026-12-28'),
  ('xai:grok-4.20-multi-agent-0309:standard:20261228','xai','grok-4.20-multi-agent-0309','standard','USD',1.25,2.5,0.2,0,0,1,'2026-12-28 00:00:00',NULL,'https://docs.x.ai/developers/pricing','Published list price',NULL,199999,2.5,5,'text','per_1m_tokens','2026-12-28'),
  ('xai:grok-4.20-0309-reasoning:standard:20261228','xai','grok-4.20-0309-reasoning','standard','USD',1.25,2.5,0.2,0,0,1,'2026-12-28 00:00:00',NULL,'https://docs.x.ai/developers/pricing','Published list price',NULL,199999,2.5,5,'text','per_1m_tokens','2026-12-28'),
  ('xai:grok-4.20-0309-non-reasoning:standard:20261228','xai','grok-4.20-0309-non-reasoning','standard','USD',1.25,2.5,0.2,0,0,1,'2026-12-28 00:00:00',NULL,'https://docs.x.ai/developers/pricing','Published list price',NULL,199999,2.5,5,'text','per_1m_tokens','2026-12-28'),
  ('meta:muse-wonder-1.0:standard:20261228','meta','muse-wonder-1.0','standard','USD',4,20,0.2,0,0,1,'2026-12-28 00:00:00',NULL,'https://dev.meta.ai/docs/pricing-rate-limits','Published list price',NULL,NULL,NULL,NULL,'text','per_1m_tokens','2026-12-22'),
  ('meta:muse-spark-1.3:standard:20261228','meta','muse-spark-1.3','standard','USD',1.25,4.25,0.15,0,0,1,'2026-12-28 00:00:00',NULL,'https://dev.meta.ai/docs/pricing-rate-limits','Published list price',NULL,NULL,NULL,NULL,'text','per_1m_tokens','2026-12-22'),
  ('meta:muse-spark-1.2:standard:20261228','meta','muse-spark-1.2','standard','USD',1.25,4.25,0.15,0,0,1,'2026-12-28 00:00:00',NULL,'https://dev.meta.ai/docs/pricing-rate-limits','Published list price',NULL,NULL,NULL,NULL,'text','per_1m_tokens','2026-12-22'),
  ('meta:muse-spark-1.1:standard:20261228','meta','muse-spark-1.1','standard','USD',1.25,4.25,0.15,0,0,1,'2026-12-28 00:00:00',NULL,'https://dev.meta.ai/docs/pricing-rate-limits','Published list price',NULL,NULL,NULL,NULL,'text','per_1m_tokens','2026-12-22'),
  ('meta:muse-ember-1.1:standard:20261228','meta','muse-ember-1.1','standard','USD',0.07,0.35,0.002,0,0,1,'2026-12-28 00:00:00',NULL,'https://dev.meta.ai/docs/pricing-rate-limits','Published list price',NULL,NULL,NULL,NULL,'text','per_1m_tokens','2026-12-22'),
  ('meta:muse-ember-1.0:standard:20261228','meta','muse-ember-1.0','standard','USD',0.1,0.5,0.004,0,0,1,'2026-12-28 00:00:00',NULL,'https://dev.meta.ai/docs/pricing-rate-limits','Published list price',NULL,200000,0.3,1.5,'text','per_1m_tokens','2026-12-22'),
  ('cloudflare:@cf/zai-org/glm-5.3:standard:20261228','cloudflare','@cf/zai-org/glm-5.3','standard','USD',1.4,4.4,0.26,0,0,1,'2026-12-28 00:00:00',NULL,'https://developers.cloudflare.com/workers-ai/platform/pricing/','Published list price',NULL,NULL,NULL,NULL,'text','per_1m_tokens','2026-12-14'),
  ('cloudflare:@cf/deepseek-ai/deepseek-v4-pro-0813:standard:20261228','cloudflare','@cf/deepseek-ai/deepseek-v4-pro-0813','standard','USD',1.32,3.96,0.044,0,0,1,'2026-12-28 00:00:00',NULL,'https://developers.cloudflare.com/workers-ai/platform/pricing/','Published list price',NULL,NULL,NULL,NULL,'text','per_1m_tokens','2026-12-14'),
  ('cloudflare:@cf/deepseek-ai/deepseek-v4-flash-0731:standard:20261228','cloudflare','@cf/deepseek-ai/deepseek-v4-flash-0731','standard','USD',0.44,1.32,0.014,0,0,1,'2026-12-28 00:00:00',NULL,'https://developers.cloudflare.com/workers-ai/platform/pricing/','Published list price',NULL,NULL,NULL,NULL,'text','per_1m_tokens','2026-12-14'),
  ('cloudflare:@cf/qwen/qwen3.8-27b:standard:20261228','cloudflare','@cf/qwen/qwen3.8-27b','standard','USD',0.45,3.2,0,0,0,0,'2026-12-28 00:00:00',NULL,'https://developers.cloudflare.com/workers-ai/platform/pricing/','Published list price',NULL,NULL,NULL,NULL,'text','per_1m_tokens','2026-12-14'),
  ('google:gemini-3.6-flash:standard:20261228','google','gemini-3.6-flash','standard','USD',0.75,3.75,0.075,0,0,1,'2026-12-28 00:00:00','2027-01-01 00:00:00','https://ai.google.dev/gemini-api/docs/pricing','Published list price',NULL,NULL,NULL,NULL,'text','per_1m_tokens','2026-12-28'),
  ('google:gemini-3.6-flash:standard:20270101','google','gemini-3.6-flash','standard','USD',1.5,7.5,0.15,0,0,1,'2027-01-01 00:00:00',NULL,'https://ai.google.dev/gemini-api/docs/pricing','Published list price',NULL,NULL,NULL,NULL,'text','per_1m_tokens','2026-12-28')
ON CONFLICT(provider, model_key, pricing_kind, effective_from) DO NOTHING;

-- Superseded by the two dated 3.6 Flash rows above.
UPDATE agentsam_model_pricing SET effective_to='2026-12-28 00:00:00', updated_at=CURRENT_TIMESTAMP
 WHERE id='google:gemini-3.6-flash:standard' AND effective_to IS NULL;
-- Sonnet 5 stayed at its lower price; the September increase is not on the published card.
UPDATE agentsam_model_pricing SET input_rate_per_mtok=2, output_rate_per_mtok=10, cache_read_rate_per_mtok=0.2,
   cache_write_5m_rate_per_mtok=2.5, cache_write_1h_rate_per_mtok=4, source_verified_at='2026-12-28', updated_at=CURRENT_TIMESTAMP
 WHERE id='anthropic:claude-sonnet-5:standard';
UPDATE agentsam_model_pricing SET cache_read_rate_per_mtok=0.03, source_verified_at='2026-12-28', updated_at=CURRENT_TIMESTAMP
 WHERE id='google:gemini-3.5-flash-lite:standard';
UPDATE agentsam_model_pricing SET is_active=1, effective_to=NULL, input_rate_per_mtok=0.3, cache_read_rate_per_mtok=0.03,
   notes='Input and cache carry the audio rate, the highest input rate on the card.', source_verified_at='2026-12-28', updated_at=CURRENT_TIMESTAMP
 WHERE id='google_gemini:gemini-2.5-flash-lite:standard';
-- Gemini 4 bills cache writes at 1.25x input from 2027-01-12.
UPDATE agentsam_model_pricing SET cache_write_5m_rate_per_mtok=input_rate_per_mtok*1.25, updated_at=CURRENT_TIMESTAMP
 WHERE provider='google' AND model_key IN ('gemini-4-carbon','gemini-4-neon','gemini-4-hydrogen','gemini-helium') AND cache_write_5m_rate_per_mtok=0;
-- OpenAI cache writes were recorded only inside rate_card_json.
UPDATE agentsam_model_pricing SET updated_at=CURRENT_TIMESTAMP,
   cache_write_5m_rate_per_mtok=COALESCE(json_extract(rate_card_json,'$.standard.short.cache_write_30m'),json_extract(rate_card_json,'$.standard.short.cache_write'))
 WHERE provider='openai' AND pricing_kind='standard' AND cache_write_5m_rate_per_mtok=0
   AND COALESCE(json_extract(rate_card_json,'$.standard.short.cache_write_30m'),json_extract(rate_card_json,'$.standard.short.cache_write')) IS NOT NULL;
-- Fast mode rates were recorded only inside rate_card_json.
UPDATE agentsam_model_pricing SET supports_fast_mode=1, updated_at=CURRENT_TIMESTAMP,
   fast_mode_input_rate_per_mtok=COALESCE(json_extract(rate_card_json,'$.fast.short.input'),json_extract(rate_card_json,'$.fast.input')),
   fast_mode_output_rate_per_mtok=COALESCE(json_extract(rate_card_json,'$.fast.short.output'),json_extract(rate_card_json,'$.fast.output'))
 WHERE provider='openai' AND pricing_kind='standard' AND fast_mode_input_rate_per_mtok IS NULL
   AND COALESCE(json_extract(rate_card_json,'$.fast.short.input'),json_extract(rate_card_json,'$.fast.input')) IS NOT NULL;
-- These were re-verified on 2026-12-18 but still carried a 2026-12-05 end date.
UPDATE agentsam_model_pricing SET effective_to=NULL, updated_at=CURRENT_TIMESTAMP
 WHERE provider='openai' AND pricing_kind='standard' AND model_key IN ('gpt-5.6-luna','gpt-5.6-terra','gpt-5.6-sol','gpt-6-astra')
   AND is_active=1 AND effective_to='2026-12-05 00:00:00';

INSERT OR IGNORE INTO d1_migrations (name) VALUES ('1501_model_pricing_authority.sql');
