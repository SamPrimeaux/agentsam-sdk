-- agentsam-engine: d1
-- 1406: consolidate the App Store catalog, wire the PrimeTech Automations
-- collection to real local workflow runners, and merge duplicate CMS assets.
-- Legacy R2 objects are deliberately retained; only duplicate registry rows
-- are removed after their legacy paths/SKUs are recorded on canonical assets.

-- Canonical product identities and the Applications collection.
UPDATE cms_collections
SET name = 'Applications',
    slug = 'applications',
    description = 'Explore AgentSam, PrimeTech and the applications, packages, plugins and merchant-facing experiences built around them.',
    is_public = 1,
    status = 'active',
    visibility = 'public',
    sort_order = 10,
    tags = '["applications","software","sdk","packages","plugins","integrations","merchant-apps"]',
    tags_json = '["applications","software","sdk","packages","plugins","integrations","merchant-apps"]',
    metadata_json = json_set(
      metadata_json,
      '$.schema', 'iam.cms.marketplace-collection.v1',
      '$.family', 'applications',
      '$.brand_scope', json('["AgentSam","PrimeTech","InnerAnimalMedia"]'),
      '$.product_showcase', json('true'),
      '$.published', json('true'),
      '$.curation', 'manual'
    ),
    updated_at = unixepoch()
WHERE id = 'cmscol_appstore_apps';

UPDATE cms_collections
SET description = 'PrimeTech creative engineering across CAD, design, visual and 3D creation, motion and spatial experiences.',
    is_public = 1,
    status = 'active',
    visibility = 'public',
    sort_order = 20,
    metadata_json = json_set(
      metadata_json,
      '$.published', json('true'),
      '$.parent_collection_id', 'cmscol_appstore_apps',
      '$.family', 'applications'
    ),
    updated_at = unixepoch()
WHERE id = 'cmscol_appstore_creative';

UPDATE cms_collections
SET description = 'Explore AgentSam as one product across web, desktop, SDK and CLI, alongside the PrimeTech creative engineering experience.',
    metadata_json = json_set(
      metadata_json,
      '$.parent_collection_id', 'cmscol_appstore_apps',
      '$.family', 'applications',
      '$.product_scope', 'applications-and-product-experiences',
      '$.catalog_state', 'active'
    ),
    updated_at = unixepoch()
WHERE id = 'cmscol_appstore_cat_software-and-desktop-apps';

UPDATE cms_collections
SET description = 'AgentSam plugins and connected capabilities.',
    metadata_json = json_set(metadata_json, '$.family', 'applications', '$.parent_collection_id', 'cmscol_appstore_apps', '$.subtype', 'plugins'),
    updated_at = unixepoch()
WHERE id = 'cmscol_appstore_plugins';

UPDATE cms_collections
SET description = 'Merchant-installable app embeds and drop-in storefront experiences.',
    metadata_json = json_set(metadata_json, '$.family', 'applications', '$.parent_collection_id', 'cmscol_appstore_apps', '$.subtype', 'app-embeds'),
    updated_at = unixepoch()
WHERE id = 'cmscol_appstore_embeds';

UPDATE cms_collections
SET metadata_json = json_set(metadata_json, '$.family', 'applications', '$.parent_collection_id', 'cmscol_appstore_apps', '$.subtype', 'identity-providers'),
    updated_at = unixepoch()
WHERE id = 'cmscol_appstore_cat_identity';

-- One product identity per brand; implementation/package identifiers remain
-- internal routing details and are not presented as product names.
UPDATE products
SET title = 'PrimeTech',
    display_name = 'PrimeTech',
    description = 'PrimeTech is the creative engineering experience for CAD, design, visual creation and spatial work.',
    status = 'active',
    lifecycle_status = 'wired',
    catalog_visibility = 'public',
    metadata_json = json_set(
      metadata_json,
      '$.catalog_state', 'active',
      '$.customer_facing_name', 'PrimeTech',
      '$.brand', 'PrimeTech',
      '$.product_role', 'creative-technology-suite',
      '$.distribution_type', 'interactive-product-experience',
      '$.experience_url', 'https://cad.inneranimalmedia.com/',
      '$.featured', json('true')
    ),
    updated_at = datetime('now')
WHERE id = 21;

