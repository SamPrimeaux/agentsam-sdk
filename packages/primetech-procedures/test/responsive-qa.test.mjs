import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { runResponsiveVisualQa, validateResponsiveQaWorkflow, RESPONSIVE_QA_DEVICE_PROFILES } from '../src/creative/responsive-qa.js';

function fixtureMetrics() {
  return {
    viewport: { width: 390, height: 844, devicePixelRatio: 3 },
    documentWidth: 390,
    horizontalOverflow: 0,
    bodyVisible: true,
    title: 'Fixture app',
    interactiveCount: 2,
    missingAccessibleNames: [],
    undersizedTouchTargets: [],
    imagesMissingAlt: [],
    smallText: [],
    regions: [{ name: 'main', left: 0, top: 0, right: 390, bottom: 844, width: 390, height: 844, overlapAllowed: false }],
    regionOverlaps: [],
    clippedRegions: [],
    clippedInteractive: [],
  };
}

function fakeBrowserType() {
  const metrics = fixtureMetrics();
  const browser = {
    newContext: async () => ({
      newPage: async () => {
        let evaluations = 0;
        return {
          on() {},
          goto: async () => ({ status: () => 200 }),
          evaluate: async () => {
            evaluations += 1;
            return evaluations === 1 ? undefined : metrics;
          },
          screenshot: async ({ path: screenshotPath }) => fs.writeFile(screenshotPath, Buffer.from('fixture screenshot bytes')),
          waitForTimeout: async () => {},
          keyboard: { press: async () => {} },
        };
      },
      close: async () => {},
    }),
    close: async () => {},
  };
  return { launch: async () => browser };
}

test('device profile catalog covers phone through ultrawide classes', () => {
  assert.ok(RESPONSIVE_QA_DEVICE_PROFILES.some(profile => profile.width === 360 && profile.hasTouch));
  assert.ok(RESPONSIVE_QA_DEVICE_PROFILES.some(profile => profile.width === 1024 && profile.hasTouch));
  assert.ok(RESPONSIVE_QA_DEVICE_PROFILES.some(profile => profile.width === 1920 && !profile.hasTouch));
  assert.ok(RESPONSIVE_QA_DEVICE_PROFILES.some(profile => profile.width === 3440));
});

test('workflow validator requires a named workflow and at least one route', () => {
  assert.equal(validateResponsiveQaWorkflow({ id: 'fixture-workflow', title: 'Fixture', routes: [{ path: '/' }] }).valid, true);
  assert.equal(validateResponsiveQaWorkflow({ id: 'bad id', title: '', routes: [] }).valid, false);
});

test('responsive runner captures evidence, records operator-gated steps and never promotes baselines', async () => {
  const projectRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'primetech-responsive-qa-'));
  try {
    const workflow = {
      id: 'fixture-workflow',
      title: 'Fixture responsive workflow',
      routes: [{
        id: 'home', name: 'Home', path: '/',
        steps: [{ type: 'click', selector: 'button.sync', requiresOperator: true, label: 'Do not trigger sync automatically' }],
      }],
      deviceProfileIds: ['phone-standard'],
      assertions: { regionOverlaps: false, focusVisible: false },
    };
    const result = await runResponsiveVisualQa({
      projectRoot,
      baseUrl: 'https://example.test',
      workflow,
      outputDir: '.agentsam/visual-qa/test-run',
      browserType: fakeBrowserType(),
      headless: true,
    });
    assert.equal(result.ok, true);
    assert.equal(result.status, 'review');
    assert.equal(result.summary.totalCases, 1);
    assert.equal(result.summary.baselineMissing, 1);
    assert.ok(result.findings.some(finding => finding.code === 'operator_confirmation_required'));
    assert.ok(result.findings.some(finding => finding.code === 'baseline_not_configured'));
    assert.ok(await fs.stat(path.join(projectRoot, result.reportPath)));
    assert.ok(await fs.stat(path.join(projectRoot, result.htmlReportPath)));
  } finally {
    await fs.rm(projectRoot, { recursive: true, force: true });
  }
});

test('responsive runner rejects credentials embedded in target URLs', async () => {
  await assert.rejects(() => runResponsiveVisualQa({
    projectRoot: process.cwd(),
    baseUrl: 'https://user:password@example.test',
    workflow: { id: 'fixture-workflow', title: 'Fixture', routes: [{ path: '/' }] },
    browserType: fakeBrowserType(),
  }), /visual_qa_base_url_credentials_not_allowed/);
});
