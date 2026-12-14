/**
 * Deployment-only adapter for encrypted issuer keyrings in the existing
 * env_secrets registry. Explicitly selected by the host; not a portable
 * SDK storage default. No private values are returned to UI/tool callers.
 * Purpose-separated encryption means ordinary user vault readers cannot
 * decrypt the record even if they see its ciphertext.
 */
import { deriveVaultPurposeKey, encryptVaultSecret, decryptVaultSecret } from '../../../../packages/agentsam-vault/src/crypto/aes-gcm.js';
const hex = bytes => Array.from(bytes, b => b.toString(16).padStart(2,'0')).join('');
export async function createHostedIssuerVaultStore(db, { root, deploymentId, issuer } = {}) {
  if (!db?.prepare || !deploymentId || !issuer) throw new Error('issuer_vault_requires_deployment');
  const scope = JSON.stringify(['identity.issuer-keyring.v1', deploymentId, issuer]);
  const id = 'issuer_keyring_' + hex(new Uint8Array(await crypto.subtle.digest('SHA-256',new TextEncoder().encode(scope))));
  const key = await deriveVaultPurposeKey(root, { context:scope, purpose:'issuer-private-keyring', algorithm:'AES-GCM' });
  const seal = ring => encryptVaultSecret(key, JSON.stringify(ring), scope);
  return Object.freeze({
    async read() {
      const row = await db.prepare('SELECT key_type,provider,scope,is_active,encrypted_value FROM env_secrets WHERE id=?').bind(id).first();
      if (!row) return null;
      if (row.key_type !== 'encrypted_d1' || row.provider !== 'identity' || row.scope !== scope || Number(row.is_active) !== 1 || !row.encrypted_value) throw new Error('issuer_vault_record_invalid');
      return { revision:row.encrypted_value, ring:JSON.parse(await decryptVaultSecret(key,row.encrypted_value,scope)) };
    },
    async create(ring) {
      const r = await db.prepare(`INSERT INTO env_secrets
        (id,key_name,key_type,provider,label,scope,encrypted_value,is_active)
        VALUES (?,'identity.issuer-keyring.v1','encrypted_d1','identity','Issuer signing keyring',?,?,1)
        ON CONFLICT(id) DO NOTHING`).bind(id,scope,await seal(ring)).run();
      return r.meta?.changes === 1;
    },
    async replace(revision,ring) {
      const r = await db.prepare(`UPDATE env_secrets SET encrypted_value=?,updated_at=datetime('now'),last_rotated_at=datetime('now')
        WHERE id=? AND key_type='encrypted_d1' AND provider='identity' AND scope=? AND is_active=1 AND encrypted_value=?`)
        .bind(await seal(ring),id,scope,revision).run();
      return r.meta?.changes === 1;
    },
  });
}