UPDATE products
SET title = 'AgentSam',
    display_name = 'AgentSam',
    description = 'AgentSam is one workspace across web, desktop, SDK and CLI for chat, work, code, files and connected tools.',
    status = 'active',
    lifecycle_status = 'wired',
    catalog_visibility = 'public',
    metadata_json = json_set(
      metadata_json,
      '$.catalog_state', 'active',
      '$.product_identity', 'AgentSam',
      '$.customer_facing_name', 'AgentSam',
      '$.single_product_identity', json('true'),
      '$.surface_model', json('["web","desktop","SDK","CLI"]'),
      '$.included_packages', json('[{"package_name":"@inneranimalmedia/agentsam-local-studio","role":"workspace runtime"},{"package_name":"@inneranimalmedia/agentsam-sdk","role":"developer SDK"},{"package_name":"@inneranimalmedia/agentsam-abs","role":"browser surface"}]'),
      '$.showcase_url', 'https://agentsam.inneranimalmedia.com/',
      '$.featured', json('true')
    ),
    updated_at = datetime('now')
WHERE id = 24;

UPDATE products
SET title = 'AgentSam Ecommerce CMS',
    display_name = 'AgentSam Ecommerce CMS',
    description = 'AgentSam commerce and content platform for storefronts, product catalogs, inventory, orders and fulfillment.',
    status = 'active',
    lifecycle_status = 'wired',
    catalog_visibility = 'public',
    metadata_json = json_set(
      metadata_json,
      '$.catalog_state', 'active',
      '$.customer_facing_name', 'AgentSam Ecommerce CMS',
      '$.showcase_url', 'https://apps.inneranimalmedia.com/'
    ),
    updated_at = datetime('now')
WHERE id = 23;

UPDATE products
SET title = 'PrimeTech',
    display_name = 'PrimeTech',
    description = 'PrimeTech CAD experience implementation, included in the PrimeTech product.',
    status = 'draft',
    lifecycle_status = 'wired',
    catalog_visibility = 'internal',
    metadata_json = json_set(
      metadata_json,
      '$.customer_facing_name', 'PrimeTech',
      '$.product_brand', 'PrimeTech',
      '$.product_role', 'included-experience-implementation',
      '$.umbrella_product_id', 21,
      '$.catalog_listing', 'included-under-primetech',
      '$.customer_facing_standalone_listing', json('false'),
      '$.experience_url', 'https://cad.inneranimalmedia.com/'
    ),
    updated_at = datetime('now')
WHERE id = 25;

UPDATE products
SET title = 'AgentSam',
    display_name = 'AgentSam',
    description = 'Included browser surface package within the AgentSam workspace.',
    status = 'draft',
    catalog_visibility = 'internal',
    metadata_json = json_set(
      metadata_json,
      '$.featured', json('false'),
      '$.product_role', 'included-package',
      '$.umbrella_product_id', 24,
      '$.catalog_listing', 'included-under-agentsam',
      '$.customer_facing_standalone_listing', json('false')
    ),
    updated_at = datetime('now')
WHERE id = 113;

UPDATE products
SET metadata_json = json_set(
      metadata_json,
      '$.product_identity', 'AgentSam',
      '$.umbrella_product_id', 24,
      '$.catalog_listing', 'included-under-agentsam',
      '$.customer_facing_standalone_listing', json('false')
    ),
    updated_at = datetime('now')
WHERE id = 33;

UPDATE apps
SET name = 'AgentSam',
    description = 'One AgentSam workspace across web, desktop, SDK and CLI.',
    category = 'productivity',
    status = 'active',
    featured = 1,
    updated_at = unixepoch(),
    app_type = 'application',
    visibility = 'public',
    launch_url = '/admin/agentsam',
    editor_url = '/admin/agentsam',
    demo_url = 'https://agentsam.inneranimalmedia.com/',
    download_url = NULL,
    product_id = 24
WHERE id = 'agentsam-browser';

UPDATE apps
SET name = 'PrimeTech',
    description = 'PrimeTech creative engineering and CAD experience.',
    category = 'creativity',
    status = 'active',
    featured = 1,
    updated_at = unixepoch(),
    app_type = 'application',
    visibility = 'public',
    demo_url = 'https://cad.inneranimalmedia.com/',
    product_id = 21
WHERE id = 'cad-creator';

UPDATE apps
SET name = 'AgentSam Ecommerce CMS',
    description = 'AgentSam commerce and content platform for storefronts, products, inventory, orders and fulfillment.',
    category = 'commerce',
    status = 'active',
    featured = 0,
    updated_at = unixepoch(),
    app_type = 'application',
    visibility = 'public',
    demo_url = 'https://apps.inneranimalmedia.com/',
    product_id = 23
WHERE id = 'ecommerce-cms-agentsam';

