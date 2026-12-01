-- agentsam-engine: d1
-- Preserve the actual weight axis range for Playwrite CA's variable font file.
-- Fontsource marks the family variable and advertises weights 100-400, while its
-- single WOFF2 file is named with the default weight 400 rather than `wght`.
UPDATE fonts
SET variants_json = json_set(variants_json, '$[0].range', '100 400'),
    updated_at = datetime('now')
WHERE account_id IS NULL
  AND source = 'fontsource'
  AND slug = 'playwrite-ca'
  AND json_valid(variants_json)
  AND json_array_length(variants_json) > 0;
