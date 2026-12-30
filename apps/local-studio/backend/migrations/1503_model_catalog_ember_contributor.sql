-- agentsam-engine: d1
-- Sam approved 2026-12-29. Contributor Spark variants dead since 2026-12-16:
-- deactivate picker rows (history preserved, not deleted).
UPDATE agentsam_model_catalog
   SET is_active = 0, show_in_picker = 0, updated_at = unixepoch()
 WHERE provider = 'meta' AND model_key LIKE '%-contributor';

-- muse-ember-1.1 is the in-app default but had no catalog row (pricing row
-- exists in 1501: $0.07 input / $0.002 cached / $0.35 output per 1M).
INSERT INTO agentsam_model_catalog (
  id, model_key, display_name, provider, api_platform, tier,
  context_window, max_output_tokens,
  effort_default, effort_param, effort_levels_json,
  supports_tools, supports_vision, supports_streaming, supports_json_mode,
  supports_reasoning, supports_effort_scaling,
  thinking_policy, routing_lane, web_tool_mode,
  supports_realtime, supports_programmatic_tool_calling,
  is_active, show_in_picker
) VALUES
  ('muse-ember-1.1','muse-ember-1.1','Muse Ember 1.1','meta','meta_model_api','fast',
   1048576,524288,'max','effort','["minimal","low","medium","high","xhigh","max"]',
   1,1,1,1,1,1,'provider_reasoning_effort','reasoning','none',0,1,1,1)
ON CONFLICT(model_key) DO UPDATE SET
  display_name = excluded.display_name, provider = excluded.provider,
  api_platform = excluded.api_platform, tier = excluded.tier,
  context_window = excluded.context_window,
  max_output_tokens = excluded.max_output_tokens,
  is_active = 1, show_in_picker = 1, updated_at = unixepoch();

INSERT OR IGNORE INTO d1_migrations (name) VALUES ('1503_model_catalog_ember_contributor.sql');