-- Resolve all collection ownership from the canonical App Store site record; do not pin an account id into this reusable migration.\n-- Applications is the canonical family collection. These cross-listed product
-- references are intentional category membership, not duplicate products.
UPDATE cms_collection_items
SET sort_order = 10,
    presentation_json = json_set(presentation_json, '$.family', 'applications', '$.brand', 'AgentSam', '$.product_identity', 'AgentSam', '$.role', 'primary-application', '$.showcase_url', 'https://agentsam.inneranimalmedia.com/'),
    updated_at = datetime('now')
WHERE collection_id = 'cmscol_appstore_apps' AND item_type = 'product' AND item_ref = '24';

UPDATE cms_collection_items
SET sort_order = 30,
    presentation_json = json_set(presentation_json, '$.family', 'applications', '$.brand', 'AgentSam', '$.product_identity', 'AgentSam Ecommerce CMS', '$.role', 'commerce-application'),
    updated_at = datetime('now')
WHERE collection_id = 'cmscol_appstore_apps' AND item_type = 'product' AND item_ref = '23';

INSERT OR IGNORE INTO cms_collection_items
  (account_id, site_id, collection_id, item_type, item_ref, sort_order, status, presentation_json)
VALUES
  ((SELECT account_id FROM cms_sites WHERE id = 'app-store'),'app-store','cmscol_appstore_apps','product','21',20,'active',json_object('schema','iam.cms.product-presentation.v1','family','applications','brand','PrimeTech','product_identity','PrimeTech','role','primary-application','showcase_url','https://cad.inneranimalmedia.com/')),
  ((SELECT account_id FROM cms_sites WHERE id = 'app-store'),'app-store','cmscol_appstore_apps','product','15',40,'active',json_object('family','applications','brand','InnerAnimalMedia','subtype','app-embed')),
  ((SELECT account_id FROM cms_sites WHERE id = 'app-store'),'app-store','cmscol_appstore_apps','product','16',50,'active',json_object('family','applications','brand','InnerAnimalMedia','subtype','app-embed')),
  ((SELECT account_id FROM cms_sites WHERE id = 'app-store'),'app-store','cmscol_appstore_apps','product','17',60,'active',json_object('family','applications','brand','InnerAnimalMedia','subtype','app-embed')),
  ((SELECT account_id FROM cms_sites WHERE id = 'app-store'),'app-store','cmscol_appstore_apps','product','18',70,'active',json_object('family','applications','brand','InnerAnimalMedia','subtype','app-embed')),
  ((SELECT account_id FROM cms_sites WHERE id = 'app-store'),'app-store','cmscol_appstore_apps','product','19',80,'active',json_object('family','applications','brand','InnerAnimalMedia','subtype','app-embed')),
  ((SELECT account_id FROM cms_sites WHERE id = 'app-store'),'app-store','cmscol_appstore_apps','product','20',90,'active',json_object('family','applications','brand','InnerAnimalMedia','subtype','app-embed')),
  ((SELECT account_id FROM cms_sites WHERE id = 'app-store'),'app-store','cmscol_appstore_apps','product','45',100,'active',json_object('family','applications','brand','InnerAnimalMedia','subtype','app-embed')),
  ((SELECT account_id FROM cms_sites WHERE id = 'app-store'),'app-store','cmscol_appstore_apps','product','2',110,'active',json_object('family','applications','brand','AgentSam','subtype','plugin')),
  ((SELECT account_id FROM cms_sites WHERE id = 'app-store'),'app-store','cmscol_appstore_apps','product','3',120,'active',json_object('family','applications','brand','AgentSam','subtype','plugin')),
  ((SELECT account_id FROM cms_sites WHERE id = 'app-store'),'app-store','cmscol_appstore_apps','product','27',130,'active',json_object('family','applications','brand','AgentSam','subtype','identity-provider')),
  ((SELECT account_id FROM cms_sites WHERE id = 'app-store'),'app-store','cmscol_appstore_apps','product','28',140,'active',json_object('family','applications','brand','AgentSam','subtype','identity-provider')),
  ((SELECT account_id FROM cms_sites WHERE id = 'app-store'),'app-store','cmscol_appstore_apps','product','29',150,'active',json_object('family','applications','brand','AgentSam','subtype','identity-provider')),
  ((SELECT account_id FROM cms_sites WHERE id = 'app-store'),'app-store','cmscol_appstore_apps','product','30',160,'active',json_object('family','applications','brand','AgentSam','subtype','identity-provider')),
  ((SELECT account_id FROM cms_sites WHERE id = 'app-store'),'app-store','cmscol_appstore_apps','product','31',170,'active',json_object('family','applications','brand','AgentSam','subtype','identity-provider')),
  ((SELECT account_id FROM cms_sites WHERE id = 'app-store'),'app-store','cmscol_appstore_apps','product','1',180,'active',json_object('family','applications','brand','InnerAnimalMedia','subtype','merchant-tool')),
  ((SELECT account_id FROM cms_sites WHERE id = 'app-store'),'app-store','cmscol_appstore_apps','product','51',190,'active',json_object('family','applications','brand','Fuel & Free Time','subtype','fulfillment-integration'));

