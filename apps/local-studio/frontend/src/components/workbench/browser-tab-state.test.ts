import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { SideTab } from '@inneranimalmedia/agentsam-local-shared';
import { patchBrowserTabUi } from './browser-tab-state.ts';
import { buildBrowserInstruction } from './browser-build-result.ts';

const tab = (id: string): SideTab => ({
  id, kind: 'browser', title: id, ephemeral: false, parentChatId: null, keptChatId: null,
  messages: [], url: 'https://example.test/' + id, srcdoc: null, fileId: null,
  history: [], historyIndex: -1, reportToLead: false,
});
test('build mode and preview are tab-scoped and persist across active-view remount', () => {
  const a = tab('a'), b = tab('b');
  const tabs = patchBrowserTabUi([a,b], 'a', { mode: 'build', previewOpen: true });
  assert.deepEqual(tabs[0]?.browserUi, { mode: 'build', previewOpen: true });
  assert.equal(tabs[0]?.url, a.url);
  assert.equal(tabs[1], b);
  const next = patchBrowserTabUi(tabs, 'b', { mode: 'explore' });
  assert.equal(next[0], tabs[0]);
  assert.equal(next[1]?.browserUi?.previewOpen, undefined);
});
test('build reference includes only the public page address, not query credentials', () => {
  const result = buildBrowserInstruction('Make a layout', null, 'https://example.test/page?secret=xyz#token');
  assert.match(result, /https:\/\/example\.test\/page/);
  assert.doesNotMatch(result, /secret=xyz|#token/);
  assert.doesNotMatch(buildBrowserInstruction('Make a layout', null, 'file:///private/key'), /file:\/\//);
});
