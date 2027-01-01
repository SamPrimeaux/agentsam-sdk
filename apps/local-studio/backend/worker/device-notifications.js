import { renderIdentityEmail } from '@inneranimalmedia/agentsam-identity/identity-email';
import { createCloudflareEmailAdapter } from '@inneranimalmedia/agentsam-communications';

/**
 * Called after a real execution probe succeeds: the point where an enrolled
 * device is also runtime-verified. Sends once per key, never fails the caller.
 */
export async function notifyDeviceConnected(env, accountId, connectionId) {
  if (!env?.EMAIL?.send) return;
  try {
    const now = Math.floor(Date.now() / 1000);
    const row = await env.DB.prepare(
      `SELECT k.id AS key_id, k.label AS device_name, u.id AS user_id, u.email, u.display_name, a.display_name AS account_name,
              co.name AS brand, co.support_email
       FROM terminal_connections c
       JOIN agentsam_plugin_installations i ON i.account_id = c.account_id
         AND i.terminal_instance_id = c.instance_id AND i.installation_kind = 'device'
       JOIN agentsam_device_keys k ON k.installation_id = i.id AND k.account_id = c.account_id
       JOIN accounts a ON a.id = c.account_id
       JOIN auth_users u ON u.id = a.id
       JOIN company co ON co.support_email IS NOT NULL
       WHERE c.id = ? AND c.account_id = ? AND k.status = 'active' AND k.activated_at > ?
         AND NOT EXISTS (SELECT 1 FROM identity_recovery_attempts r WHERE r.id = 'notice_' || k.id)
       LIMIT 1`,
    ).bind(connectionId, accountId, now - 86400).first();
    if (!row) return;
    const claimed = await env.DB.prepare(
      `INSERT OR IGNORE INTO identity_recovery_attempts
       (id, user_id, email, channel, purpose, status, created_at, updated_at)
       VALUES (?, ?, ?, 'email', 'device_connected_notice', 'consumed', ?, ?)`,
    ).bind(`notice_${row.key_id}`, row.user_id, row.email, now, now).run();
    if (claimed?.meta?.changes !== 1) return;
    const message = renderIdentityEmail({
      kind: 'device_connected', brand: row.brand, from: row.support_email, to: row.email, name: row.display_name,
      details: { user: row.email, deviceName: row.device_name, accountName: row.account_name, occurredAt: new Date(now * 1000).toISOString(), reference: row.key_id },
    });
    const email = createCloudflareEmailAdapter({ sendEmail: ({ message: out }) => env.EMAIL.send(out) });
    await email.send({ message, meta: { purpose: 'identity' } });
  } catch {
    console.error('[identity] device_connected_notification_failed');
  }
}