-- A real, internal Automations collection backed by the existing PrimeTech
-- workflow JSON, studio_templates, registered media and executable SAM runner.
INSERT INTO cms_collections
  (id,name,description,thumbnail_url,is_public,created_by,created_at,updated_at,slug,kind,allowed_item_types_json,rule_json,tags,sort_by,seo_title,seo_description,thumbnail_asset_id,sku,site_id,account_id,tags_json,status,visibility,sort_order,metadata_json)
VALUES
  ('cmscol_appstore_automations','Automations',
   'Run repeatable PrimeTech checks across responsive layouts, shared navigation, commerce journeys, creative workspaces and media pipelines.',
   'https://cdn.inneranimalmedia.com/studio-templates/automations/responsive-qa/v1/cover.webp',
   0,(SELECT m.user_id FROM cms_sites s JOIN account_memberships m ON m.account_id = s.account_id WHERE s.id = 'app-store' AND m.role = 'owner' AND m.status = 'active' ORDER BY m.created_at LIMIT 1),unixepoch(),unixepoch(),'automations','manual','["product"]',NULL,
   '["automations","workflows","primetech","visual-qa"]','manual',
   'Automations | PrimeTech','Executable PrimeTech workflows with editable routes, device profiles, assertions and evidence output.',
   NULL,NULL,'app-store',(SELECT account_id FROM cms_sites WHERE id = 'app-store'),
   '["automations","workflows","primetech","visual-qa"]','active','private',30,
   json_object(
     'schema','iam.cms.marketplace-collection.v1',
     'family','automations',
     'brand','PrimeTech',
     'curation','manual',
     'published',json('false'),
     'collection_kind','workflow-automation',
     'workflow_schema','agentsam.visual-qa.workflow-collection.v1',
     'workflow_collection_key','studio-templates/automations/responsive-qa/v1/workflows.json',
     'workflow_count',5,
     'device_profile_count',19,
     'workflow_ids',json('["responsive-device-matrix","shared-shell-navigation","commerce-product-journey","creative-workspace","media-asset-pipeline"]'),
     'cover_media_asset_id','media_visualqa_responsive_suite_cover_v1',
     'runner_package','@inneranimalmedia/primetech-procedures',
     'runner_package_version','2.6.21',
     'runner_release','local-branch',
     'runner_operation','primetech.visual-qa.responsive',
     'runner_bin','primetech-visual-qa'
   ))
ON CONFLICT(id) DO UPDATE SET
  name = excluded.name,
  description = excluded.description,
  thumbnail_url = excluded.thumbnail_url,
  is_public = excluded.is_public,
  updated_at = unixepoch(),
  slug = excluded.slug,
  kind = excluded.kind,
  allowed_item_types_json = excluded.allowed_item_types_json,
  tags = excluded.tags,
  tags_json = excluded.tags_json,
  status = excluded.status,
  visibility = excluded.visibility,
  sort_order = excluded.sort_order,
  metadata_json = excluded.metadata_json;

-- Correct display-slug/workflow-id mismatches in the remaining suite records.
UPDATE products
SET metadata_json = json_set(metadata_json, '$.workflow_id',
  CASE id
    WHEN 118 THEN 'creative-workspace'
    WHEN 119 THEN 'media-asset-pipeline'
    WHEN 120 THEN 'data-workspace'
    WHEN 121 THEN 'connected-source-sync'
  END),
  updated_at = datetime('now')
WHERE id IN (118,119,120,121);

UPDATE studio_templates
SET specs_json = json_set(specs_json, '$.workflow_id',
  CASE id
    WHEN 'st_automation_creative_workspace_artboards' THEN 'creative-workspace'
    WHEN 'st_automation_media_library_asset_formats' THEN 'media-asset-pipeline'
    WHEN 'st_automation_data_workspace_visualization' THEN 'data-workspace'
    WHEN 'st_automation_connected_source_sync_import' THEN 'connected-source-sync'
  END)
