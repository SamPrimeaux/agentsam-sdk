/**
 * Terminal wire protocol shared with the Local Studio terminal UI:
 * the server first sends a `session_attached` JSON frame naming the PTY
 * session, then raw output; the client sends raw keystrokes and JSON
 * `{type:"resize",cols,rows}` frames. Detach (socket close) never kills
 * the tmux session; reconnecting with the same session name re-attaches.
 */

export function sanitizeTerminalSession(value) {
  const session = String(value || 'main').trim().toLowerCase()
    .replace(/[^a-z0-9-]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 63);
  return /^[a-z0-9]/.test(session) ? session : 'main';
}

export function clampTerminalSize(cols, rows) {
  const clamp = (value, fallback, max) => {
    const number = Math.floor(Number(value));
    return Number.isFinite(number) && number > 0 ? Math.min(number, max) : fallback;
  };
  return { cols: clamp(cols, 80, 500), rows: clamp(rows, 24, 200) };
}

/** Classify one client frame: resize control, raw input, or ignore. */
export function parseTerminalClientFrame(data) {
  if (typeof data !== 'string') {
    return { kind: 'input', bytes: new Uint8Array(data) };
  }
  if (data.startsWith('{')) {
    try {
      const message = JSON.parse(data);
      if (message?.type === 'resize') {
        return { kind: 'resize', ...clampTerminalSize(message.cols, message.rows) };
      }
      if (message?.type === 'input' && typeof message.data === 'string') {
        return { kind: 'input', bytes: new TextEncoder().encode(message.data) };
      }
    } catch { /* raw keystrokes that happen to start with a brace */ }
  }
  return { kind: 'input', bytes: new TextEncoder().encode(data) };
}
