-- agentsam-engine: d1
-- Canonical model metadata and account-owned provider availability.
-- The existing agentsam_model_catalog remains intact for legacy run/tier FKs;
-- this normalized schema is the new inventory source and is safe to roll out additively.

CREATE TABLE IF NOT EXISTS agentsam_model_reference (
  model_key TEXT PRIMARY KEY NOT NULL CHECK(length(trim(model_key)) > 0),
  legacy_model_key TEXT UNIQUE,
  provider TEXT NOT NULL CHECK(length(trim(provider)) > 0),
  provider_model_id TEXT NOT NULL CHECK(length(trim(provider_model_id)) > 0),
  display_name TEXT NOT NULL,
  api_platform TEXT,
  model_kind TEXT NOT NULL DEFAULT 'unknown',
  context_window INTEGER CHECK(context_window IS NULL OR context_window >= 0),
  max_output_tokens INTEGER CHECK(max_output_tokens IS NULL OR max_output_tokens >= 0),
  capabilities_json TEXT NOT NULL DEFAULT '{}' CHECK(json_valid(capabilities_json)),
  metadata_json TEXT NOT NULL DEFAULT '{}' CHECK(json_valid(metadata_json)),
  source TEXT NOT NULL DEFAULT 'provider_api',
  source_url TEXT,
  is_active INTEGER NOT NULL DEFAULT 1 CHECK(is_active IN (0,1)),
  show_in_picker INTEGER NOT NULL DEFAULT 0 CHECK(show_in_picker IN (0,1)),
  created_at INTEGER NOT NULL DEFAULT (unixepoch()),
  updated_at INTEGER NOT NULL DEFAULT (unixepoch()),
  UNIQUE(provider, provider_model_id)
);

CREATE INDEX IF NOT EXISTS idx_model_reference_provider_active
  ON agentsam_model_reference(provider, is_active);
CREATE INDEX IF NOT EXISTS idx_model_reference_api_platform
  ON agentsam_model_reference(api_platform, is_active);

-- Backfill the 102 legacy records into a provider-qualified, compact reference.
-- Keep the original model key as legacy_model_key for joins and rollback.
WITH normalized AS (
  SELECT
    id,
    model_key AS legacy_model_key,
    CASE provider
      WHEN 'google' THEN 'gemini'
      WHEN 'workers_ai' THEN 'cloudflare'
      ELSE provider
    END AS canonical_provider,
    CASE
      WHEN provider = 'cursor' AND model_key LIKE 'cursor/%' THEN substr(model_key, 8)
      WHEN instr(model_key, ':') > 0
        AND substr(model_key, 1, instr(model_key, ':') - 1) = provider
        THEN substr(model_key, instr(model_key, ':') + 1)
      ELSE model_key
    END AS provider_model_id,
    display_name,
    api_platform,
    tier,
    context_window,
    max_output_tokens,
    effort_default,
    effort_param,
    effort_levels_json,
    supports_tools,
    supports_vision,
    supports_streaming,
    supports_json_mode,
    supports_reasoning,
    supports_code_execution,
    supports_compaction,
    supports_effort_scaling,
    thinking_policy,
    routing_lane,
    web_tool_mode,
    supports_containers,
    container_execution_mode,
    supports_adaptive_thinking,
    supports_apply_patch,
    supports_hosted_shell,
    supports_realtime,
    supports_programmatic_tool_calling,
    is_active,
    show_in_picker,
    created_at,
    updated_at
  FROM agentsam_model_catalog
)
INSERT OR IGNORE INTO agentsam_model_reference (
  model_key, legacy_model_key, provider, provider_model_id, display_name,
  api_platform, model_kind, context_window, max_output_tokens,
  capabilities_json, metadata_json, source, source_url,
  is_active, show_in_picker, created_at, updated_at
)
SELECT
  canonical_provider || ':' || provider_model_id,
  legacy_model_key,
  canonical_provider,
  provider_model_id,
  display_name,
  api_platform,
  CASE
    WHEN lower(COALESCE(api_platform, '')) LIKE '%embedding%' THEN 'embedding'
    WHEN lower(COALESCE(api_platform, '')) LIKE '%image%' THEN 'image'
    WHEN lower(COALESCE(api_platform, '')) LIKE '%realtime%' THEN 'realtime'
    ELSE 'language'
  END,
  context_window,
  max_output_tokens,
  json_object(
    'tools', supports_tools = 1,
    'vision', supports_vision = 1,
    'streaming', supports_streaming = 1,
    'json_mode', supports_json_mode = 1,
    'reasoning', supports_reasoning = 1,
    'code_execution', supports_code_execution = 1,
    'compaction', supports_compaction = 1,
    'effort_scaling', supports_effort_scaling = 1,
    'containers', supports_containers = 1,
    'container_execution_mode', container_execution_mode,
    'adaptive_thinking', supports_adaptive_thinking = 1,
    'apply_patch', supports_apply_patch = 1,
    'hosted_shell', supports_hosted_shell = 1,
    'realtime', supports_realtime = 1,
    'programmatic_tool_calling', supports_programmatic_tool_calling = 1
  ),
  json_object(
    'legacy_id', id,
    'legacy_tier', tier,
    'effort_default', effort_default,
    'effort_param', effort_param,
    'effort_levels', CASE WHEN json_valid(effort_levels_json) THEN json(effort_levels_json) ELSE json('[]') END,
    'thinking_policy', thinking_policy,
    'routing_lane', routing_lane,
    'web_tool_mode', web_tool_mode
  ),
  'legacy_catalog',
  NULL,
  is_active,
  show_in_picker,
  created_at,
  updated_at
