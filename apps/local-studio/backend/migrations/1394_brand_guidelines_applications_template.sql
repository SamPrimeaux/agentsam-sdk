-- agentsam-engine: d1
-- Complete the Brand Guidelines starter with the missing Applications section.
-- The presentation payload and standalone slide payload are versioned in theme-store R2.
UPDATE studio_templates
SET
  description = 'Seven-slide editable brand identity presentation starter: cover, logo system, color palette, typography, iconography, photo direction and real-world applications.',
  use_case = 'Create a structured, editable brand guidelines presentation and customize it with approved brand identity assets, source evidence and real-world applications.',
  payload_sha256 = 'ca26a15be57bcf09cd01c150dd62edabd41a98c453483b3ef91d07156f7ae63c',
  specs_json = '{"document_type":"slides","document_engine":"SlidesDocument","template_role":"presentation","canvas":{"width":1200,"height":675,"aspect_ratio":"16:9"},"slide_count":7,"included_slide_template_ids":["tpl_dc_brand_cover_v1","tpl_dc_brand_logo_system_v1","tpl_dc_brand_color_palette_v1","tpl_dc_brand_typography_v1","tpl_dc_brand_iconography_v1","tpl_dc_brand_photo_gallery_v1","tpl_dc_brand_applications_v1"],"visual_system":{"cover":"bold-orange","interior":"black","accent":"#F4512B","typography":"Helvetica"}}',
  updated_at = CURRENT_TIMESTAMP
WHERE id = 'tpl_dc_brand_guidelines_deck_v1'
  AND app_id = 'design-canvas'
  AND resource_kind = 'presentation_template';

INSERT INTO studio_templates (
  id, sku, app_id, resource_kind, pack_slug, pack_title, category, title,
  description, use_case, tags_json, specs_json, payload_bucket_id, payload_r2_key,
  payload_sha256, payload_schema_uri, preview_bucket_id, preview_r2_key,
  renderer_key, compatible_apps_json, source_refs_json, version, status, sort_order
) VALUES (
  'tpl_dc_brand_applications_v1',
  'DC-SLIDE-BRAND-APPLICATIONS',
  'design-canvas',
  'slide_template',
  'brand-guidelines',
  'Brand Guidelines',
  'brand-guidelines',
  'Applications',
  'Editable brand applications slide with digital, social and print touchpoints plus checks for clearspace, minimum size, contrast, safe area and responsive behavior. Sample surfaces are placeholders, not approved assets.',
  'Show how approved brand assets and tokens translate into real-world digital, social and print applications.',
  '["design-canvas","slide-template","brand","guidelines","applications","touchpoints"]',
  '{"document_type":"slides","document_engine":"SlidesDocument","template_role":"slide","canvas":{"width":1200,"height":675,"aspect_ratio":"16:9"},"parent_template_id":"tpl_dc_brand_guidelines_deck_v1","parent_pack_slug":"brand-guidelines","slide_order":7,"layout":{"name":"three-touchpoint-applications","regions":[{"name":"digital","x":70,"y":220,"width":650,"height":320},{"name":"social","x":760,"y":220,"width":160,"height":240},{"name":"print","x":950,"y":220,"width":180,"height":240},{"name":"application-checks","x":70,"y":495,"width":1060,"height":86}]},"scaffold":{"visible_text":true,"stock_images":false,"editable_surfaces":true,"approved_assets_prefilled":false}}',
  'r2_platform_theme_store',
  'templates/creative/design-canvas/slides/brand-guidelines/v1/07-applications.json',
  '46ce94abd71655c6f537046fd96a4997d46037ee185f8055a026bd19a2bf6bcf',
  'https://schemas.inneranimalmedia.com/design-canvas/slides-document/v1.schema.json',
  NULL,
  NULL,
  'design-canvas.slides',
  '["design-canvas"]',
  '[]',
  1,
  'active',
  8
)
ON CONFLICT(id) DO UPDATE SET
  sku = excluded.sku,
  app_id = excluded.app_id,
  resource_kind = excluded.resource_kind,
  pack_slug = excluded.pack_slug,
  pack_title = excluded.pack_title,
  category = excluded.category,
  title = excluded.title,
  description = excluded.description,
  use_case = excluded.use_case,
  tags_json = excluded.tags_json,
  specs_json = excluded.specs_json,
  payload_bucket_id = excluded.payload_bucket_id,
  payload_r2_key = excluded.payload_r2_key,
  payload_sha256 = excluded.payload_sha256,
  payload_schema_uri = excluded.payload_schema_uri,
  preview_bucket_id = excluded.preview_bucket_id,
  preview_r2_key = excluded.preview_r2_key,
  renderer_key = excluded.renderer_key,
  compatible_apps_json = excluded.compatible_apps_json,
  source_refs_json = excluded.source_refs_json,
  version = excluded.version,
  status = excluded.status,
  sort_order = excluded.sort_order,
  updated_at = CURRENT_TIMESTAMP;
