import assert from 'node:assert/strict';
import test from 'node:test';
import { fillDays, opName, shortImage } from '../dist/frontend/format.js';
import { healthDashboardSpec } from '../dist/frontend/specs.js';

test('missing days are filled so the time axis is evenly spaced', () => {
  const out = fillDays([{ day: '2026-12-19', n: 1 }, { day: '2026-12-22', n: 2 }], (r) => r.day, (day) => ({ day, n: 0 }));
  assert.deepEqual(out.map((r) => r.n), [1, 0, 0, 2]);
  const hourly = [{ day: '2026-12-19 01:00' }, { day: '2026-12-19 05:00' }];
  assert.equal(fillDays(hourly, (r) => r.day, () => null), hourly);
});

test('operation names do not repeat the domain and images are readable', () => {
  assert.equal(opName('runtime', 'runtime.verify'), 'runtime.verify');
  assert.equal(opName('tools', 'agentsam.rc.fs.read'), 'tools.agentsam.rc.fs.read');
  assert.equal(shortImage(`registry.cloudflare.com/${'a'.repeat(32)}/worker@sha256:${'b'.repeat(64)}`), `worker@sha256:${'b'.repeat(12)}`);
});

test('a connected account with no dataset is not told to connect, and zero usage beside running containers is omitted', () => {
  const spec = healthDashboardSpec({
    ok: true, range: '30d', generatedAt: '',
    edge: { available: true, requests: 10, errors: 0, errorRate: 0, byStatus: [] },
    app: { available: true, totals: { events: 1, failures: 0, successes: 1, costUsd: null, avgDurationMs: null }, operations: [], failures: [] },
    cloudflare: { available: true, containers: [{ id: 'a', name: 'w', image: null, instancesActive: 3, instancesAssigned: 3, observabilityLogs: true }],
      containerUsage: { instances: 0, vcpus: 0, memoryMib: 0, diskMb: 0 }, durableObjects: null, workers: [], packs: [] },
  });
  assert.equal(spec.kpis[3].value, '—');
  assert.match(spec.kpis[3].hint, /no data/);
  assert.equal(spec.notes.length, 1);
});
