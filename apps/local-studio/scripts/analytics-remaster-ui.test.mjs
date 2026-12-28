import assert from 'node:assert/strict';
import test from 'node:test';
import { createRequire } from 'node:module';
import { readFileSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildSync } from 'esbuild';

const require = createRequire(new URL('../package.json', import.meta.url));
const frontend = fileURLToPath(new URL('../../../packages/agentsam-analytics/src/frontend/index.tsx', import.meta.url));
const server = fileURLToPath(new URL('../../../packages/agentsam-analytics/src/server/index.ts', import.meta.url));
const css = readFileSync(new URL('../../../packages/agentsam-analytics/src/frontend/theme.css', import.meta.url), 'utf8');
const React = require('react');
const { createRoot } = require('react-dom/client');
const { JSDOM } = require('jsdom');

function loadSource(entryPoint) {
  const code = buildSync({ entryPoints: [entryPoint], bundle: true, write: false, format: 'cjs', platform: 'node',
    jsx: 'automatic', packages: 'external' }).outputFiles[0].text;
  const module = { exports: {} };
  new Function('require', 'module', 'exports', code)(require, module, module.exports);
  return module.exports;
}
const { AgentSamAnalyticsPage } = loadSource(frontend);
const { handleAnalyticsQueryRequest } = loadSource(server);
const longOperation = 'runtime.fixture_long_operation_identifier_with_a_very_long_suffix_for_overflow_testing';

function backend() {
  const requests = [];
  const bindings = [];
  let accountId = 'fixture-A';
  let blocked;
  // Controlled D1 adapter, but the real package server performs the
  // authenticated read-model query and aggregate mapping.
  const db = {
    prepare(sql) {
      return { bind(...values) {
        bindings.push(values);
        const isA = values[0] === 'fixture-A';
        return {
          async first() {
            if (sql.includes('FROM agentsam_analytics')) return {
              total_events: isA ? 12 : 3, successful_events: isA ? 11 : 2, failed_events: 1,
              average_duration_ms: 720, total_cost_usd: 0, total_retries: 0,
            };
            return {};
          },
          async all() {
            if (sql.includes('FROM agentsam_analytics') && sql.includes('GROUP BY bucket')) {
              return { results: [
                { bucket: '2026-12-24', events: isA ? 4 : 1, failures: 0, duration_ms: 1600, cost_usd: 0 },
                { bucket: '2026-12-25', events: isA ? 8 : 2, failures: 1, duration_ms: 4200, cost_usd: 0 },
              ] };
            }
            if (sql.includes('FROM agentsam_analytics') && sql.includes('GROUP BY domain, operation')) {
              return { results: [{ domain: 'runtime', operation: longOperation.slice(8), samples: 12, successes: 11,
                failures: 1, average_duration_ms: 720, total_cost_usd: 0 }] };
            }
            return { results: [] };
          },
        };
      } };
    },
  };
  return {
    requests, bindings,
    setAccount(next) { accountId = next; },
    hold() { let resolve; blocked = new Promise(r => { resolve = r; }); return () => { blocked = undefined; resolve(); }; },
    async fetch(path, init) {
      const url = new URL(path, 'https://analytics.fixture.invalid');
      requests.push(url.pathname + url.search);
      assert.equal(url.searchParams.has('account_id'), false);
      const principal = accountId;
      if (blocked) await blocked;
      const result = await handleAnalyticsQueryRequest(new Request(url, init), { db, accountId: principal });
      return Response.json(result.body, { status: result.status });
    },
  };
}

