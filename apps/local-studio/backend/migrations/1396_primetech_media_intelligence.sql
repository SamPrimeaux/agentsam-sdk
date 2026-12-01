-- agentsam-engine: d1
-- Additive PrimeTech media-intelligence catalog update.
-- The new procedures are SAM-operation wrappers; this migration deliberately
-- does not activate or expose the hosted procedure runner. The local CLI is
-- still the only verified execution host until hosted authorization is proven.

UPDATE agentsam_plugins
SET metadata_json = json_set(
  metadata_json,
  '$.package_version', '2.6.20',
  '$.source_revision', '44e4be5eb5db21f652178b602a311d18bd57fd9e',
  '$.app.skills', json('["/primetech-brand-kit","/primetech-character-sprites","/primetech-creative-delivery","/primetech-design-systems","/primetech-digital-publishing","/primetech-iconography","/primetech-media-intelligence","/primetech-type-design","/primetech-ui-ux-prototypes","/primetech-visual-qa"]')
),
updated_at = unixepoch()
WHERE plugin_key = 'primetech-design-studio';

UPDATE agentsam_tools
SET handler_config = json_set(
  handler_config,
  '$.source_version', '2.6.20',
  '$.procedure_manifests', json('[{"id":"arch.assembly.calculate","version":"0.1.0","effect":"read","requires_operator_review":false},{"id":"cad.motor-bearing-end-plate","version":"0.1.0","effect":"export","requires_operator_review":true},{"id":"media.asset.preflight","version":"0.1.0","effect":"read","requires_operator_review":false},{"id":"media.image.optimize-asset","version":"0.1.0","effect":"project_write","requires_operator_review":true},{"id":"primetech.assets.package","version":"1.0.0","effect":"project_write","requires_operator_review":true},{"id":"primetech.design-system.package","version":"1.0.0","effect":"project_write","requires_operator_review":true},{"id":"primetech.ebook.package","version":"1.0.0","effect":"project_write","requires_operator_review":true},{"id":"primetech.icon-family.build","version":"1.0.0","effect":"project_write","requires_operator_review":true},{"id":"primetech.media.audio.transcribe","version":"0.1.0","effect":"project_write","requires_operator_review":true},{"id":"primetech.media.image.analyze","version":"0.1.0","effect":"project_write","requires_operator_review":true},{"id":"primetech.media.image.ocr","version":"0.1.0","effect":"project_write","requires_operator_review":true},{"id":"primetech.media.video.analyze","version":"0.1.0","effect":"project_write","requires_operator_review":true},{"id":"primetech.production-board.manage","version":"1.0.0","effect":"project_write","requires_operator_review":true},{"id":"primetech.sprite-atlas.build","version":"1.0.0","effect":"project_write","requires_operator_review":true},{"id":"primetech.typeface.package","version":"1.0.0","effect":"project_write","requires_operator_review":true},{"id":"primetech.visuals.compare","version":"1.0.0","effect":"project_write","requires_operator_review":true},{"id":"repo.asset.inventory","version":"0.1.0","effect":"read","requires_operator_review":false},{"id":"repo.git.status","version":"0.1.0","effect":"read","requires_operator_review":false}]'),
  '$.catalog_procedure_ids', json('["arch.assembly.calculate","cad.motor-bearing-end-plate","media.asset.preflight","media.image.optimize-asset","primetech.assets.package","primetech.design-system.package","primetech.ebook.package","primetech.icon-family.build","primetech.media.audio.transcribe","primetech.media.image.analyze","primetech.media.image.ocr","primetech.media.video.analyze","primetech.production-board.manage","primetech.sprite-atlas.build","primetech.typeface.package","primetech.visuals.compare","repo.asset.inventory","repo.git.status"]'),
  '$.catalog_revision', '44e4be5eb5db21f652178b602a311d18bd57fd9e',
  '$.authorization.file_runtime_required_capability', 'sam.superbash'
),
notes = 'Package catalog includes 18 procedures and ten skills. CLI-bound; hosted executor not registered. Keep inactive and hidden until end-to-end execution and authorization evidence.',
updated_at = unixepoch()
WHERE id = 'ast_primetech_procedure_run'
  AND is_active = 0
  AND connector_visible = 0
  AND oauth_visible = 0
  AND json_extract(handler_config, '$.hosted_executor.status') = 'not_registered'
  AND EXISTS (
    SELECT 1 FROM agentsam_plugins
    WHERE plugin_key = 'primetech-design-studio'
  );