FROM normalized;

-- D1 needs a unique parent key for the account + credential composite FK.
CREATE UNIQUE INDEX IF NOT EXISTS idx_user_secrets_account_credential_unique
  ON user_secrets(account_id, id);

CREATE TABLE IF NOT EXISTS agentsam_model_availability (
  id TEXT PRIMARY KEY DEFAULT ('mav_' || lower(hex(randomblob(8)))),
  account_id TEXT NOT NULL,
  credential_id TEXT NOT NULL,
  provider TEXT NOT NULL CHECK(length(trim(provider)) > 0),
  model_key TEXT NOT NULL REFERENCES agentsam_model_reference(model_key) ON DELETE CASCADE,
  availability_status TEXT NOT NULL DEFAULT 'available'
    CHECK(availability_status IN ('available','not_returned')),
  capabilities_json TEXT NOT NULL DEFAULT '{}' CHECK(json_valid(capabilities_json)),
  metadata_json TEXT NOT NULL DEFAULT '{}' CHECK(json_valid(metadata_json)),
  first_seen_at INTEGER NOT NULL DEFAULT (unixepoch()),
  last_seen_at INTEGER NOT NULL DEFAULT (unixepoch()),
  last_verified_at INTEGER NOT NULL DEFAULT (unixepoch()),
  created_at INTEGER NOT NULL DEFAULT (unixepoch()),
  updated_at INTEGER NOT NULL DEFAULT (unixepoch()),
  UNIQUE(account_id, credential_id, provider, model_key),
  FOREIGN KEY(account_id, credential_id)
    REFERENCES user_secrets(account_id, id) ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS idx_model_availability_account_provider
  ON agentsam_model_availability(account_id, provider, availability_status);
CREATE INDEX IF NOT EXISTS idx_model_availability_credential
  ON agentsam_model_availability(credential_id, provider, availability_status);
CREATE INDEX IF NOT EXISTS idx_model_availability_model
  ON agentsam_model_availability(model_key, availability_status);

CREATE TABLE IF NOT EXISTS agentsam_model_discovery_state (
  id TEXT PRIMARY KEY DEFAULT ('mds_' || lower(hex(randomblob(8)))),
  account_id TEXT NOT NULL,
  credential_id TEXT NOT NULL,
  provider TEXT NOT NULL CHECK(length(trim(provider)) > 0),
  status TEXT NOT NULL CHECK(status IN ('healthy','empty','auth_error','unreachable')),
  last_attempt_at INTEGER NOT NULL,
  last_success_at INTEGER,
  model_count INTEGER NOT NULL DEFAULT 0 CHECK(model_count >= 0),
  snapshot_hash TEXT,
  last_error_code TEXT,
  created_at INTEGER NOT NULL DEFAULT (unixepoch()),
  updated_at INTEGER NOT NULL DEFAULT (unixepoch()),
  UNIQUE(account_id, credential_id, provider),
  FOREIGN KEY(account_id, credential_id)
    REFERENCES user_secrets(account_id, id) ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS idx_model_discovery_account_provider
  ON agentsam_model_discovery_state(account_id, provider, status);

INSERT OR IGNORE INTO d1_migrations (name)
VALUES ('1417_model_inventory_v2.sql');
