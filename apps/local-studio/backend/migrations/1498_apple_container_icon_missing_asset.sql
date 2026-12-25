-- The referenced SVG was never uploaded (404). Fall back to the built-in plugin glyph.
UPDATE agentsam_plugins SET icon_url = NULL
 WHERE plugin_key = 'apple-container' AND icon_url LIKE '%/plugin-identities/v2/apple-container.svg';
