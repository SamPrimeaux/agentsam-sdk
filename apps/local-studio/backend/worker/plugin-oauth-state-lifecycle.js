/**
 * Prepared D1 statement used by every plugin disconnect/uninstall path.
 * Pending callbacks are single-use bearer capabilities; disconnect must invalidate
 * them in the same batch as deleting the grant and disabling the installation.
 */
export function invalidatePendingPluginOAuthStatesStatement(db, accountId, pluginId) {
  if (!db?.prepare) throw new TypeError('plugin_oauth_state_database_required');
  if (typeof accountId !== 'string' || !accountId.trim()) throw new TypeError('plugin_oauth_state_account_required');
  if (typeof pluginId !== 'string' || !pluginId.trim()) throw new TypeError('plugin_oauth_state_plugin_required');
  return db.prepare(`UPDATE agentsam_plugin_oauth_states
    SET consumed_at=unixepoch()
    WHERE account_id=? AND plugin_id=? AND consumed_at IS NULL`).bind(accountId, pluginId);
}
