/**
 * AgentSam terminal capability projection for CLI/whoami.
 * Canonical registry scopes are authoritative; lane-based strings remain as
 * a compatibility projection for credentials minted before registry alignment.
 * Scope coverage itself is owned by identity studio-credentials (scopeCovers);
 * this module only maps the legacy lane aliases onto canonical scopes.
 */
import { scopeCovers } from '../../packages/identity/src/core/studio-credentials.js';

export const TERMINAL_SCOPES = Object.freeze({
  LOCAL: 'terminal:exec:local',
  REMOTE: 'terminal:exec:remote',
  SANDBOX: 'terminal:exec:sandbox',
  ENROLL: 'terminal:enroll',
  EXEC_ALL: 'terminal:exec:*',
  EXECUTE: 'terminal.execute',
  MANAGE: 'terminal.manage',
});

export const ALL_TERMINAL_SCOPES = Object.freeze(Object.values(TERMINAL_SCOPES));

export function normalizeScopeList(scopes) {
  if (!Array.isArray(scopes)) return [];
  return scopes.map((s) => String(s || '').trim()).filter(Boolean);
}

export function credentialHasScope(scopes, required) {
  const need = String(required || '').trim();
  if (!need) return false;
  const list = normalizeScopeList(scopes);
  if (scopeCovers(list, need)) return true;
  const set = new Set(list);
  // Legacy lane aliases project onto the canonical scopes only: a canonical
  // grant (including terminal.*) covers every lane, terminal:exec:* covers
  // each concrete lane, and terminal.manage covers enrollment. A domain
  // grant never covers a merely prefix-sharing string (terminalfoo).
  if (need.startsWith('terminal:exec:') && scopeCovers(list, TERMINAL_SCOPES.EXECUTE)) return true;
  if (need === TERMINAL_SCOPES.ENROLL && scopeCovers(list, TERMINAL_SCOPES.MANAGE)) return true;
  if (need.startsWith('terminal:exec:') && need !== TERMINAL_SCOPES.EXEC_ALL && set.has(TERMINAL_SCOPES.EXEC_ALL)) {
    return true;
  }
  return false;
}

export function projectTerminalCapability(scopes = []) {
  const list = normalizeScopeList(scopes);
  const local = credentialHasScope(list, TERMINAL_SCOPES.LOCAL);
  const remote = credentialHasScope(list, TERMINAL_SCOPES.REMOTE);
  const sandbox = credentialHasScope(list, TERMINAL_SCOPES.SANDBOX);
  const enroll = credentialHasScope(list, TERMINAL_SCOPES.ENROLL);
  const available = local || remote || sandbox || enroll;
  return {
    available,
    scopes: list.filter((s) => s.startsWith('terminal:') || s.startsWith('terminal.')),
    lanes: {
      local,
      remote,
      sandbox,
      enroll,
    },
    next: available
      ? null
      : 'agentsam api-key create --name terminal --scopes terminal.execute,terminal.manage,workspace.read,workspace.list,workspace.stat --store keychain --activate',
  };
}