WHERE id IN (
  'st_automation_creative_workspace_artboards',
  'st_automation_media_library_asset_formats',
  'st_automation_data_workspace_visualization',
  'st_automation_connected_source_sync_import'
);

-- Activate the five selected workflows inside the private Automations library.
-- The current CLI runner is present on this feature branch (2.6.21); the
-- collection stays private until that package version is released from main.
UPDATE products
SET status = 'active',
    lifecycle_status = 'wired',
    catalog_visibility = 'internal',
    description = CASE id
      WHEN 115 THEN 'Run configured routes across phone, tablet, laptop, desktop and ultrawide profiles; capture screenshots and layout findings.'
      WHEN 116 THEN 'Check shared headers, navigation, drawers, side stages, menus and composers across touch and desktop layouts.'
      WHEN 117 THEN 'Exercise the storefront journey from catalog discovery and category switching through product detail and its primary action.'
      WHEN 118 THEN 'Validate creative workspace canvases, toolbars, panels and artboard navigation across touch and desktop layouts.'
      WHEN 119 THEN 'Inspect media grids, metadata views, source and delivery tabs, crop variants and image-format controls.'
    END,
    metadata_json = json_set(
      metadata_json,
      '$.workflow_id', CASE id
        WHEN 115 THEN 'responsive-device-matrix'
        WHEN 116 THEN 'shared-shell-navigation'
        WHEN 117 THEN 'commerce-product-journey'
        WHEN 118 THEN 'creative-workspace'
        WHEN 119 THEN 'media-asset-pipeline'
      END,
      '$.cms_collection_id', 'cmscol_appstore_automations',
      '$.cms_collection_slug', 'automations',
      '$.brand', 'PrimeTech',
      '$.runner_package_version', '2.6.21',
      '$.runner_release', 'local-branch',
      '$.runner_runtime', 'local',
      '$.runner_bin', 'primetech-visual-qa',
      '$.runner_operation', 'primetech.visual-qa.responsive',
      '$.runner_command', CASE id
        WHEN 115 THEN 'node packages/primetech-procedures/bin/visual-qa.mjs --config .agentsam/visual-qa/config.json --workflow responsive-device-matrix'
        WHEN 116 THEN 'node packages/primetech-procedures/bin/visual-qa.mjs --config .agentsam/visual-qa/config.json --workflow shared-shell-navigation'
        WHEN 117 THEN 'node packages/primetech-procedures/bin/visual-qa.mjs --config .agentsam/visual-qa/config.json --workflow commerce-product-journey'
        WHEN 118 THEN 'node packages/primetech-procedures/bin/visual-qa.mjs --config .agentsam/visual-qa/config.json --workflow creative-workspace'
        WHEN 119 THEN 'node packages/primetech-procedures/bin/visual-qa.mjs --config .agentsam/visual-qa/config.json --workflow media-asset-pipeline'
      END,
      '$.requires_operator_review', json('false'),
      '$.editable_fields', json(CASE id
        WHEN 115 THEN '["baseUrl","targetPreset","routes","deviceProfileIds","assertions","storageStatePath","outputDir"]'
        WHEN 116 THEN '["routes","deviceProfileIds","regionSelectors","expectedRegions","overlapAllowlist","assertions"]'
        WHEN 117 THEN '["routes","journeySteps","requiredTexts","requiredSelectors","deviceProfileIds","assertions"]'
        WHEN 118 THEN '["routes","canvasSelectors","toolbarSelectors","panelSelectors","deviceProfileIds","assertions"]'
        WHEN 119 THEN '["routes","requiredSelectors","requiredTexts","imageVariantSelectors","deviceProfileIds","assertions"]'
      END)
    ),
    updated_at = datetime('now')
WHERE id BETWEEN 115 AND 119;

UPDATE studio_templates
SET specs_json = json_set(
  specs_json,
  '$.cms_collection_id', 'cmscol_appstore_automations',
  '$.cms_collection_slug', 'automations',
  '$.brand', 'PrimeTech',
  '$.runner_package_version', '2.6.21',
  '$.runner_release', 'local-branch',
  '$.runner_bin', 'primetech-visual-qa',
  '$.runner_operation', 'primetech.visual-qa.responsive'
)
WHERE id IN (
  'st_automation_responsive_device_matrix',
  'st_automation_shared_shell_navigation',
  'st_automation_commerce_product_journey',
  'st_automation_creative_workspace_artboards',
  'st_automation_media_library_asset_formats'
);

UPDATE products
SET metadata_json = json_set(metadata_json, '$.package_version', '2.6.21', '$.runner_release', 'local-branch'),
    updated_at = datetime('now')
