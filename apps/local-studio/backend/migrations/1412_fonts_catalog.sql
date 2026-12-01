-- agentsam-engine: d1
-- One catalog of usable fonts for every editor (CMS theme editor, typography studio,
-- PrimeTech canvases). One row per family; the files live in R2 and are described by
-- variants_json, so adding a font is one row and moving a file is one edit.
--
--   account_id  NULL = platform catalog, set = that account's own upload (shadows a
--               platform slug for that account).
--   bucket_id   r2_buckets.id holding the files. The public URL is resolved from the
--               bucket row (custom_domain) + variant key, never stored per font.
--   variants_json  [{ "key"|"url", "subset", "weight", "style", "bytes", "sha256", "range"? }]
--               weight is "400".."900" for static files; for a variable axis it is "wght"
--               and "range" holds the supported span for @font-face, e.g. "300 800".
--               Only weights that have a file are listed, so pickers never offer a missing one.
--               Use "key" for files in bucket_id and "url" for external hosts.
--   source      fontsource | upload | external
-- Themes reference a font by slug, e.g. cms_themes.typography_json {"heading":"fraunces"}.

CREATE TABLE IF NOT EXISTS fonts (
  id TEXT PRIMARY KEY,
  account_id TEXT REFERENCES accounts(id) ON DELETE CASCADE,
  slug TEXT NOT NULL CHECK (length(trim(slug)) > 0 AND slug = lower(slug) AND instr(slug, ' ') = 0),
  family TEXT NOT NULL CHECK (length(trim(family)) > 0),
  category TEXT NOT NULL DEFAULT 'sans-serif',
  source TEXT NOT NULL DEFAULT 'upload' CHECK (source IN ('fontsource', 'upload', 'external')),
  bucket_id TEXT REFERENCES r2_buckets(id) ON DELETE SET NULL,
  variable INTEGER NOT NULL DEFAULT 0 CHECK (variable IN (0, 1)),
  variants_json TEXT NOT NULL DEFAULT '[]'
    CHECK (json_valid(variants_json) AND json_type(variants_json) = 'array'),
  license TEXT,
  license_key TEXT,
  is_active INTEGER NOT NULL DEFAULT 1 CHECK (is_active IN (0, 1)),
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE UNIQUE INDEX IF NOT EXISTS idx_fonts_scope_slug ON fonts (COALESCE(account_id, ''), slug);
CREATE INDEX IF NOT EXISTS idx_fonts_browse ON fonts (account_id, is_active, category, family);
