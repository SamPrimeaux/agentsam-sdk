-- Seed generators must inherit a valid physical storage target from the canonical
-- studio_templates catalog row, never infer it from auth_users or a bucket registry.
-- Repair rows written by earlier seed generation before that source-of-truth rule was applied.

UPDATE studio_templates
SET payload_storage_account_id = COALESCE(
      payload_storage_account_id,
      (SELECT source.payload_storage_account_id
         FROM studio_templates source
        WHERE source.id != studio_templates.id
          AND source.owner_account_id IS NULL
          AND source.payload_storage_provider = studio_templates.payload_storage_provider
          AND source.payload_storage_bucket = studio_templates.payload_storage_bucket
          AND source.payload_storage_access_mode = 'plugin_oauth'
          AND source.payload_storage_account_id IS NOT NULL
          AND source.payload_storage_installation_id IS NOT NULL
        ORDER BY source.sort_order, source.id LIMIT 1)
    ),
    payload_storage_installation_id = COALESCE(
      payload_storage_installation_id,
      (SELECT source.payload_storage_installation_id
         FROM studio_templates source
        WHERE source.id != studio_templates.id
          AND source.owner_account_id IS NULL
          AND source.payload_storage_provider = studio_templates.payload_storage_provider
          AND source.payload_storage_bucket = studio_templates.payload_storage_bucket
          AND source.payload_storage_access_mode = 'plugin_oauth'
          AND source.payload_storage_account_id IS NOT NULL
          AND source.payload_storage_installation_id IS NOT NULL
        ORDER BY source.sort_order, source.id LIMIT 1)
    )
WHERE payload_storage_access_mode = 'plugin_oauth'
  AND (payload_storage_account_id IS NULL OR payload_storage_installation_id IS NULL);

UPDATE studio_templates
SET preview_storage_account_id = COALESCE(
      preview_storage_account_id,
      (SELECT source.preview_storage_account_id
         FROM studio_templates source
        WHERE source.id != studio_templates.id
          AND source.owner_account_id IS NULL
          AND source.preview_storage_provider = studio_templates.preview_storage_provider
          AND source.preview_storage_bucket = studio_templates.preview_storage_bucket
          AND source.preview_storage_access_mode = 'plugin_oauth'
          AND source.preview_storage_account_id IS NOT NULL
          AND source.preview_storage_installation_id IS NOT NULL
        ORDER BY source.sort_order, source.id LIMIT 1)
    ),
    preview_storage_installation_id = COALESCE(
      preview_storage_installation_id,
      (SELECT source.preview_storage_installation_id
         FROM studio_templates source
        WHERE source.id != studio_templates.id
          AND source.owner_account_id IS NULL
          AND source.preview_storage_provider = studio_templates.preview_storage_provider
          AND source.preview_storage_bucket = studio_templates.preview_storage_bucket
          AND source.preview_storage_access_mode = 'plugin_oauth'
          AND source.preview_storage_account_id IS NOT NULL
          AND source.preview_storage_installation_id IS NOT NULL
        ORDER BY source.sort_order, source.id LIMIT 1)
    )
WHERE preview_r2_key IS NOT NULL
  AND preview_storage_access_mode = 'plugin_oauth'
  AND (preview_storage_account_id IS NULL OR preview_storage_installation_id IS NULL);
