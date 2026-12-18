-- agentsam-engine: d1
-- OpenAI GPT-6.3 Astra; source verified 2026-12-18.
-- Preserve existing model rows, routing policy, and historical prices.
INSERT INTO agentsam_model_catalog (
  id, model_key, display_name, provider, api_platform, tier,
  context_window, max_output_tokens, effort_default, effort_param, effort_levels_json,
  supports_tools, supports_vision, supports_streaming, supports_json_mode,
  supports_reasoning, supports_code_execution, supports_effort_scaling,
  thinking_policy, routing_lane, web_tool_mode, supports_containers,
  container_execution_mode, supports_apply_patch, supports_hosted_shell,
  is_active, show_in_picker, metadata_json
) VALUES (
  'gpt-6.3-astra','gpt-6.3-astra','GPT-6.3 Astra','openai','openai_responses','heavy',
  1050000,128000,NULL,'reasoning_effort','["low","medium","high","xhigh","max"]',
  1,1,1,1,1,1,1,'required','reasoning','standard_metered_tokens',1,
  'hosted_shell',1,1,1,1,'{"source":"openai_official_docs","verified_at":"2026-12-18","docs_url":"https://developers.openai.com/api/docs/models/gpt-6.3-astra","pricing_url":"https://developers.openai.com/api/docs/pricing","release_stage":"ga","lifecycle_status":"active","model_family":"gpt-6.3","max_input_tokens":922000,"input_modalities":["text","image","audio"],"output_modalities":["text"],"default_snapshot":"gpt-6.3-astra","knowledge_cutoff":"2026-05-18","endpoints":["v1/responses","v1/chat/completions","v1/batch"],"features":["streaming","structured_outputs","function_calling","file_search","image_input","audio_input","web_search","prompt_caching","persistent_reasoning"],"tools":["web_search","file_search","image_generation","code_interpreter","hosted_shell","apply_patch","skills","computer_use","mcp","video_understanding","tool_search"],"rate_limits":{"published_standard_tiers":{"build":{"rpm":5000,"tpm":1000000},"launch":{"rpm":10000,"tpm":4000000},"grow":{"rpm":15000,"tpm":40000000}},"account_project_tier":"unknown","account_project_limits":"inherited_from_organization"}}'
) ON CONFLICT(model_key) DO NOTHING;

INSERT INTO agentsam_model_pricing (
  id, provider, model_key, pricing_kind, currency,
  input_rate_per_mtok, output_rate_per_mtok, cache_read_rate_per_mtok,
  batch_input_rate_per_mtok, batch_output_rate_per_mtok,
  fast_mode_input_rate_per_mtok, fast_mode_output_rate_per_mtok,
  supports_prompt_cache, supports_batch, supports_fast_mode,
  effective_from, source_url, source_label, notes, api_family,
  long_ctx_threshold_tokens, long_ctx_input_rate_per_mtok, long_ctx_output_rate_per_mtok,
  pricing_version, pricing_source, modality, billing_unit, billing_granularity,
  rate_card_json, source_verified_at
) VALUES (
  'openai_gpt_6_3_astra_standard_20261218','openai','gpt-6.3-astra','standard','USD',
  8,40,0.4,4,20,16,80,1,1,1,
  '2026-12-18 00:00:00','https://developers.openai.com/api/docs/pricing',
  'OpenAI API pricing','Official text-token rates; long-context pricing applies to the full request above 272000 input tokens. Ultrafast is unsupported.','responses',
  272000,16,60,'2026-12-18','openai_official','text','per_1m_tokens','per_1m_tokens',
  '{"source":"https://developers.openai.com/api/docs/pricing","verified_at":"2026-12-18","unit":"USD_per_1M_tokens","modality":"text","context_threshold_tokens":272000,"standard":{"short":{"input":8,"output":40,"cached_input":0.4,"cache_write_30m":10,"cache_write_12h":20},"long":{"input":16,"output":60,"cached_input":0.8,"cache_write_30m":20,"cache_write_12h":40}},"batch":{"short":{"input":4,"output":20,"cached_input":0.2,"cache_write_30m":5,"cache_write_12h":10},"long":{"input":8,"output":30,"cached_input":0.4,"cache_write_30m":10,"cache_write_12h":20}},"flex":null,"fast":{"short":{"input":16,"output":80,"cached_input":0.8,"cache_write_30m":20,"cache_write_12h":40},"long":{"input":32,"output":120,"cached_input":1.6,"cache_write_30m":40,"cache_write_12h":80}},"ultrafast":null}','2026-12-18'
) ON CONFLICT(provider, model_key, pricing_kind, effective_from) DO NOTHING;

INSERT OR IGNORE INTO d1_migrations (name) VALUES ('1486_openai_gpt_6_3_astra.sql');
