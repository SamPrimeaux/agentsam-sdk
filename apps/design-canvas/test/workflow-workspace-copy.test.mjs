import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

const source = await readFile(new URL('../src/WorkflowWorkspace.tsx', import.meta.url), 'utf8');

test('workflow workspace copy describes saved workspace drafts, not device-only storage', () => {
  assert.match(source, /Workflow storage is unavailable/);
  assert.match(source, /Your saved workflow drafts will appear here/);
  assert.doesNotMatch(source, /Local workflow storage is unavailable|on this device/);
});
