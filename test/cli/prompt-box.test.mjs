import test from 'node:test';
import assert from 'node:assert/strict';
import { matchSlash, windowFor, renderStatusLine, renderSlashMenu, renderShortcutsPanel, renderInputPrompt, stripAnsi, MENU_ROWS, PLACEHOLDER } from '../../src/ui/cli/prompt-box.js';

const cmds = Array.from({ length: 20 }, (_, i) => ({ cmd: `/c${String(i).padStart(2, '0')}`, description: `desc ${i}` }));

test('slash matching: prefix first, bare slash lists all, args disable the menu', () => {
  assert.equal(matchSlash('/', cmds).length, 20);
  assert.deepEqual(matchSlash('/c0', cmds).map((c) => c.cmd).slice(0, 2), ['/c00', '/c01']);
  assert.deepEqual(matchSlash('/c01 foo', cmds), []);
  assert.deepEqual(matchSlash('hello', cmds), []);
});

test('menu shows exactly 8 rows and scrolls to keep the selection visible', () => {
  assert.equal(MENU_ROWS, 8);
  assert.equal(windowFor(20, 0), 0);
  assert.equal(windowFor(20, 9), 2);
  assert.equal(windowFor(20, 19), 12);
  const lines = renderSlashMenu({ items: cmds, selected: 9, offset: 0, color: false });
  const rows = lines.filter((l) => l.includes('/c'));
  assert.equal(rows.length, 8);
  assert.ok(rows.some((l) => l.includes('/c09')));
  assert.ok(!rows.some((l) => l.includes('/c00')));
  assert.match(lines.at(-1), /10\/20/);
});

test('status line: model and cwd left, hints right, fits the width', () => {
  const line = stripAnsi(renderStatusLine({ model: 'anthropic Claude Sonnet 5.5', cwd: '~/proj', cols: 100, color: false }));
  assert.match(line, /^  anthropic Claude Sonnet 5\.5 · ~\/proj\s+← agent prompt · \? for shortcuts\s*$/);
  assert.equal(line.length, 100);
  assert.match(renderStatusLine({ model: 'm', color: true }), /\x1b\[38;2;/);
});

test('split terminal keeps model and processing context ahead of shortcut copy', () => {
  const status = renderStatusLine({ model: 'meta:muse-spark-1.1', reasoning: 'high', processing: 'fast', cwd: '~', cols: 53, color: false });
  assert.match(status, /meta:muse-spark-1\.1 · effort high · fast · ~/);
  assert.doesNotMatch(status, /agent prompt/);
  assert.equal(status.length, 53);
  const narrow = renderStatusLine({ model: 'meta:muse-spark-1.1', cwd: '~', cols: 30, color: false });
  assert.match(narrow, /meta:muse-spark-1\.1 · ~/);
  assert.equal(narrow.length, 30);
});

test('shortcuts panel has three sections; prompt is a chevron; placeholder text', () => {
  const panel = stripAnsi(renderShortcutsPanel({ color: false }).join('\n'));
  for (const h of ['Compose', 'Edit', 'Session']) assert.match(panel, new RegExp(h));
  assert.equal(stripAnsi(renderInputPrompt()), '› ');
  assert.equal(PLACEHOLDER, 'Ask AgentSam to do anything');
});


test('prompt chrome adopts the selected product brand', async () => {
  const { renderInputPrompt, renderShortcutsPanel, renderStatusLine } = await import('../../src/ui/cli/prompt-box.js');
  const shortcuts = renderShortcutsPanel({ color: false, brand: 'primetech' }).join('\n');
  assert.match(shortcuts, /leave PrimeTech/);
  assert.doesNotMatch(shortcuts, /leave AgentSam/);
  assert.equal(renderInputPrompt({ color: false, brand: 'primetech' }), '› ');
  assert.match(renderStatusLine({ color: false, brand: 'primetech' }), /auto/);
});


test('bare slash lists commands in group order and labels each group once', async () => {
  const { SLASH_COMMANDS, groupSlashCommands, skillSlashCommands } = await import('../../src/lib/slash-commands.js');
  const items = matchSlash('/', SLASH_COMMANDS);
  assert.equal(items.length, SLASH_COMMANDS.length);
  assert.equal(items[0].lane, 'model');
  const labels = groupSlashCommands(SLASH_COMMANDS).map((g) => g.label);
  assert.deepEqual(labels.slice(0, 3), ['Model', 'Context', 'Agent']);
  assert.equal(new Set(labels).size, labels.length);
  const menu = stripAnsi(renderSlashMenu({ items, selected: 0, cols: 120, color: false }).join('\n'));
  assert.equal((menu.match(/Model\s*$/gm) || []).length, 1);
  const skill = skillSlashCommands([{ trigger: '/ship', description: 'Ship it\nmore' }, { trigger: '/model', description: 'dup' }, { trigger: 'bad' }]);
  assert.deepEqual(skill.map((c) => [c.cmd, c.description, c.lane]), [['/ship', 'Ship it', 'skills']]);
});

test('? panel lists every command by group, including skills, and says how to add one', async () => {
  const { SLASH_COMMANDS, skillSlashCommands } = await import('../../src/lib/slash-commands.js');
  const withSkill = [...SLASH_COMMANDS, ...skillSlashCommands([{ trigger: '/ship', description: 'Ship it' }])];
  const panel = stripAnsi(renderShortcutsPanel({ color: false, commands: withSkill, cols: 100 }).join('\n'));
  for (const label of ['Model', 'Context', 'Git', 'Account', 'Skills']) assert.match(panel, new RegExp(label));
  for (const cmd of ['/model', '/diff', '/whoami', '/ship']) assert.ok(panel.includes(cmd), cmd);
  assert.doesNotMatch(panel, /none yet/);
  const empty = stripAnsi(renderShortcutsPanel({ color: false, cols: 100 }).join('\n'));
  assert.match(empty, /agentsam skill create <id>/);
  const wide = stripAnsi(renderShortcutsPanel({ color: false, cols: 177 }).join('\n'));
  assert.match(wide, /Compose\s+Edit\s+Session/);
});
