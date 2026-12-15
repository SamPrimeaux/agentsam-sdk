import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

const migration = readFileSync(
  new URL('../migrations/1460_account_owned_work_planning.sql', import.meta.url),
  'utf8',
);

test('account-owned work-planning migration uses a D1-compatible retry-safe ownership guard', () => {
  assert.doesNotMatch(migration, /CREATE\s+TEMP\s+TABLE/i);
  assert.match(migration, /DROP\s+TABLE\s+IF\s+EXISTS\s+_agentsam_work_ownership_guard/i);
  assert.match(migration, /CREATE\s+TABLE\s+_agentsam_work_ownership_guard/i);
  assert.match(migration, /DROP\s+TABLE\s+_agentsam_work_ownership_guard/i);
});
