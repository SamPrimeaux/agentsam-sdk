import assert from 'node:assert/strict';
import test from 'node:test';
import { createSamOS } from '../../src/sam/os.js';
import { CORE_OPERATIONS } from '../../src/sam/packs/core.js';

test('every core operation declares a lane that SamOS can execute', async () => {
  const os = createSamOS();
  const signal = AbortSignal.abort();
  const withoutRunnableLane = [];

  for (const { id, execution } of CORE_OPERATIONS) {
    let hasRunnableLane = false;
    for (const lane of execution.lanes) {
      // SamOS checks lane support before cancellation and handler dispatch.
      const result = await os.execute(id, {}, { lane, signal });
      if (result.error?.code === 'sam_operation_cancelled') {
        hasRunnableLane = true;
        break;
      }
    }
    if (!hasRunnableLane) withoutRunnableLane.push(id);
  }

  assert.deepEqual(withoutRunnableLane, [], 'Core operations without a runnable lane');
});
