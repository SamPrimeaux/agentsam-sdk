import assert from 'node:assert/strict';
import test from 'node:test';
import { assertAnalyticsShape, fetchAgentSamAnalytics } from '../dist/client/index.js';
import { healthDashboardSpec, healthSpec, overviewSpec, toolsSpec, performanceSpec, scoresSpec, usageSpec } from '../dist/frontend/specs.js';
import { sampleSpec } from '../dist/frontend/sample.js';
import { tableToCsv } from '../dist/frontend/dashboard.js';

const summary = { total_events: 10, successful_events: 9, failed_events: 1, success_rate: 0.9, total_cost_usd: 0.5, average_duration_ms: 120, total_retries: 2 };

test('a different service answering the health path is rejected by name, not crashed on', async () => {
  // the platform dashboard shape owns /health-dashboard; it has no `summary`
  const foreign = { app: 'cms', sections: [] };
  assert.throws(() => assertAnalyticsShape('health', foreign), /analytics_shape_mismatch:health/);
  const fetchImpl = async () => new Response(JSON.stringify(foreign), { status: 200, headers: { 'content-type': 'application/json' } });
  await assert.rejects(fetchAgentSamAnalytics('health', '30d', { fetchImpl }), /analytics_shape_mismatch:health/);
  assert.doesNotThrow(() => assertAnalyticsShape('health', { summary }));
});

test('every section has a shape requirement that matches its read model', () => {
  assert.doesNotThrow(() => assertAnalyticsShape('overview', { summary }));
  assert.doesNotThrow(() => assertAnalyticsShape('usage', { totals: {} }));
  assert.doesNotThrow(() => assertAnalyticsShape('performance', { operations: [] }));
  assert.doesNotThrow(() => assertAnalyticsShape('scores', { families: [] }));
  assert.doesNotThrow(() => assertAnalyticsShape('tool-usage', { totals: {} }));
  for (const s of ['overview', 'usage', 'performance', 'health', 'scores', 'tool-usage']) {
    assert.throws(() => assertAnalyticsShape(s, null), /analytics_shape_mismatch/);
  }
});

test('read models map to dashboards without throwing on empty periods', () => {
  const overview = overviewSpec({ range: '30d', generated_at: '', summary, timeline: [], top_operations: [] });
  assert.equal(overview.kpis.length, 4);
  assert.equal(overview.chart.labels.length, 0);
  assert.equal(overview.tables[0].rows.length, 0);
  const health = healthSpec({ range: '30d', generated_at: '', summary, failure_clusters: [], recent_failures: [] });
  assert.equal(health.kpis[0].value, '90.0%');
  const perf = performanceSpec({ range: '30d', generated_at: '', operations: [] });
  assert.equal(perf.chart, undefined);
  const scores = scoresSpec({ range: '30d', generated_at: '', families: [] });
  assert.equal(scores.kpis[0].value, '—');
});

test('overview success series never goes negative and uses summed duration per event', () => {
  const spec = overviewSpec({ range: '7d', generated_at: '', summary,
    timeline: [{ bucket: '2026-12-18', events: 4, failures: 1, cost_usd: 0.1, duration_ms: 400 }, { bucket: '2026-12-19', events: 0, failures: 0, cost_usd: 0, duration_ms: 0 }],
    top_operations: [] });
  assert.deepEqual(spec.chart.series[0].data, [3, 0]);
  assert.deepEqual(spec.kpis[3].trend, [100, 0]);
});