test('analytics render retains only a same-scope refresh and clears on filters, accounts and auth failure', async () => {
  const dom = new JSDOM('<main></main>', { url: 'https://analytics.fixture.invalid/admin/analytics' });
  const old = { window: globalThis.window, document: globalThis.document, fetch: globalThis.fetch, act: globalThis.IS_REACT_ACT_ENVIRONMENT };
  globalThis.window = dom.window;
  globalThis.document = dom.window.document;
  globalThis.IS_REACT_ACT_ENVIRONMENT = true;
  const service = backend();
  globalThis.fetch = (path, init) => {
    assert.equal(init.credentials, 'include');
    return service.fetch(path, init);
  };
  const root = createRoot(dom.window.document.querySelector('main'));
  let setScope;
  function Harness() {
    const [scope, update] = React.useState('fixture-A');
    setScope = update;
    return React.createElement(AgentSamAnalyticsPage, { accountScope: scope, commerceHref: '/admin/analytics/overview' });
  }
  const text = () => dom.window.document.body.textContent;
  const firstKpi = () => dom.window.document.querySelector('.aa-kpi-value')?.textContent;
  const button = label => [...dom.window.document.querySelectorAll('button')].find(item => item.textContent.trim() === label);
  let release = service.hold();
  try {
    await React.act(async () => root.render(React.createElement(Harness)));
    assert.match(text(), /Loading measured analytics/);
    assert.equal(dom.window.document.querySelectorAll('.aa-placeholder').length, 6);
    assert.equal(firstKpi(), undefined);
    await React.act(async () => release());
    assert.equal(firstKpi(), '12');
    assert.ok(text().includes(longOperation));
    assert.equal(dom.window.document.querySelector('.aa-chart-plot svg').getAttribute('height'), '200');
    assert.equal(dom.window.document.querySelector('.aa-context-link').getAttribute('href'), '/admin/analytics/overview');

    release = service.hold();
    await React.act(async () => button('Refresh').click());
    assert.equal(firstKpi(), '12');
    assert.match(text(), /Last successful read/);
    assert.equal(button('Export').disabled, true);
    await React.act(async () => release());
    assert.doesNotMatch(text(), /Last successful read/);

    release = service.hold();
    await React.act(async () => button('7d').click());
    assert.equal(firstKpi(), undefined, 'different range must not show the earlier range');
    assert.match(text(), /Loading measured analytics/);
    await React.act(async () => release());
    assert.ok(service.requests.includes('/api/analytics/overview?range=7d'));

    service.setAccount('fixture-B');
    release = service.hold();
    await React.act(async () => setScope('fixture-B'));
    assert.equal(firstKpi(), undefined, 'switching scope clears the prior account immediately');
    await React.act(async () => release());
    assert.equal(firstKpi(), '3');
    assert.ok(service.bindings.some(row => row[0] === 'fixture-B'));

    service.setAccount('');
    await React.act(async () => button('Refresh').click());
    assert.equal(firstKpi(), undefined);
    assert.match(text(), /Analytics unavailable/);
    assert.match(text(), /Sign in/);
    assert.doesNotMatch(text(), /Last successful read/);

    service.setAccount('fixture-A');
    await React.act(async () => setScope(null));
    assert.equal(firstKpi(), '12');
    release = service.hold();
    await React.act(async () => button('Refresh').click());
    assert.equal(firstKpi(), undefined, 'no retained data without a verified account scope');
    await React.act(async () => release());
    assert.equal(firstKpi(), '12');
    await React.act(async () => button('Scores').click());
    assert.match(text(), /No scores yet/);
    assert.match(text(), /Open Workflows/);
    assert.doesNotMatch(text(), /Total events/);
    await React.act(async () => button('Usage and cost').click());
    assert.equal(button('Export').disabled, true);
    await React.act(async () => button('Workers AI estimate').click());
    assert.equal(button('Export').disabled, false, 'export is available for the actual selected data table');
  } finally {
    release?.();
    await React.act(async () => root.unmount());
    dom.window.close();
    globalThis.window = old.window;
    globalThis.document = old.document;
    globalThis.fetch = old.fetch;
    globalThis.IS_REACT_ACT_ENVIRONMENT = old.act;
  }
});

