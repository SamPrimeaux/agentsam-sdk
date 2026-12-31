import test from 'node:test';
import assert from 'node:assert/strict';
import { COMPACT_MARK, HOME_RESERVED_ROWS, pickMark, renderHomeScreen } from '../../src/ui/home-screen.js';
import { PRIMETECH_MARK } from '../../src/ui/brand/primetech-mark.generated.js';
import { AGENTSAM_MARK } from '../../src/ui/brand/agentsam-mark.generated.js';
import { getCliCommand } from '../../src/cli/command-catalog.js';

const strip = (text) => text.replace(/\x1b\[[0-9;]*m/g, '');

test('home mark adapts without scaling to the largest available logo', () => {
  assert.equal(pickMark(177, 92), AGENTSAM_MARK.medium);
  assert.equal(pickMark(120, 40), AGENTSAM_MARK.medium);
  assert.equal(pickMark(80, 24), AGENTSAM_MARK.small);
  assert.equal(pickMark(40, 12), null);
  assert.ok(COMPACT_MARK[0].length / 177 <= 0.16);
  assert.ok(COMPACT_MARK.length / 92 <= 0.12);
});

test('home screen fills every row above the prompt area and centers the mark', () => {
  for (const [cols, rows] of [[177, 92], [120, 40], [80, 24]]) {
    const out = renderHomeScreen({ version: '9.9.9', cwd: '~/demo', branch: 'main', cols, rows, color: false });
    const lines = out.replace(/\n$/, '').split('\n');
    assert.equal(lines.length, rows - HOME_RESERVED_ROWS, `${cols}x${rows}`);
    assert.ok(lines.every((line) => line.length <= cols));
    const mark = pickMark(cols, rows);
    const first = lines.find((line) => line.includes(mark[0].trim()));
    assert.equal(first.length - first.trimStart().length >= Math.floor((cols - mark[0].length) / 2), true);
  }
});

test('idle artwork has a restrained theme tone and preserves the exact authored mark', () => {
  const out = renderHomeScreen({ version: '2.6.24', cwd: '~/demo', cols: 100, rows: 30 });
  assert.match(out, /\x1b\[38;2;136;136;136m/);
  assert.doesNotMatch(out, /\x1b\[38;2;34;211;200m/);
  const mark = pickMark(100, 30);
  for (const row of mark) assert.ok(strip(out).includes(row));
});

test('plain output carries no escape codes and names the product and version', () => {
  const out = renderHomeScreen({ version: '1.2.3', cwd: '~/demo', cols: 100, rows: 30, color: false });
  assert.equal(out.includes('\x1b'), false);
  assert.match(out, /AgentSam \(v1\.2\.3\)/);
  assert.match(strip(renderHomeScreen({ version: '1.2.3', cwd: '~/demo', cols: 100, rows: 30 })), /~\/demo/);
});

test('desktop app is open; old studio product spelling is not discoverable', () => {
  assert.equal(getCliCommand('open')?.id, 'open');
  assert.equal(getCliCommand('desktop')?.id, 'open');
  assert.equal(getCliCommand('studio'), null);
  assert.equal(getCliCommand('local-studio'), null);
  assert.match(getCliCommand('open').summary, /AgentSam\.app/);
  assert.equal(getCliCommand('tui'), null);
});


test('home screen accepts the official PrimeTech mark and product identity', () => {
  const mark = pickMark(177, 92, PRIMETECH_MARK, 18);
  assert.equal(mark.length, 9);
  assert.equal(mark[0].length, 18);
  assert.ok(mark.some((row) => /[█▛▜▙▟]/.test(row)));
  const rendered = renderHomeScreen({
    version: '2.6.19',
    cwd: '~/agentsam-sdk',
    cols: 177,
    rows: 92,
    color: false,
    brand: 'primetech',
  });
  assert.match(rendered, /PrimeTech/);
});

test('InnerAnimalMedia profile does not invent a terminal logo without a registered vector mark', () => {
  const rendered = renderHomeScreen({
    version: '2.6.19',
    cwd: '~/agentsam-sdk',
    cols: 177,
    rows: 92,
    color: false,
    brand: 'inneranimalmedia',
  });
  assert.match(rendered, /InnerAnimalMedia/);
  assert.doesNotMatch(rendered, /[█▛▜▙▟]/);
});
