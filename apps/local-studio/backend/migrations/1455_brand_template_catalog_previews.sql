-- agentsam-engine: d1

-- Attach the reviewed Brand Development covers to the existing catalog rows.

-- Reuse each row's registered R2 storage authority; no new binding or loader.

UPDATE studio_templates
SET preview_r2_key = 'templates/creative/design-canvas/documents/brand-development/vision-statement/v1/cover.svg',
    preview_storage_provider = payload_storage_provider,
    preview_storage_account_id = payload_storage_account_id,
    preview_storage_bucket = payload_storage_bucket,
    preview_storage_access_mode = payload_storage_access_mode,
    preview_storage_binding_name = payload_storage_binding_name,
    preview_storage_installation_id = payload_storage_installation_id,
    updated_at = unixepoch()
WHERE id = 'tpl_bd_vision_statement_v1' AND owner_account_id IS NULL AND status = 'active'
  AND payload_r2_key = 'templates/creative/design-canvas/documents/brand-development/vision-statement/v1/document.json' AND preview_r2_key IS NULL;

UPDATE studio_templates
SET preview_r2_key = 'templates/creative/design-canvas/documents/brand-development/mission-statement/v1/cover.svg',
    preview_storage_provider = payload_storage_provider,
    preview_storage_account_id = payload_storage_account_id,
    preview_storage_bucket = payload_storage_bucket,
    preview_storage_access_mode = payload_storage_access_mode,
    preview_storage_binding_name = payload_storage_binding_name,
    preview_storage_installation_id = payload_storage_installation_id,
    updated_at = unixepoch()
WHERE id = 'tpl_bd_mission_statement_v1' AND owner_account_id IS NULL AND status = 'active'
  AND payload_r2_key = 'templates/creative/design-canvas/documents/brand-development/mission-statement/v1/document.json' AND preview_r2_key IS NULL;

UPDATE studio_templates
SET preview_r2_key = 'templates/creative/design-canvas/documents/brand-development/brand-strategy/v1/cover.svg',
    preview_storage_provider = payload_storage_provider,
    preview_storage_account_id = payload_storage_account_id,
    preview_storage_bucket = payload_storage_bucket,
    preview_storage_access_mode = payload_storage_access_mode,
    preview_storage_binding_name = payload_storage_binding_name,
    preview_storage_installation_id = payload_storage_installation_id,
    updated_at = unixepoch()
WHERE id = 'tpl_bd_brand_strategy_v1' AND owner_account_id IS NULL AND status = 'active'
  AND payload_r2_key = 'templates/creative/design-canvas/documents/brand-development/brand-strategy/v1/document.json' AND preview_r2_key IS NULL;

UPDATE studio_templates
SET preview_r2_key = 'templates/creative/design-canvas/documents/brand-development/brand-positioning/v1/cover.svg',
    preview_storage_provider = payload_storage_provider,
    preview_storage_account_id = payload_storage_account_id,
    preview_storage_bucket = payload_storage_bucket,
    preview_storage_access_mode = payload_storage_access_mode,
    preview_storage_binding_name = payload_storage_binding_name,
    preview_storage_installation_id = payload_storage_installation_id,
    updated_at = unixepoch()
WHERE id = 'tpl_bd_brand_positioning_v1' AND owner_account_id IS NULL AND status = 'active'
  AND payload_r2_key = 'templates/creative/design-canvas/documents/brand-development/brand-positioning/v1/document.json' AND preview_r2_key IS NULL;

UPDATE studio_templates
SET preview_r2_key = 'templates/creative/design-canvas/documents/brand-development/brand-story/v1/cover.svg',
    preview_storage_provider = payload_storage_provider,
    preview_storage_account_id = payload_storage_account_id,
    preview_storage_bucket = payload_storage_bucket,
    preview_storage_access_mode = payload_storage_access_mode,
    preview_storage_binding_name = payload_storage_binding_name,
    preview_storage_installation_id = payload_storage_installation_id,
    updated_at = unixepoch()
WHERE id = 'tpl_bd_brand_story_v1' AND owner_account_id IS NULL AND status = 'active'
  AND payload_r2_key = 'templates/creative/design-canvas/documents/brand-development/brand-story/v1/document.json' AND preview_r2_key IS NULL;

UPDATE studio_templates
SET preview_r2_key = 'templates/creative/design-canvas/documents/brand-development/brand-messaging/v1/cover.svg',
    preview_storage_provider = payload_storage_provider,
    preview_storage_account_id = payload_storage_account_id,
    preview_storage_bucket = payload_storage_bucket,
    preview_storage_access_mode = payload_storage_access_mode,
    preview_storage_binding_name = payload_storage_binding_name,
    preview_storage_installation_id = payload_storage_installation_id,
    updated_at = unixepoch()
WHERE id = 'tpl_bd_brand_messaging_v1' AND owner_account_id IS NULL AND status = 'active'
  AND payload_r2_key = 'templates/creative/design-canvas/documents/brand-development/brand-messaging/v1/document.json' AND preview_r2_key IS NULL;

UPDATE studio_templates
SET preview_r2_key = 'templates/creative/design-canvas/documents/brand-development/creative-direction/v1/cover.svg',
    preview_storage_provider = payload_storage_provider,
    preview_storage_account_id = payload_storage_account_id,
    preview_storage_bucket = payload_storage_bucket,
    preview_storage_access_mode = payload_storage_access_mode,
    preview_storage_binding_name = payload_storage_binding_name,
    preview_storage_installation_id = payload_storage_installation_id,
    updated_at = unixepoch()
WHERE id = 'tpl_bd_creative_direction_v1' AND owner_account_id IS NULL AND status = 'active'
  AND payload_r2_key = 'templates/creative/design-canvas/documents/brand-development/creative-direction/v1/document.json' AND preview_r2_key IS NULL;

UPDATE studio_templates
SET preview_r2_key = 'templates/creative/design-canvas/documents/brand-development/marketing-plan/v1/cover.svg',
    preview_storage_provider = payload_storage_provider,
    preview_storage_account_id = payload_storage_account_id,
    preview_storage_bucket = payload_storage_bucket,
    preview_storage_access_mode = payload_storage_access_mode,
    preview_storage_binding_name = payload_storage_binding_name,
    preview_storage_installation_id = payload_storage_installation_id,
    updated_at = unixepoch()
WHERE id = 'tpl_bd_marketing_plan_v1' AND owner_account_id IS NULL AND status = 'active'
  AND payload_r2_key = 'templates/creative/design-canvas/documents/brand-development/marketing-plan/v1/document.json' AND preview_r2_key IS NULL;

UPDATE studio_templates
SET preview_r2_key = 'templates/creative/design-canvas/documents/brand-development/brand-guidelines/v1/cover.svg',
    preview_storage_provider = payload_storage_provider,
    preview_storage_account_id = payload_storage_account_id,
    preview_storage_bucket = payload_storage_bucket,
    preview_storage_access_mode = payload_storage_access_mode,
    preview_storage_binding_name = payload_storage_binding_name,
    preview_storage_installation_id = payload_storage_installation_id,
    updated_at = unixepoch()
WHERE id = 'tpl_bd_brand_guidelines_v1' AND owner_account_id IS NULL AND status = 'active'
  AND payload_r2_key = 'templates/creative/design-canvas/documents/brand-development/brand-guidelines/v1/document.json' AND preview_r2_key IS NULL;
