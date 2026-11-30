-- agentsam-engine: d1
-- Preserve the installed stage identity and legacy icon key; only the display
-- name changes. Local Studio resolves the existing icon key to branded SVG.
UPDATE agentsam_plugins
SET display_name = 'Terminal'
WHERE plugin_key = 'agentsam-stage-cli' AND display_name = 'CLI';
