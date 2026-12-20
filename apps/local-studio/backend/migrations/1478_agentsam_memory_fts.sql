-- agentsam-engine: d1
-- SQLite FTS5 virtual table — has no Postgres equivalent; Postgres appliers skip it.
--
-- Memory lexical retrieval: FTS5 over canonical memory records.
-- Zero-config lane — memory search works with no integration, no
-- embedding calls, no external service. Semantic projection
-- (Vectorize) layers on top; it is never required.
--
-- Non-destructive and either-order tolerant: the worker probes for
-- this table and falls back to LIKE lexical search until it exists.
-- Only active normal/internal rows enter FTS. Withheld and inactive rows
-- are absent from the lexical index as well as the semantic projection lane.

CREATE VIRTUAL TABLE IF NOT EXISTS agentsam_memory_records_fts USING fts5(
  memory_id UNINDEXED,
  account_id UNINDEXED,
  title,
  summary,
  content,
  tags
);

-- Backfill from existing canonical records (no-op when empty/absent
-- rows; safe to run once at migration time).
INSERT INTO agentsam_memory_records_fts (memory_id, account_id, title, summary, content, tags)
SELECT id, account_id, COALESCE(title, ''), COALESCE(summary, ''), content, COALESCE(tags, '[]')
FROM agentsam_memory_records
WHERE status = 'active'
  AND sensitivity IN ('normal','internal')
  AND id NOT IN (SELECT memory_id FROM agentsam_memory_records_fts);

CREATE TRIGGER IF NOT EXISTS trg_agentsam_memory_records_fts_insert
AFTER INSERT ON agentsam_memory_records
WHEN NEW.status = 'active' AND NEW.sensitivity IN ('normal','internal')
BEGIN
  INSERT INTO agentsam_memory_records_fts (memory_id, account_id, title, summary, content, tags)
  VALUES (NEW.id, NEW.account_id, COALESCE(NEW.title, ''), COALESCE(NEW.summary, ''),
          NEW.content, COALESCE(NEW.tags, '[]'));
END;

CREATE TRIGGER IF NOT EXISTS trg_agentsam_memory_records_fts_update
AFTER UPDATE OF title, summary, content, tags, sensitivity, status ON agentsam_memory_records
BEGIN
  DELETE FROM agentsam_memory_records_fts WHERE memory_id = OLD.id;
  INSERT INTO agentsam_memory_records_fts (memory_id, account_id, title, summary, content, tags)
  SELECT NEW.id, NEW.account_id, COALESCE(NEW.title, ''), COALESCE(NEW.summary, ''),
         NEW.content, COALESCE(NEW.tags, '[]')
  WHERE NEW.status = 'active' AND NEW.sensitivity IN ('normal','internal');
END;

CREATE TRIGGER IF NOT EXISTS trg_agentsam_memory_records_fts_delete
AFTER DELETE ON agentsam_memory_records
BEGIN
  DELETE FROM agentsam_memory_records_fts WHERE memory_id = OLD.id;
END;
