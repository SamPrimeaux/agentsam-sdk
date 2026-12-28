/** D1 persistence adapter for the portable Vault key authority. */
function json(value) {
  return JSON.stringify(value && typeof value === 'object' ? value : {});
}

function rowKey(row) {
  if (!row) return null;
  return {
    ...row,
    policy: (() => { try { return JSON.parse(row.policy_json || '{}'); } catch { return {}; } })(),
  };
}

export function createD1VaultKeyStore(db) {
  if (!db?.prepare) throw new TypeError('D1 Vault key store requires a database');
  return Object.freeze({
    async insertKey(key) {
      await db.prepare(`INSERT INTO vault_keys
        (id, account_id, name, custody_mode, provider, state, active_version, policy_json, created_at, updated_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
        .bind(key.id, key.account_id, key.name, key.custody_mode, key.provider || null, key.state,
          key.active_version, json(key.policy), key.created_at, key.updated_at).run();
    },
    async updateKey(keyId, patch) {
      const allowed = ['state', 'active_version', 'updated_at', 'revoked_at', 'retired_at'];
      const fields = allowed.filter((field) => Object.hasOwn(patch || {}, field));
      if (!fields.length) return;
      const values = fields.map((field) => patch[field]);
      await db.prepare(`UPDATE vault_keys SET ${fields.map((field) => `${field} = ?`).join(', ')} WHERE id = ?`)
        .bind(...values, keyId).run();
    },
    async getKey(keyId) {
      return rowKey(await db.prepare('SELECT * FROM vault_keys WHERE id = ? LIMIT 1').bind(keyId).first());
    },
    async insertVersion(version) {
      await db.prepare(`INSERT INTO vault_key_versions
        (id, key_id, account_id, version, status, wrapped_material, external_ref, created_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?)`)
        .bind(version.id, version.key_id, version.account_id, version.version, version.status,
          version.wrapped_material || null, version.external_ref || null, version.created_at).run();
    },
    async getVersion(keyId, version) {
      return db.prepare('SELECT * FROM vault_key_versions WHERE key_id = ? AND version = ? LIMIT 1')
        .bind(keyId, version).first();
    },
    async appendAudit(event) {
      await db.prepare(`INSERT INTO vault_key_audit_events
        (id, key_id, account_id, actor, event_type, custody_mode, version, created_at, metadata_json)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`)
        .bind(event.id, event.key_id, event.account_id, event.actor, event.event_type,
          event.custody_mode || null, event.version || null, event.created_at, json(event.metadata)).run();
    },
  });
}
