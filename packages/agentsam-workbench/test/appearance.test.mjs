import test from 'node:test';
import assert from 'node:assert/strict';
import * as dist from '../dist/shell/appearance.mjs';
import * as source from '../src/shell/appearance.mjs';

test('portable workbench appearance is built from its canonical source', () => {
  assert.deepEqual(Object.keys(dist).sort(), Object.keys(source).sort());
  for (const theme of ['light','dark']) {
    assert.deepEqual(dist.projectStudioShellAppearance(null,{theme}),source.projectStudioShellAppearance(null,{theme}));
  }
  assert.equal(dist.FIRST_PAINT_BOOTSTRAP_SCRIPT, source.FIRST_PAINT_BOOTSTRAP_SCRIPT);
});

test('text on a themed accent is readable and never borrows the page text color', () => {
  const themed = (cssVars) => source.projectStudioShellAppearance({ themeFamily: 'dark', cssVars }, {}).tokens;
  const pale = themed({ '--accent': '#a2bbe3', '--text-primary': '#d6dcf5' });
  assert.equal(pale['accent-foreground'], '#000000');
  assert.equal(themed({ '--accent': '#1c2f55', '--text-primary': '#d6dcf5' })['accent-foreground'], '#ffffff');
  assert.equal(themed({ '--accent': '#a2bbe3', '--on-accent': '#102040' })['accent-foreground'], '#102040');
});
