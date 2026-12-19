/**
 * Account-owned adapter for encrypted issuer keyrings. user_secrets is the single
 * credential store; the keyring belongs to the host's configured registrant account.
 * Encrypted with a purpose-separated key bound to the deployment scope, so ordinary
 * vault readers cannot decrypt it even if they see the ciphertext. Private values are
 * never returned to UI/tool callers.
 */
import { deriveVaultPurposeKey, encryptVaultSecret, decryptVaultSecret } from '../../../../packages/agentsam-vault/src/crypto/aes-gcm.js';
const SERVICE = 'agentsam-identity-issuer';
const FORMAT = 'issuer-keyring-purpose-v1';
const hex = bytes => Array.from(bytes, b => b.toString(16).padStart(2,'0')).join('');
export async function createHostedIssuerVaultStore(db, { root, accountId, deploymentId, issuer } = {}) {
  if (!db?.prepare || !accountId || !deploymentId || !issuer) throw new Error('issuer_vault_requires_deployment');
  const scope = JSON.stringify(['identity.issuer-keyring.v1', deploymentId, issuer]);
  const id = 'issuer_keyring_' + hex(new Uint8Array(await crypto.subtle.digest('SHA-256',new TextEncoder().encode(scope))));
  const key = await deriveVaultPurposeKey(root, { context:scope, purpose:'issuer-private-keyring', algorithm:'AES-GCM' });
  const seal = ring => encryptVaultSecret(key, JSON.stringify(ring), scope);
  const meta = JSON.stringify({ internal:true, format:FORMAT, scope });
  return Object.freeze({
    async read() {
      const row = await db.prepare('SELECT service_name,kind,is_active,secret_value_encrypted,metadata_json FROM user_secrets WHERE id=? AND account_id=?').bind(id,accountId).first();
      if (!row) return null;
      let recorded = null; try { recorded = JSON.parse(row.metadata_json || '{}').scope; } catch {}
      if (row.service_name !== SERVICE || row.kind !== 'credential_bundle' || recorded !== scope || Number(row.is_active) !== 1 || !row.secret_value_encrypted) throw new Error('issuer_vault_record_invalid');
      return { revision:row.secret_value_encrypted, ring:JSON.parse(await decryptVaultSecret(key,row.secret_value_encrypted,scope)) };
    },
    async create(ring) {
      const r = await db.prepare(`INSERT INTO user_secrets
        (id,account_id,secret_name,secret_value_encrypted,secret_type,kind,description,service_name,metadata_json)
        VALUES (?,?,?,?,'credential','credential_bundle','Issuer signing keyring',?,?)
        ON CONFLICT DO NOTHING`).bind(id,accountId,id,await seal(ring),SERVICE,meta).run();
      return r.meta?.changes === 1;
    },
    async replace(revision,ring) {
      const r = await db.prepare(`UPDATE user_secrets SET secret_value_encrypted=?,updated_at=unixepoch()
        WHERE id=? AND account_id=? AND service_name=? AND kind='credential_bundle' AND is_active=1 AND secret_value_encrypted=?`)
        .bind(await seal(ring),id,accountId,SERVICE,revision).run();
      return r.meta?.changes === 1;
    },
  });
}
