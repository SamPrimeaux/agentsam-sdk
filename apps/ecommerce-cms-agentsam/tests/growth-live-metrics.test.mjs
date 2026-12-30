import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { JSDOM } from 'jsdom';
import { getAttributionMetrics } from '../backend/lib/attribution.js';

const html = readFileSync(new URL('../frontend/static/partials/growth-app.html', import.meta.url), 'utf8');
const js = readFileSync(new URL('../frontend/static/js/growth.js', import.meta.url), 'utf8');
const css = readFileSync(new URL('../frontend/static/css/growth.css', import.meta.url), 'utf8');

test('Growth traffic starts neutral and renders measured whole-session shares, then resets stale data', () => {
  const dom = new JSDOM(html, { runScripts: 'outside-only' });
  try {
    dom.window.eval(js + ';window.testPaint = paintMetrics;');
    const app = dom.window.document.querySelector('#fnfGrowthApp');
    const bar = app.querySelector('.fnf-traffic-bar');
    const widths = () => Array.from(bar.children, segment => segment.style.width);
    assert.equal(bar.dataset.state, 'unavailable');
    assert.doesNotMatch(css, /grid-template-columns:\s*82%\s+18%/);
    assert.match(css, /\.fnf-growth-app \[hidden\]\s*\{\s*display: none !important/);
    dom.window.testPaint(app, { total_sessions: 10, direct_sessions: 2, organic_sessions: 3, channel_breakdown: [{source: 'direct', sessions: 2}] });
    assert.deepEqual(widths(), ['20%', '30%', '50%']);
    assert.equal(bar.dataset.state, 'ready');
    assert.equal(app.querySelector('[data-growth="other-sessions"]').textContent, '5');
    assert.equal(app.querySelector('.fnf-source').hidden, false);
    dom.window.testPaint(app, { total_sessions: 0, direct_sessions: 0, organic_sessions: 0, channel_breakdown: [] });
    assert.deepEqual(widths(), ['0%', '0%', '0%']);
    assert.equal(bar.dataset.state, 'empty');
    assert.equal(app.querySelector('[data-growth-traffic-status]').hidden, false);
    assert.equal(app.querySelector('.fnf-source').hidden, true);
    dom.window.testPaint(app, { total_sessions: 10, direct_sessions: null, organic_sessions: 3 });
    assert.equal(bar.dataset.state, 'unavailable');
    assert.deepEqual(widths(), ['0%', '0%', '0%']);
    dom.window.testPaint(app, { total_sessions: 3, direct_sessions: 2, organic_sessions: 2 });
    assert.equal(bar.dataset.state, 'unavailable');
    dom.window.testPaint(app);
    assert.equal(app.querySelector('[data-growth="total-sessions"]').textContent, '—');
  } finally { dom.window.close(); }
});

test('Attribution does not infer direct traffic, invent zeros for failed queries, or count another account’s campaign conversions', async () => {
  const calls = [];
  const DB = { prepare(sql) {
    const row = { sql, binds: [] }; calls.push(row);
    return { bind(...binds) { row.binds = binds; return this; },
      async first() {
        if (sql.includes('attribution_visits')) return { n: 9 };
        if (sql.includes('FROM orders')) {
          assert.match(sql, /c\.id = o\.campaign_id AND c\.account_id = \?/);
          return { n: 2 };
        }
        throw new Error('attribution service unavailable');
      },
      async all() { return { results: [{ source: 'social', sessions: 4 }, { source: 'google', sessions: 3 }, { source: 'newsletter', sessions: 2 }] }; },
    };
  } };
  const metrics = await getAttributionMetrics({ DB }, 'account-one');
  assert.equal(metrics.total_sessions, 9);
  assert.equal(metrics.direct_sessions, 0);
  assert.equal(metrics.organic_sessions, 3);
  assert.equal(metrics.attributed_conversions, 2);
  assert.equal(metrics.attributed_revenue_cents, null);
  assert.ok(calls.every(row => row.binds.length === 1 && row.binds[0] === 'account-one'));
  const unavailable = await getAttributionMetrics({ DB: { prepare() { return { bind() { return this; },
    async first() { throw Error('offline'); }, async all() { throw Error('offline'); } }; } } }, 'account-one');
  assert.equal(unavailable.total_sessions, null);
  assert.equal(unavailable.direct_sessions, null);
  assert.equal(unavailable.organic_sessions, null);
  assert.equal(unavailable.channel_breakdown, null);
});