test('usage and tools dashboards reflect the real totals', () => {
  const usage = usageSpec({ range: '30d', generated_at: '',
    totals: { input_tokens: 1000, cached_input_tokens: 250, cache_write_tokens: 0, output_tokens: 500, reasoning_tokens: 0, total_cost_usd: 1.5 },
    workers_ai: { source: '', pricing_source: '', pricing_as_of: 'today', usd_per_1000_neurons: 0, daily_free_neurons: null, total_neurons: 10, cache_savings_neurons: 1, cache_write_tokens: 0, conversion_tokens: 0, unpriced_requests: 0, paid_billing_method_required_requests: 0, billing_gate_unknown_requests: 0, estimated_gross_cost_usd: 0, estimated_paid_plan_overage_neurons: null, estimated_paid_plan_overage_cost_usd: null, billing_note: 'note', daily: [] },
    by_provider_model: [{ provider: 'p', model_key: 'm', samples: 3, input_tokens: 1000, cached_input_tokens: 250, cache_write_tokens: 0, output_tokens: 500, reasoning_tokens: 0, total_cost_usd: 1.5, total_neurons: 0, cache_savings_neurons: 0, conversion_tokens: 0, unpriced_requests: 0, requires_paid_billing_method: 0, billing_gate_unknown_requests: 0 }] });
  assert.equal(usage.kpis[0].value, '1.5K');
  assert.equal(usage.kpis[2].value, '25.0%');
  assert.equal(usage.chart, undefined);
  const tools = toolsSpec({ schema: 'agentsam.tool-usage.v2', range: '30d', generated_at: '', source: 'agentsam_tool_call_log', scope: 'authenticated_account',
    coverage: { first_event_unix: null, last_event_unix: null, measured_calls: 0 },
    totals: { calls: 0, successes: 0, failures: 0, success_rate: null, average_duration_ms: null, recorded_cost_usd: 0 }, by_tool: [], by_day: [] });
  assert.equal(tools.kpis[0].label, 'Measured calls');
  assert.equal(tools.tables[0].rows.length, 0);
});

test('sample dashboards exist for every section and are always labelled sample', () => {
  for (const s of ['overview', 'usage', 'tools', 'performance', 'health', 'scores', 'finance', 'security']) {
    const spec = sampleSpec(s);
    assert.equal(spec.sample, true, s);
    assert.ok(spec.kpis.length >= 3, s);
    assert.ok(spec.tables.length >= 1, s);
  }
});

test('csv export escapes quotes, commas and newlines and flattens child rows', () => {
  const csv = tableToCsv({ id: 't', label: 't', columns: [{ label: 'A' }, { label: 'B' }], rows: [
    { cells: ['x,y', { kind: 'pill', value: 'say "hi"', tone: 'ok' }], children: [{ cells: ['child', 2] }] }] });
  assert.equal(csv, 'A,B\n"x,y","say ""hi"""\nchild,2');
});

test('usage spec survives a workers_ai model without daily rows (undefined length crash)', () => {
  const spec = usageSpec({
    range: '30d', generated_at: '',
    totals: { input_tokens: 10, output_tokens: 5, reasoning_tokens: 0, cached_input_tokens: 0, total_cost_usd: 0.01 },
    by_provider_model: undefined,
    workers_ai: { total_neurons: 0, estimated_gross_cost_usd: 0, cache_savings_neurons: 0, estimated_paid_plan_overage_cost_usd: null, unpriced_requests: 0, paid_billing_method_required_requests: 0, pricing_as_of: '2026-12-22', billing_note: '' },
  });
  assert.equal(spec.chart, undefined);
  assert.equal(spec.tables[0].rows.length, 0);
});