WHERE id = 114;

INSERT OR IGNORE INTO cms_collection_items
  (account_id,site_id,collection_id,item_type,item_ref,sort_order,status,presentation_json)
VALUES
  ((SELECT account_id FROM cms_sites WHERE id = 'app-store'),'app-store','cmscol_appstore_automations','product','115',10,'active',json_object('schema','iam.cms.product-presentation.v1','family','automations','brand','PrimeTech','workflow_id','responsive-device-matrix','workflow_schema','agentsam.visual-qa.workflow-collection.v1','studio_template_id','st_automation_responsive_device_matrix','preview_media_asset_id','media_visualqa_device_matrix_v1','preview_url','https://cdn.inneranimalmedia.com/studio-templates/automations/responsive-qa/v1/previews/device-matrix.svg','cover_media_asset_id','media_visualqa_responsive_suite_cover_v1','cover_url','https://cdn.inneranimalmedia.com/studio-templates/automations/responsive-qa/v1/cover.webp','runner_package','@inneranimalmedia/primetech-procedures','runner_package_version','2.6.21','runner_release','local-branch','runner_bin','primetech-visual-qa','runner_operation','primetech.visual-qa.responsive','runner_runtime','local','runner_command','node packages/primetech-procedures/bin/visual-qa.mjs --config .agentsam/visual-qa/config.json --workflow responsive-device-matrix','target_preset','agentsam','stage_count',4,'device_profile_count',19,'requires_operator_review',json('false'),'editable_fields',json('["baseUrl","targetPreset","routes","deviceProfileIds","assertions","storageStatePath","outputDir"]'))),
  ((SELECT account_id FROM cms_sites WHERE id = 'app-store'),'app-store','cmscol_appstore_automations','product','116',20,'active',json_object('schema','iam.cms.product-presentation.v1','family','automations','brand','PrimeTech','workflow_id','shared-shell-navigation','workflow_schema','agentsam.visual-qa.workflow-collection.v1','studio_template_id','st_automation_shared_shell_navigation','preview_media_asset_id','media_visualqa_shell_navigation_v1','preview_url','https://cdn.inneranimalmedia.com/studio-templates/automations/responsive-qa/v1/previews/shell-navigation.svg','cover_media_asset_id','media_visualqa_responsive_suite_cover_v1','cover_url','https://cdn.inneranimalmedia.com/studio-templates/automations/responsive-qa/v1/cover.webp','runner_package','@inneranimalmedia/primetech-procedures','runner_package_version','2.6.21','runner_release','local-branch','runner_bin','primetech-visual-qa','runner_operation','primetech.visual-qa.responsive','runner_runtime','local','runner_command','node packages/primetech-procedures/bin/visual-qa.mjs --config .agentsam/visual-qa/config.json --workflow shared-shell-navigation','target_preset','agentsam','stage_count',5,'device_profile_count',8,'requires_operator_review',json('false'),'editable_fields',json('["routes","deviceProfileIds","regionSelectors","expectedRegions","overlapAllowlist","assertions"]'))),
  ((SELECT account_id FROM cms_sites WHERE id = 'app-store'),'app-store','cmscol_appstore_automations','product','117',30,'active',json_object('schema','iam.cms.product-presentation.v1','family','automations','brand','PrimeTech','workflow_id','commerce-product-journey','workflow_schema','agentsam.visual-qa.workflow-collection.v1','studio_template_id','st_automation_commerce_product_journey','preview_media_asset_id','media_visualqa_commerce_journey_v1','preview_url','https://cdn.inneranimalmedia.com/studio-templates/automations/responsive-qa/v1/previews/commerce-journey.svg','cover_media_asset_id','media_visualqa_responsive_suite_cover_v1','cover_url','https://cdn.inneranimalmedia.com/studio-templates/automations/responsive-qa/v1/cover.webp','runner_package','@inneranimalmedia/primetech-procedures','runner_package_version','2.6.21','runner_release','local-branch','runner_bin','primetech-visual-qa','runner_operation','primetech.visual-qa.responsive','runner_runtime','local','runner_command','node packages/primetech-procedures/bin/visual-qa.mjs --config .agentsam/visual-qa/config.json --workflow commerce-product-journey','target_preset','agentsam','stage_count',6,'device_profile_count',4,'requires_operator_review',json('false'),'editable_fields',json('["routes","journeySteps","requiredTexts","requiredSelectors","deviceProfileIds","assertions"]'))),
  ((SELECT account_id FROM cms_sites WHERE id = 'app-store'),'app-store','cmscol_appstore_automations','product','118',40,'active',json_object('schema','iam.cms.product-presentation.v1','family','automations','brand','PrimeTech','workflow_id','creative-workspace','workflow_schema','agentsam.visual-qa.workflow-collection.v1','studio_template_id','st_automation_creative_workspace_artboards','preview_media_asset_id','media_visualqa_creative_workspace_v1','preview_url','https://cdn.inneranimalmedia.com/studio-templates/automations/responsive-qa/v1/previews/creative-workspace.svg','cover_media_asset_id','media_visualqa_responsive_suite_cover_v1','cover_url','https://cdn.inneranimalmedia.com/studio-templates/automations/responsive-qa/v1/cover.webp','runner_package','@inneranimalmedia/primetech-procedures','runner_package_version','2.6.21','runner_release','local-branch','runner_bin','primetech-visual-qa','runner_operation','primetech.visual-qa.responsive','runner_runtime','local','runner_command','node packages/primetech-procedures/bin/visual-qa.mjs --config .agentsam/visual-qa/config.json --workflow creative-workspace','target_preset','agentsam','stage_count',7,'device_profile_count',8,'requires_operator_review',json('false'),'editable_fields',json('["routes","canvasSelectors","toolbarSelectors","panelSelectors","deviceProfileIds","assertions"]'))),
  ((SELECT account_id FROM cms_sites WHERE id = 'app-store'),'app-store','cmscol_appstore_automations','product','119',50,'active',json_object('schema','iam.cms.product-presentation.v1','family','automations','brand','PrimeTech','workflow_id','media-asset-pipeline','workflow_schema','agentsam.visual-qa.workflow-collection.v1','studio_template_id','st_automation_media_library_asset_formats','preview_media_asset_id','media_visualqa_media_pipeline_v1','preview_url','https://cdn.inneranimalmedia.com/studio-templates/automations/responsive-qa/v1/previews/media-pipeline.svg','cover_media_asset_id','media_visualqa_responsive_suite_cover_v1','cover_url','https://cdn.inneranimalmedia.com/studio-templates/automations/responsive-qa/v1/cover.webp','runner_package','@inneranimalmedia/primetech-procedures','runner_package_version','2.6.21','runner_release','local-branch','runner_bin','primetech-visual-qa','runner_operation','primetech.visual-qa.responsive','runner_runtime','local','runner_command','node packages/primetech-procedures/bin/visual-qa.mjs --config .agentsam/visual-qa/config.json --workflow media-asset-pipeline','target_preset','agentsam','stage_count',6,'device_profile_count',4,'requires_operator_review',json('false'),'editable_fields',json('["routes","requiredSelectors","requiredTexts","imageVariantSelectors","deviceProfileIds","assertions"]')));

