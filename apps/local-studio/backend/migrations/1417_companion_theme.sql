-- agentsam-engine: d1
-- Selectable account appearance preset: the InnerAnimal companion palette
-- (canvas #171718, surface #1d1d1d, primary #0066e2) as a cms_themes row.
-- No storefront or account selection writes. Seeding the row does NOT make it
-- active: apply it from Theme Studio (POST /api/studio/themes/<id>/apply) or
-- it stays a choosable preset. Mirrors 1374_muse_ui_theme.sql.
INSERT INTO cms_themes (
  id, name, slug, config, theme_family, sort_order, monaco_theme, monaco_bg,
  tokens_json, css_vars_json, layout_json, typography_json, motion_json,
  status, visibility, tags_json, created_at_unix, updated_at
) VALUES (
  'theme-companion', 'InnerAnimal Companion', 'inneranimal-companion', '{}', 'dark', 46, 'vs-dark', '#171718',
  '{"page":"#171718","card":"#1d1d1d","input":"#2c2c2c","line":"#3a3a3f","ink":"#ffffff","muted":"#a8aeb2","primary":"#0066e2"}',
  '{"--bg-canvas":"#171718","--bg-app":"#171718","--bg-rail":"#171718","--bg-sidebar":"#171718","--bg-topbar":"#171718","--bg-nav":"#2c2c2c","--bg-shell":"#171718","--bg-surface":"#1d1d1d","--bg-panel":"#1d1d1d","--bg-elevated":"#2c2c2c","--bg-hover":"#2c2c2c","--bg-input":"#2c2c2c","--bg-search":"#2c2c2c","--bubble-assistant":"#1d1d1d","--bubble-user":"#0066e2","--accent":"#5b9dff","--color-primary":"#0066e2","--accent-hover":"#1473e6","--text-main":"#ffffff","--text-primary":"#ffffff","--text-secondary":"#a8aeb2","--text-tertiary":"#858c92","--text-muted":"#a8aeb2","--border":"#3a3a3f","--success":"#00a926","--success-ink":"#4ade80","--danger":"#ff453a","--accent-danger":"#ff453a","--warning":"#ff9f0a","--primary-foreground":"#ffffff","--radius-bubble":"20px","--radius-card":"16px","--radius-pill":"999px"}',
  '{"radii":[{"label":"Bubble","value":20},{"label":"Card","value":16},{"label":"Pill","value":999}],"railWidth":60,"sidebarWidth":248,"inspectorWidth":360}',
  '{"family":"system-ui","scale":[{"role":"body","label":"Chat body","size":15,"line":22,"weight":400}]}',
  '{"workBorder":{"state":"working","width":2,"duration":"4s","stops":["#0066e2","#1473e6","#5b9dff","#7dd3fc"]},"respectsReducedMotion":true}',
  'active', 'public', '["dark","inneranimal","companion"]', unixepoch(), datetime('now')
) ON CONFLICT DO NOTHING;
