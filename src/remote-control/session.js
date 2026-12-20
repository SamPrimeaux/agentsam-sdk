/**
 * Canonical Remote Control session identity.
 *
 * One UUID per device installation, minted here, persisted locally (0600),
 * and registered with the account-owned server registry
 * (agentsam_remote_sessions) through the machine-credential report route.
 * The server derives account/instance/connection from the credential, so a
 * client can never register a session against another account. Restoring
 * the same UUID across runs is what prevents session-per-session drift for
 * users who have no local database. Registration failure is reported, never
 * faked: `registered:false` means the server does not know this session yet.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { reportMachine } from './machine-connection.js';

export const REMOTE_SESSION_SCHEMA = 'agentsam.remote-session.v1';
export const isRemoteSessionId = (value) =>
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(String(value || ''));

function stateRoot(home = os.homedir(), env = process.env) {
  const override = String(env?.AGENTSAM_HOME || '').trim();
  return override ? path.resolve(override) : path.join(path.resolve(String(home || os.homedir())), '.agentsam');
}

export function remoteSessionPath(home = os.homedir(), env = process.env) {
  return path.join(stateRoot(home, env), 'remote-controller', 'session.json');
}

export function readRemoteSession(home = os.homedir(), env = process.env) {
  try {
    const file = remoteSessionPath(home, env);
    const stat = fs.statSync(file);
    if (!stat.isFile()) return null;
    if (process.platform !== 'win32' && (stat.mode & 0o077) !== 0) return null;
    const value = JSON.parse(fs.readFileSync(file, 'utf8'));
    if (value?.schema !== REMOTE_SESSION_SCHEMA || !isRemoteSessionId(value.sessionId)) return null;
    return {
      schema: REMOTE_SESSION_SCHEMA,
      sessionId: String(value.sessionId),
      hostOrigin: String(value.hostOrigin || ''),
      connectionId: String(value.connectionId || ''),
      createdAt: value.createdAt || null,
      updatedAt: value.updatedAt || null,
    };
  } catch {
    return null;
  }
}

/** Restore the persisted session for this host/connection, or mint one. */
export function ensureRemoteSession({ home = os.homedir(), env = process.env, hostOrigin = '', connectionId = '' } = {}) {
  const existing = readRemoteSession(home, env);
  if (existing && (!hostOrigin || !existing.hostOrigin || existing.hostOrigin === hostOrigin)) {
    return { ...existing, restored: true };
  }
  const now = new Date().toISOString();
  const value = {
    schema: REMOTE_SESSION_SCHEMA,
    sessionId: randomUUID(),
    hostOrigin: String(hostOrigin || ''),
    connectionId: String(connectionId || ''),
    createdAt: now,
    updatedAt: now,
  };
  const file = remoteSessionPath(home, env);
  fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
  const temporary = `${file}.tmp-${process.pid}`;
  fs.writeFileSync(temporary, `${JSON.stringify(value, null, 2)}\n`, { mode: 0o600 });
  fs.renameSync(temporary, file);
  try { fs.chmodSync(file, 0o600); } catch { /* best effort */ }
  return { ...value, restored: false };
}

async function reportSession(cfg, session, state, { fetchImpl, version = '', deviceName = '', reason = '' } = {}) {
  const result = await reportMachine(cfg, {
    fetch: fetchImpl,
    session: {
      id: session.sessionId,
      state,
      client: 'agentsam-rc',
      version: String(version || ''),
      device_name: String(deviceName || os.hostname()).slice(0, 120),
      ...(reason ? { reason: String(reason).slice(0, 80) } : {}),
    },
  });
  return result?.session || null;
}

/** Register/refresh this session server-side. Throws on refusal. */
export async function registerRemoteSession(cfg, session, options = {}) {
  const registered = await reportSession(cfg, session, 'online', options);
  return { registered: Boolean(registered?.id === session.sessionId), session: registered };
}

/**
 * Graceful shutdown, exactly once, in order:
 * stop heartbeat → unsubscribe channel → mark device offline → shutdown
 * integration → complete. A second call (second SIGINT) returns the same
 * in-flight promise instead of repeating steps or lines.
 */
export function createRemoteShutdown({ cfg, session, fetchImpl, version = '', deviceName = '', write = () => {}, stopHeartbeat, unsubscribe, shutdownIntegration } = {}) {
  let inFlight = null;
  let announced = false;
  const say = (text) => { if (!announced) { announced = true; write(text); } };
  return function shutdown(reason = 'sigint') {
    if (inFlight) return inFlight;
    inFlight = (async () => {
      say('  ◆ Disconnecting…\n');
      try { stopHeartbeat?.(); } catch { /* continue shutdown */ }
      try { await unsubscribe?.(); } catch { /* continue shutdown */ }
      let markedOffline = false;
      if (cfg && session) {
        try {
          const closed = await reportSession(cfg, session, 'offline', { fetchImpl, version, deviceName, reason });
          markedOffline = closed?.state === 'offline';
        } catch { markedOffline = false; }
      }
      try { await shutdownIntegration?.(); } catch { /* reported below */ }
      write(markedOffline
        ? '  ✓ Device marked as offline. Disconnected.\n'
        : '  ◇ Disconnected locally; AgentSam could not be told this device is offline.\n');
      return { markedOffline };
    })();
    return inFlight;
  };
}