test('health dashboard maps containers, Durable Objects, packs and connect actions', () => {
  const spec = healthDashboardSpec({
    ok: true, range: '30d', generatedAt: '',
    edge: { available: true, requests: 200, errors: 10, errorRate: 5, byStatus: [] },
    app: { available: true, totals: { events: 3, failures: 0, successes: 3, costUsd: 0.005, avgDurationMs: 150 }, operations: [], failures: [] },
    cloudflare: {
      available: true,
      containers: [{ id: 'a', name: 'agentsam-go-worker', image: 'img:latest', instancesActive: 1, instancesAssigned: 1, observabilityLogs: true }],
      containerUsage: { instances: 1, vcpus: 0.5, memoryMib: 512, diskMb: 1024 },
      durableObjects: { requests: 107, errors: 6, rowsRead: 119, rowsWritten: 4, byScript: [{ script: 'agentsam-go-worker', requests: 107, errors: 6, rowsRead: 119, rowsWritten: 4, activeTimeSeconds: 543 }] },
      workers: [{ script: 'agentsam-sdk', requests: 500, errors: 2, subrequests: 40, wallTimeMs: 74000 }],
      packs: [
        { key: 'cloudflare-developer-platform', label: 'Developer Platform', description: '', connected: true, enabled: true, health: 'healthy', grantedScopes: 65, capabilities: ['cloudflare.containers'], connectHref: null },
        { key: 'cloudflare-ai-services', label: 'AI Services', description: 'Workers AI', connected: false, enabled: false, health: 'unknown', grantedScopes: 0, capabilities: [], connectHref: '/api/connections/cloudflare/start?packs=cloudflare-ai-services' },
      ],
    },
  });
  assert.equal(spec.tables.find((t) => t.id === 'containers').rows.length, 1);
  assert.equal(spec.tables.find((t) => t.id === 'durable-objects').rows.length, 1);
  assert.equal(spec.tables.find((t) => t.id === 'cloudflare-packs').rows.length, 2);
  assert.ok(spec.actions.some((a) => a.label === 'Connect AI Services'));
});

test('health dashboard without a grant renders a connect button, not a dead label', () => {
  const spec = healthDashboardSpec({
    ok: true, range: '30d', generatedAt: '',
    edge: { available: false, requests: null, errors: null, errorRate: null, byStatus: [], connect: { label: 'Connect Cloudflare', href: '/admin/settings/integrations?capabilities=cloudflare.containers,cloudflare.analytics', detail: 'Authorize' } },
    app: { available: true, totals: { events: 0, failures: 0, successes: 0, costUsd: null, avgDurationMs: null }, operations: [], failures: [] },
    cloudflare: { available: false, containers: [], containerUsage: null, durableObjects: null, workers: [], connect: { label: 'Connect Cloudflare', href: '/admin/settings/integrations?capabilities=cloudflare.containers,cloudflare.analytics', detail: 'Authorize' }, packs: [] },
  });
  assert.equal(spec.actions.length, 1);
  assert.match(spec.actions[0].href, /capabilities=cloudflare\.containers/);
});

test('tools dashboard accepts server bucket rows without day/cache_hits (live crash regression)', () => {
  const tools = toolsSpec({ schema: 'agentsam.tool-usage.v2', range: '30d', generated_at: '', source: 'agentsam_tool_call_log', scope: 'authenticated_account',
    coverage: { measured_calls: 3 },
    totals: { calls: 3, successes: 2, failures: 1, success_rate: 2/3, average_duration_ms: 10, recorded_cost_usd: 0 },
    by_tool: [{ tool_key: 'catalog.search', calls: 3, successes: 2, failures: 1, average_duration_ms: 10, recorded_cost_usd: 0 }],
    by_day: [{ bucket: '2026-12-22', calls: 3, successes: 2, failures: 1 }] });
  assert.deepEqual(tools.chart.labels, ['Dec 22']);
  assert.equal(tools.tables[0].rows.length, 1);
});


test('unavailable health sources never appear as measured zeroes or an empty healthy inventory', () => {
  const spec = healthDashboardSpec({
    ok: true, range: '30d', generatedAt: '',
    edge: { available: false, requests: null, errors: null, errorRate: null, byStatus: [], reason: 'transport_unavailable' },
    app: { available: false, totals: { events: 0, failures: 0, successes: 0, costUsd: null, avgDurationMs: null }, operations: [], failures: [] },
    cloudflare: { available: false, containers: [], containerUsage: null, durableObjects: null, workers: [], reason: 'provider_unavailable', packs: [] },
  });
  assert.ok(spec.kpis.every((kpi) => kpi.value === 'Unavailable'));
  assert.equal(spec.tables.find(t => t.id === 'containers').empty.title, 'Container inventory unavailable');
  assert.equal(spec.tables.find(t => t.id === 'recent').empty.title, 'App failure evidence unavailable');
  assert.equal(spec.actions.length, 0);
});