-- Merge duplicate CMS asset records. The canonical records are the PrimeTech
-- SamScene library paths. Old public-static/scenes paths remain in R2 and are
-- retained as aliases on the canonical CMS and 3D asset records.
UPDATE cms_assets
SET metadata = json_set(COALESCE(metadata,'{}'), '$.canonical', json('true'), '$.duplicate_content_verified', json('true'), '$.legacy_aliases', json('[{"asset_id":"asset_pt_6ea2a73b6a1f","path":"/scenes/original-4341/assets/battery-core.gltf","r2_key":"public-static/scenes/original-4341/assets/battery-core.gltf","public_url":"https://cad.inneranimalmedia.com/scenes/original-4341/assets/battery-core.gltf","three_d_asset_id":"3d_pt_6ea2a73b6a1f","sku":"PT-6EA2A73B6A1F"}]'))
WHERE id = 'asset_pt_1faf97134b74';

UPDATE cms_assets
SET metadata = json_set(COALESCE(metadata,'{}'), '$.canonical', json('true'), '$.duplicate_content_verified', json('true'), '$.legacy_aliases', json('[{"asset_id":"asset_pt_7dc9c6f84de4","path":"/scenes/original-4341/assets/battery-shell.gltf","r2_key":"public-static/scenes/original-4341/assets/battery-shell.gltf","public_url":"https://cad.inneranimalmedia.com/scenes/original-4341/assets/battery-shell.gltf","three_d_asset_id":"3d_pt_7dc9c6f84de4","sku":"PT-7DC9C6F84DE4"}]'))
WHERE id = 'asset_pt_ffd301b8ce35';