test('actual Chromium renders bounded analytics layouts at desktop, split and mobile widths', {
  skip: process.env.AGENTSAM_ANALYTICS_VISUAL !== '1',
}, async () => {
  const { chromium } = await import('playwright');
  const browser = await chromium.launch({ executablePath: process.env.CHROME_BIN || undefined, channel: process.env.CHROME_BIN ? undefined : 'chrome', headless: true });
  const service = backend();
  const page = await browser.newPage();
  const errors = [];
  page.on('pageerror', e => errors.push(e.message));
  const root = fileURLToPath(new URL('../../../', import.meta.url));
  const bundled = buildSync({
    stdin: { contents: `
      import React from 'react';
      import { createRoot } from 'react-dom/client';
      import { AgentSamAnalyticsPage } from ${JSON.stringify(frontend)};
      createRoot(document.querySelector('#surface')).render(React.createElement(AgentSamAnalyticsPage, { accountScope: 'fixture-A', commerceHref:'/admin/analytics/overview' }));
    `, resolveDir: root, sourcefile: 'analytics-fixture.jsx', loader: 'jsx' },
    bundle: true, write: false, format: 'iife', platform: 'browser', jsx: 'automatic',
    define: { 'process.env.NODE_ENV': '"production"' },
  }).outputFiles[0].text;
  await page.route('https://analytics.fixture.invalid/**', async route => {
    if (route.request().url().includes('/api/analytics/')) {
      const response = await service.fetch(route.request().url());
      await route.fulfill({ status: response.status, contentType: 'application/json', body: await response.text() });
    } else {
      await route.fulfill({ contentType: 'text/html', body: '<!doctype html><html><head><meta name="viewport" content="width=device-width,initial-scale=1"></head><body><div id="surface"></div></body></html>' });
    }
  });
  const output = process.env.AGENTSAM_ANALYTICS_VISUAL_OUTPUT;
  if (output) mkdirSync(output, { recursive: true });
  try {
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto('https://analytics.fixture.invalid/admin/analytics');
    await page.addStyleTag({ content: 'body{margin:0;background:#101114}#surface{margin:0 auto;min-width:0}' + css });
    await page.addScriptTag({ content: bundled });
    await page.locator('.aa-chart-plot svg').waitFor();
    for (const screen of [
      { name: 'wide', viewport: 1920, content: 1660, height: 1050, rail: 'row', kpiColumns: 4 },
      { name: 'desktop', viewport: 1440, content: 1180, height: 900, rail: 'row', kpiColumns: 4 },
      { name: 'split', viewport: 1440, content: 620, height: 900, rail: 'column', kpiColumns: 4 },
      { name: 'mobile', viewport: 390, content: 390, height: 844, rail: 'column', kpiColumns: 2 },
    ]) {
      await page.setViewportSize({ width: screen.viewport, height: screen.height });
      await page.locator('#surface').evaluate((el, width) => { el.style.width = width + 'px'; }, screen.content);
      await page.waitForFunction(() => {
        const plot = document.querySelector('.aa-chart-plot');
        const view = plot?.querySelector('svg')?.viewBox.baseVal.width;
        return plot && Math.abs(view - Math.max(260, Math.floor(plot.getBoundingClientRect().width))) < 2;
      });
      const measured = await page.evaluate(() => {
        const el = selector => document.querySelector(selector);
        const width = selector => el(selector).getBoundingClientRect().width;
        const main = el('.aa-main'), wrap = el('.aa-tablewrap'), chart = el('.aa-chart');
        return {
          shell: width('.aa-shell'), shellScroll: el('.aa-shell').scrollWidth, docScroll: document.documentElement.scrollWidth,
          main: width('.aa-main'), mainScroll: main.scrollWidth,
          table: wrap.clientWidth, tableScroll: wrap.scrollWidth,
          plotHeight: el('.aa-chart-plot svg').getBoundingClientRect().height,
          chartHeight: chart.getBoundingClientRect().height,
          rail: getComputedStyle(el('.aa-body')).flexDirection,
          kpiColumns: getComputedStyle(el('.aa-kpis')).gridTemplateColumns.split(' ').length,
        };
      });
      console.log(screen.name, JSON.stringify(measured));
      assert.ok(measured.docScroll <= screen.viewport + 1, 'whole page never scrolls horizontally');
      assert.ok(measured.shellScroll <= measured.shell + 1);
      assert.ok(measured.mainScroll <= measured.main + 1, 'table overflow stays inside its own region');
      assert.ok(measured.main <= 1320);
      assert.ok(measured.plotHeight <= 201 && measured.chartHeight < 310);
      assert.equal(measured.rail, screen.rail);
      assert.equal(measured.kpiColumns, screen.kpiColumns);
      if (screen.name === 'mobile') assert.ok(measured.tableScroll > measured.table);
      if (output) await page.screenshot({ path: join(output, screen.name + '.png'), fullPage: true });
    }
    await page.getByRole('button', { name: 'Scores', exact: true }).click();
    await page.getByText('No scores yet').waitFor();
    assert.ok(await page.getByRole('link', { name: 'Open Workflows' }).isVisible());
    const emptyHeight = await page.locator('.aa-empty-state').evaluate(el => el.getBoundingClientRect().height);
    assert.ok(emptyHeight < 180);
    if (output) await page.screenshot({ path: join(output, 'mobile-empty-scores.png'), fullPage: true });
    assert.deepEqual(errors, []);
  } finally {
    await browser.close();
  }
});
