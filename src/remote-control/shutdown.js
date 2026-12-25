/**
 * Graceful RC shutdown, exactly once, in order:
 * stop heartbeat → unsubscribe channel → mark device offline → shutdown
 * integration → complete. A second call (second SIGINT) returns the same
 * in-flight promise instead of repeating steps or lines.
 *
 * Offline is recorded on the existing terminal_connections lifecycle via
 * the machine report route (tunnel: null). There is no RC session table
 * and no RC session UUID: the only session identity is auth_sessions.
 */
import { reportMachine } from './machine-connection.js';

export function createRemoteShutdown({ cfg, home, env, fetchImpl, reportImpl = reportMachine, write = () => {}, stopHeartbeat, unsubscribe, shutdownIntegration } = {}) {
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
      if (cfg) {
        try {
          await reportImpl(cfg, { tunnel: null, fetch: fetchImpl, home, env });
          markedOffline = true;
        } catch { markedOffline = false; }
      }
      try { await shutdownIntegration?.(); } catch { /* reported below */ }
      write(markedOffline
        ? '  ✓ Device marked as offline. Disconnected.\n'
        : '  ◇ Disconnected locally; AgentSam could not be told this device is offline.\n');
      return { markedOffline, reason };
    })();
    return inFlight;
  };
}