UPDATE cms_assets
SET metadata = json_set(COALESCE(metadata,'{}'), '$.canonical', json('true'), '$.duplicate_content_verified', json('true'), '$.legacy_aliases', json('[{"asset_id":"asset_pt_ab0c5d9c026a","path":"/scenes/original-4341/assets/circuit-traces.gltf","r2_key":"public-static/scenes/original-4341/assets/circuit-traces.gltf","public_url":"https://cad.inneranimalmedia.com/scenes/original-4341/assets/circuit-traces.gltf","three_d_asset_id":"3d_pt_ab0c5d9c026a","sku":"PT-AB0C5D9C026A"}]'))
WHERE id = 'asset_pt_33d1f3097e4f';

UPDATE cms_assets
SET metadata = json_set(COALESCE(metadata,'{}'), '$.canonical', json('true'), '$.duplicate_content_verified', json('true'), '$.legacy_aliases', json('[{"asset_id":"asset_pt_1cf743144be4","path":"/scenes/original-4341/assets/lightning.gltf","r2_key":"public-static/scenes/original-4341/assets/lightning.gltf","public_url":"https://cad.inneranimalmedia.com/scenes/original-4341/assets/lightning.gltf","three_d_asset_id":"3d_pt_1cf743144be4","sku":"PT-1CF743144BE4"}]'))
WHERE id = 'asset_pt_8b3d06b26a83';

UPDATE cms_3d_assets
SET runtime_json = json_set(runtime_json, '$.legacy_aliases', json('[{"asset_id":"asset_pt_6ea2a73b6a1f","three_d_asset_id":"3d_pt_6ea2a73b6a1f","sku":"PT-6EA2A73B6A1F","url":"/scenes/original-4341/assets/battery-core.gltf","r2_key":"public-static/scenes/original-4341/assets/battery-core.gltf"}]'))
WHERE id = '3d_pt_1faf97134b74';

UPDATE cms_3d_assets
SET runtime_json = json_set(runtime_json, '$.legacy_aliases', json('[{"asset_id":"asset_pt_7dc9c6f84de4","three_d_asset_id":"3d_pt_7dc9c6f84de4","sku":"PT-7DC9C6F84DE4","url":"/scenes/original-4341/assets/battery-shell.gltf","r2_key":"public-static/scenes/original-4341/assets/battery-shell.gltf"}]'))
WHERE id = '3d_pt_ffd301b8ce35';

UPDATE cms_3d_assets
SET runtime_json = json_set(runtime_json, '$.legacy_aliases', json('[{"asset_id":"asset_pt_ab0c5d9c026a","three_d_asset_id":"3d_pt_ab0c5d9c026a","sku":"PT-AB0C5D9C026A","url":"/scenes/original-4341/assets/circuit-traces.gltf","r2_key":"public-static/scenes/original-4341/assets/circuit-traces.gltf"}]'))
WHERE id = '3d_pt_33d1f3097e4f';

UPDATE cms_3d_assets
SET runtime_json = json_set(runtime_json, '$.legacy_aliases', json('[{"asset_id":"asset_pt_1cf743144be4","three_d_asset_id":"3d_pt_1cf743144be4","sku":"PT-1CF743144BE4","url":"/scenes/original-4341/assets/lightning.gltf","r2_key":"public-static/scenes/original-4341/assets/lightning.gltf"}]'))
WHERE id = '3d_pt_8b3d06b26a83';

DELETE FROM cms_3d_assets
WHERE id IN ('3d_pt_6ea2a73b6a1f','3d_pt_7dc9c6f84de4','3d_pt_ab0c5d9c026a','3d_pt_1cf743144be4');

DELETE FROM cms_assets
WHERE id IN ('asset_pt_6ea2a73b6a1f','asset_pt_7dc9c6f84de4','asset_pt_ab0c5d9c026a','asset_pt_1cf743144be4');

-- Remove duplicate/obsolete collection rows after canonical items have been
-- merged. Themes remain owned by the Theme Store; app embeds remain in the
-- Applications family. Empty PrimeTech Procedures placeholder is archived.
DELETE FROM cms_collections
WHERE id IN (
  'cmscol_appstore_sign_in',
  'cmscol_appstore_themes',
  'cmscol_store_apps',
  'cmscol_store_integrations',
  'cmscol_store_app_embeds',
  'cmscol_2572e7d6b39540f7855f204fdfafe158'
);

UPDATE cms_collections
SET status = 'archived',
    visibility = 'private',
    is_public = 0,
    metadata_json = json_set(metadata_json, '$.archived_reason', 'Empty legacy PrimeTech Procedures placeholder; workflows now live in the App Store Automations collection.'),
    updated_at = unixepoch()
WHERE id = 'cmscol_0a8c3513165c41c383d70f5f8d1c239f';
