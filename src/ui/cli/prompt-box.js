/**
 * Codex-style prompt chrome for the interactive shell:
 *   › Ask AgentSam to do anything
 *   model · ~/cwd                          ← agent prompt · ? for shortcuts
 * plus a live, scrollable `/` command menu (8 rows at a time) and a `?`
 * keyboard-shortcuts panel. Pure render functions + one readline installer.
 */
import { PALETTE } from '../theme.js';
import { SLASH_COMMANDS, CATALOG_SLASH_COMMANDS, orderByGroup, groupSlashCommands, commandGroupLabel } from '../../lib/slash-commands.js';
import { resolveCliBrandProfile } from './brand-profile.js';
import { colorEnabled, fitVisible, MARKERS, visibleWidth } from './terminal.js';

export const MENU_ROWS = 8;
export const PLACEHOLDER = 'Ask AgentSam to do anything';
const RESET = '\x1b[0m';
const TERMINAL_FOREGROUND = '\x1b[39m';
const hex = (h) => { const n = parseInt(h.replace('#', ''), 16); return `\x1b[38;2;${(n >> 16) & 255};${(n >> 8) & 255};${n & 255}m`; };
const paint = (text, code, color) => (color ? code + text + RESET : text);
const strip = (s) => s.replace(/\x1b\[[0-9;?]*[A-Za-z]/g, '');

export function matchSlash(query, commands = SLASH_COMMANDS) {
  const q = String(query || '').toLowerCase();
  if (!q.startsWith('/') || /\s/.test(q)) return [];
  const starts = commands.filter((c) => c.cmd.startsWith(q));
  const contains = commands.filter((c) => !c.cmd.startsWith(q) && (c.cmd.includes(q.slice(1)) || String(c.description).toLowerCase().includes(q.slice(1))));
  return q === '/' ? orderByGroup(commands) : [...starts, ...contains];
}

/** Window of `rows` items that always contains `selected`. */
export function windowFor(total, selected, rows = MENU_ROWS, offset = 0) {
  if (total <= rows) return 0;
  let start = Math.min(offset, total - rows);
  if (selected < start) start = selected;
  if (selected >= start + rows) start = selected - rows + 1;
  return Math.max(0, Math.min(start, total - rows));
}

export function renderStatusLine({ model = 'auto', cwd = '', reasoning, processing, cols = 80, color = true, brand: brandInput = null } = {}) {
  const brand = resolveCliBrandProfile(brandInput);
  const origin = '  ' + [model, reasoning && reasoning !== 'auto' ? 'effort ' + reasoning : '', processing && processing !== 'default' ? processing : '', cwd].filter(Boolean).join(' · ');
  // A split-pane terminal should prioritize actual execution context over
  // instructional chrome. Choose the fullest hint that leaves that context
  // intact, then fall back to a compact keyboard hint at small widths.
  const hints = ['← agent prompt · ? for shortcuts  ', '/ · ?  ', '?  '];
  const right = hints.find(hint => visibleWidth(origin) + visibleWidth(hint) + 2 <= cols)
    || (cols >= 24 ? '?  ' : '');
  const left = fitVisible(origin, Math.max(0, cols - visibleWidth(right) - (right ? 2 : 0)));
  const gap = Math.max(0, cols - visibleWidth(left) - visibleWidth(right));
  return paint(left, hex(brand.accent || PALETTE.teal300), color) + ' '.repeat(gap) + paint(right, TERMINAL_FOREGROUND, color);
}

export function renderSlashMenu({ items, selected = 0, offset = 0, cols = 80, rows = MENU_ROWS, color = true, brand: brandInput = null }) {
  if (!items.length) return [paint('  No matching commands', TERMINAL_FOREGROUND, color)];
  const brand = resolveCliBrandProfile(brandInput);
  const accent = brand.accent || PALETTE.teal300;
  const start = windowFor(items.length, selected, rows, offset);
  const width = Math.min(Math.max(1, cols - 4), Math.max(...items.map((c) => visibleWidth(c.cmd))) + 2);
  const out = items.slice(start, start + rows).map((c, i) => {
    const active = start + i === selected;
    const label = i === 0 || commandGroupLabel(items[start + i - 1]) !== commandGroupLabel(c) ? commandGroupLabel(c) : '';
    const showLabel = Boolean(label && cols - width - visibleWidth(label) >= 16);
    const room = Math.max(0, cols - width - 4 - (showLabel ? visibleWidth(label) + 2 : 0));
    const desc = fitVisible(c.description, room);
    const cmd = fitVisible(c.cmd, width);
    const body = (active ? ' ' + MARKERS.active + ' ' : '   ') + cmd + ' '.repeat(Math.max(0, width - visibleWidth(cmd))) + desc;
    let line = showLabel ? body + ' '.repeat(Math.max(0, cols - visibleWidth(body) - visibleWidth(label) - 2)) + label : body;
    line = fitVisible(line, Math.max(1, cols - 1));
    if (!active || !color) return paint(line, TERMINAL_FOREGROUND, color);
    // Inverse allows the terminal theme to keep text/background legible while
    // filling the complete highlighted row. Retain the marker in plain mode.
    return paint(line + ' '.repeat(Math.max(0, cols - 1 - visibleWidth(line))), hex(accent) + '\x1b[1;7m', true);
  });
  if (items.length > rows) out.push(paint(fitVisible('  ' + (selected + 1) + '/' + items.length + ' · ↑↓ scroll · tab complete · esc close', cols), TERMINAL_FOREGROUND, color));
  return out;
}

export const SHORTCUT_COLUMNS = Object.freeze([
  { title: 'Compose', rows: [['/', 'slash commands'], ['?', 'keyboard shortcuts'], ['← (empty)', 'compose an agent goal'], ['↑ / ↓', 'input history']] },
  { title: 'Edit', rows: [['ctrl+a / ctrl+e', 'start / end of line'], ['ctrl+u / ctrl+k', 'delete to start / end'], ['ctrl+w', 'delete previous word'], ['ctrl+l', 'clear screen']] },
  { title: 'Session', rows: [['enter', 'send'], ['esc', 'close menu / panel'], ['ctrl+c', 'cancel line · twice to exit'], ['/exit', 'leave AgentSam']] },
]);

function wrapNames(names, width) {
  const rows = [];
  let row = '';
  for (const name of names) {
    if (row && row.length + 2 + name.length > width) { rows.push(row); row = name; }
    else row = row ? row + '  ' + name : name;
  }
  if (row) rows.push(row);
  return rows;
}

export function renderShortcutsPanel({ color = true, brand: brandInput = null, commands = SLASH_COMMANDS, cols = 100 } = {}) {
  const brand = resolveCliBrandProfile(brandInput);
  const accent = brand.accent || PALETTE.teal300;
  const dim = hex(PALETTE.dim);
  const lines = [paint('  Keyboard shortcuts', hex(accent), color)];
  if (cols >= 150) {
    const colW = Math.floor((cols - 4) / 3);
    lines.push('', SHORTCUT_COLUMNS.map((c) => paint(('  ' + c.title).padEnd(colW), '\x1b[1m', color)).join(''));
    const height = Math.max(...SHORTCUT_COLUMNS.map((c) => c.rows.length));
    for (let i = 0; i < height; i += 1) {
      lines.push(SHORTCUT_COLUMNS.map((c) => {
        const row = c.rows[i];
        if (!row) return ' '.repeat(colW);
        const key = ('  ' + row[0]).padEnd(19);
        return paint(key, hex(accent), color) + paint(String(row[1]).replaceAll('AgentSam', brand.name).slice(0, colW - 19).padEnd(colW - 19), dim, color);
      }).join(''));
    }
  } else {
    for (const col of SHORTCUT_COLUMNS) {
      lines.push('', paint('  ' + col.title, '\x1b[1m', color));
      for (const [key, what] of col.rows) lines.push('    ' + paint(key.padEnd(18), hex(accent), color) + paint(String(what).replaceAll('AgentSam', brand.name), dim, color));
    }
  }
  lines.push('', paint('  Commands', '\x1b[1m', color) + paint('  type / for the picker with descriptions', dim, color));
  const groups = groupSlashCommands(commands);
  const labelW = Math.max(14, ...groups.map((g) => g.label.length)) + 4;
  for (const group of groups) {
    if (cols < labelW + 24) {
      lines.push('  ' + paint(group.label, hex(accent), color));
      for (const row of wrapNames(group.commands.map((c) => c.cmd), Math.max(1, cols - 4))) lines.push('    ' + paint(row, dim, color));
      continue;
    }
    const rows = wrapNames(group.commands.map((c) => c.cmd), Math.max(20, cols - labelW - 2));
    rows.forEach((row, n) => lines.push('  ' + paint((n ? '' : group.label).padEnd(labelW - 2), hex(accent), color) + paint(row, dim, color)));
  }
  if (!commands.some((c) => c.lane === 'skills' && !SLASH_COMMANDS.some((builtin) => builtin.cmd === c.cmd))) {
    lines.push('  ' + paint('Skills'.padEnd(labelW - 2), hex(accent), color) + paint('none yet · add one with: agentsam skill create <id>', dim, color));
  }
  return lines.map((line) => visibleWidth(line) <= cols ? line : fitVisible(strip(line), cols));
}

/** Prompt string: product-accent chevron; placeholder text is drawn separately. */
export function renderInputPrompt({ color = true, brand: brandInput = null } = {}) {
  const brand = resolveCliBrandProfile(brandInput);
  return paint('› ', hex(brand.accent || PALETTE.teal300), color);
}

/**
 * Wraps rl._ttyWrite (same pattern as installPasteCollapse). Returns an uninstall fn.
 * getStatus() -> { model, cwd }.
 */
export function installPromptBox(rl, { output = process.stdout, getStatus = () => ({}), commands = SLASH_COMMANDS, color = colorEnabled({ tty: output.isTTY !== false }), brand: brandInput = null } = {}) {
  if (!rl || rl.terminal === false || typeof rl._ttyWrite !== 'function') return { uninstall() {}, redraw() {}, suspend() {}, resume() {} };
  const brand = resolveCliBrandProfile(brandInput);
  const placeholder = brand.prompt || PLACEHOLDER;
  const original = rl._ttyWrite.bind(rl);
  const state = { items: [], selected: 0, offset: 0, panel: false, suspended: false };
  const cols = () => output.columns || 80;
  const col = () => { try { return rl.getCursorPos().cols + 1; } catch { return 1; } };

  function below(lines) {
    let seq = '\n\r\x1b[0J';
    for (const [i, line] of lines.entries()) seq += (i ? '\n\r' : '') + line;
    const up = Math.max(1, lines.length);
    output.write(`${seq}\x1b[${up}A\x1b[${col()}G`);
  }
  function redraw() {
    if (state.suspended) return; // selector owns input; no stale status redraws
    const status = renderStatusLine({ ...getStatus(), cols: cols(), color, brand });
    const typing = /^\/[^\s]+$/.test(rl.line);
    const lines = state.panel ? renderShortcutsPanel({ color, brand, commands, cols: cols() })
      : state.items.length ? renderSlashMenu({ items: state.items, selected: state.selected, offset: state.offset, cols: cols(), color, brand })
        : typing ? renderSlashMenu({ items: [], cols: cols(), color, brand }) : [];
    below([status, ...lines]);
    if (!rl.line) {
      const text = paint(placeholder, TERMINAL_FOREGROUND, color);
      output.write(`${text}\x1b[${placeholder.length}D`);
    } else output.write('\x1b[0K');
  }
  const searchable = [...commands, ...CATALOG_SLASH_COMMANDS.filter((entry) => !commands.some((existing) => existing.cmd === entry.cmd))];
  function refreshMenu() {
    state.items = rl.line.startsWith('/') ? matchSlash(rl.line, rl.line === '/' ? commands : searchable) : [];
    state.selected = Math.min(state.selected, Math.max(0, state.items.length - 1));
    state.offset = windowFor(state.items.length, state.selected, MENU_ROWS, state.offset);
  }
  const closeMenu = () => { state.items = []; state.selected = 0; state.offset = 0; state.panel = false; };
  const setLine = (line) => { rl.line = line; rl.cursor = line.length; rl._refreshLine?.(); };

  rl._ttyWrite = (s, key) => {
    const name = key?.name;
    const menuOpen = state.items.length > 0 && rl.line.startsWith('/');
    if (state.panel) {
      closeMenu();
      if (name === 'escape' || s === '?') { redraw(); return undefined; }
    }
    if (menuOpen && (name === 'up' || name === 'down')) {
      const n = state.items.length;
      state.selected = (state.selected + (name === 'down' ? 1 : n - 1)) % n;
      state.offset = windowFor(n, state.selected, MENU_ROWS, state.offset);
      redraw();
      return undefined;
    }
    if (menuOpen && name === 'tab') { setLine(`${state.items[state.selected].cmd} `); closeMenu(); redraw(); return undefined; }
    if (menuOpen && name === 'escape') { closeMenu(); redraw(); return undefined; }
    if (menuOpen && (name === 'return' || name === 'enter') && !/\s/.test(rl.line)) {
      const pick = state.items[state.selected]?.cmd;
      if (pick) setLine(pick);
      closeMenu();
      output.write('\n\r\x1b[0J\x1b[1A');
      return original(s, key);
    }
    if (name === 'return' || name === 'enter') {
      closeMenu();
      output.write('\n\r\x1b[0J\x1b[1A');
      return original(s, key);
    }
    if (!rl.line && s === '?') { state.panel = true; redraw(); return undefined; }
    if (!rl.line && name === 'left') { setLine('/agent '); closeMenu(); redraw(); return undefined; }
    const result = original(s, key);
    refreshMenu();
    redraw();
    return result;
  };
  const onResize = () => { refreshMenu(); redraw(); };
  output.on?.('resize', onResize);
  return {
    uninstall() { output.off?.('resize', onResize); rl._ttyWrite = original; try { output.write('\n\r\x1b[0J\x1b[1A'); } catch { /* ignore */ } },
    redraw: () => { refreshMenu(); redraw(); },
    suspend() {
      if (state.suspended) return;
      state.suspended = true; closeMenu();
      try { output.write('\n\r\x1b[0J\x1b[1A\r\x1b[0K'); } catch { /* ignore */ }
    },
    resume() {
      if (!state.suspended) return; // resume exactly once
      state.suspended = false; refreshMenu(); redraw();
    },
    get suspended() { return state.suspended; },
  };
}

export { strip as stripAnsi };
