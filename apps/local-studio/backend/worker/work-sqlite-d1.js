/**
 * D1-compatible handle over node:sqlite for the desktop/local store and tests.
 * NOT imported by the hosted worker (node:sqlite is Node-only).
 */
import { DatabaseSync } from 'node:sqlite';

export function createSqliteD1(file = ':memory:') {
  const sqlite = new DatabaseSync(file);
  sqlite.exec('PRAGMA foreign_keys = ON; PRAGMA journal_mode = WAL;');
  // Hosted D1 owns this schema through migrations; the SQLite test adapter
  // models the post-migration attachment shape for Work project tests.
  sqlite.exec(`
    CREATE TABLE IF NOT EXISTS agentsam_attachments (
      id TEXT PRIMARY KEY,
      account_id TEXT NOT NULL,
      conversation_id TEXT,
      message_id TEXT,
      uploaded_by TEXT,
      project_id TEXT,
      file_name TEXT NOT NULL,
      mime_type TEXT,
      file_size_bytes INTEGER NOT NULL DEFAULT 0,
      r2_key TEXT NOT NULL UNIQUE,
      preview_url TEXT,
      image_width INTEGER,
      image_height INTEGER,
      status TEXT NOT NULL DEFAULT 'ready',
      metadata_json TEXT NOT NULL DEFAULT '{}',
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      created_at_unix INTEGER NOT NULL DEFAULT (unixepoch())
    );
    CREATE INDEX IF NOT EXISTS idx_agentsam_attachments_project_account_status
      ON agentsam_attachments(account_id, project_id, status, created_at_unix);
  `);
  const prepare = (sql) => {
    const make = (args) => ({
      bind: (...next) => make(next),
      all: async () => ({ results: sqlite.prepare(sql).all(...args) }),
      first: async () => sqlite.prepare(sql).get(...args) ?? null,
      run: async () => {
        const info = sqlite.prepare(sql).run(...args);
        return { success: true, meta: { changes: Number(info.changes), last_row_id: Number(info.lastInsertRowid) } };
      },
    });
    return make([]);
  };
  const batch = async (statements) => {
    sqlite.exec('BEGIN IMMEDIATE');
    try {
      const results = [];
      for (const statement of statements) results.push(await statement.run());
      sqlite.exec('COMMIT');
      return results;
    } catch (error) {
      sqlite.exec('ROLLBACK');
      throw error;
    }
  };
  return { prepare, batch, exec: (sql) => sqlite.exec(sql), close: () => sqlite.close() };
}
