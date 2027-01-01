import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import { createCommandHookAdapter } from '../src/adapters/command.js';

const fixtures = JSON.parse(await readFile(new URL('../bindings/rust/tests/fixtures/command-conformance.json', import.meta.url), 'utf8'));
for (const fixture of fixtures) {
  test(`portable command fixture: ${fixture.id}`, { skip: process.platform === 'win32' }, async () => {
    const handler = createCommandHookAdapter({
      command: '/bin/sh', args: ['-c', fixture.script],
      timeout_ms: fixture.timeout_ms, max_output_bytes: fixture.max_output_bytes,
    });
    const envelope = { schema: 'agentsam.hook.v1', hook: 'pre_tool_use', timestamp: 0, cwd: process.cwd(), invocation: {}, input: {} };
    if (fixture.error) {
      await assert.rejects(handler(envelope), (error) => error.message.startsWith(fixture.error));
    } else {
      assert.deepEqual(await handler(envelope), fixture.output);
    }
  });
}
