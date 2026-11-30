import fs from 'node:fs/promises';
import path from 'node:path';
import { createRequire } from 'node:module';
import { randomUUID } from 'node:crypto';
import { ensureProjectDirectory, sha256 } from './paths.js';
import { compareVisuals } from './visual-qa.js';

export const RESPONSIVE_QA_DEVICE_PROFILES = Object.freeze([
  { id: 'phone-compact', label: 'Compact phone · 360 × 800', width: 360, height: 800, deviceScaleFactor: 3, isMobile: true, hasTouch: true },
  { id: 'phone-se', label: 'iPhone SE · 375 × 667', width: 375, height: 667, deviceScaleFactor: 2, isMobile: true, hasTouch: true },
  { id: 'phone-standard', label: 'iPhone · 390 × 844', width: 390, height: 844, deviceScaleFactor: 3, isMobile: true, hasTouch: true },
  { id: 'phone-pixel', label: 'Pixel · 412 × 915', width: 412, height: 915, deviceScaleFactor: 2.625, isMobile: true, hasTouch: true },
  { id: 'phone-large', label: 'Large phone · 430 × 932', width: 430, height: 932, deviceScaleFactor: 3, isMobile: true, hasTouch: true },
  { id: 'phone-landscape', label: 'Phone landscape · 844 × 390', width: 844, height: 390, deviceScaleFactor: 3, isMobile: true, hasTouch: true },
  { id: 'tablet-mini', label: 'Small tablet · 768 × 1024', width: 768, height: 1024, deviceScaleFactor: 2, isMobile: false, hasTouch: true },
  { id: 'tablet-820', label: 'Tablet · 820 × 1180', width: 820, height: 1180, deviceScaleFactor: 2, isMobile: false, hasTouch: true },
  { id: 'tablet-pro', label: 'Large tablet · 1024 × 1366', width: 1024, height: 1366, deviceScaleFactor: 2, isMobile: false, hasTouch: true },
  { id: 'tablet-landscape', label: 'Tablet landscape · 1180 × 820', width: 1180, height: 820, deviceScaleFactor: 2, isMobile: false, hasTouch: true },
  { id: 'surface-portrait', label: '2-in-1 portrait · 912 × 1368', width: 912, height: 1368, deviceScaleFactor: 1.5, isMobile: false, hasTouch: true },
  { id: 'surface-landscape', label: '2-in-1 landscape · 1368 × 912', width: 1368, height: 912, deviceScaleFactor: 1.5, isMobile: false, hasTouch: true },
  { id: 'laptop-compact', label: 'Compact laptop · 1280 × 720', width: 1280, height: 720, deviceScaleFactor: 1, isMobile: false, hasTouch: false },
  { id: 'laptop-standard', label: 'Laptop · 1366 × 768', width: 1366, height: 768, deviceScaleFactor: 1, isMobile: false, hasTouch: false },
  { id: 'laptop-air', label: 'Laptop · 1440 × 900', width: 1440, height: 900, deviceScaleFactor: 2, isMobile: false, hasTouch: false },
  { id: 'laptop-pro', label: 'High-density laptop · 1512 × 982', width: 1512, height: 982, deviceScaleFactor: 2, isMobile: false, hasTouch: false },
  { id: 'desktop-fullhd', label: 'Desktop Full HD · 1920 × 1080', width: 1920, height: 1080, deviceScaleFactor: 1, isMobile: false, hasTouch: false },
  { id: 'desktop-qhd', label: 'Desktop QHD · 2560 × 1440', width: 2560, height: 1440, deviceScaleFactor: 1, isMobile: false, hasTouch: false },
  { id: 'ultrawide', label: 'Ultrawide · 3440 × 1440', width: 3440, height: 1440, deviceScaleFactor: 1, isMobile: false, hasTouch: false },
]);

const PROFILE_BY_ID = new Map(RESPONSIVE_QA_DEVICE_PROFILES.map(profile => [profile.id, profile]));
const DEFAULT_ASSERTIONS = Object.freeze({
  noHorizontalOverflow: true,
  noClippedInteractive: true,
  accessibleNames: true,
  imageAlt: true,
  regionOverlaps: true,
  consoleErrors: true,
  minTouchTarget: 44,
  minFontSize: 12,
  focusVisible: false,
  touchTargetSeverity: 'warning',
  accessibilitySeverity: 'warning',
  requireBaselines: false,
});

function slug(value) {
  return String(value || 'case').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 72) || 'case';
}

function isObject(value) { return value !== null && typeof value === 'object' && !Array.isArray(value); }

function inside(parent, candidate) {
  const relative = path.relative(parent, candidate);
  return relative === '' || (!relative.startsWith('..' + path.sep) && relative !== '..' && !path.isAbsolute(relative));
}

function resolveProjectPath(projectRoot, value, label) {
  if (typeof value !== 'string' || !value.trim()) throw new Error(`visual_qa_${label}_invalid`);
  const resolved = path.resolve(projectRoot, value);
  if (!inside(projectRoot, resolved)) throw new Error(`visual_qa_${label}_outside_project`);
  return resolved;
}

function normalizeProfiles(value) {
  const requested = Array.isArray(value) && value.length ? value : RESPONSIVE_QA_DEVICE_PROFILES.map(profile => profile.id);
  return requested.map(item => {
    if (typeof item === 'string') {
      const profile = PROFILE_BY_ID.get(item);
      if (!profile) throw new Error(`visual_qa_device_profile_unknown:${item}`);
      return profile;
    }
    if (!isObject(item) || typeof item.id !== 'string' || !Number.isInteger(item.width) || !Number.isInteger(item.height) || item.width < 240 || item.height < 240) {
      throw new Error('visual_qa_device_profile_invalid');
    }
    return {
      deviceScaleFactor: 1,
      isMobile: false,
      hasTouch: false,
      ...item,
    };
  });
}

export function validateResponsiveQaWorkflow(workflow) {
  const errors = [];
  if (!isObject(workflow)) return { valid: false, errors: ['workflow_object_required'] };
  if (typeof workflow.id !== 'string' || !/^[a-z0-9][a-z0-9-]{1,79}$/.test(workflow.id)) errors.push('workflow_id_invalid');
  if (typeof workflow.title !== 'string' || !workflow.title.trim()) errors.push('workflow_title_required');
  if (!Array.isArray(workflow.routes) || !workflow.routes.length) errors.push('workflow_routes_required');
  else workflow.routes.forEach((route, index) => {
    if (!isObject(route) || typeof route.path !== 'string' || !route.path.trim()) errors.push(`route_${index}_path_required`);
    if (route?.steps && (!Array.isArray(route.steps) || route.steps.length > 80)) errors.push(`route_${index}_steps_invalid`);
  });
  if (workflow.deviceProfileIds && (!Array.isArray(workflow.deviceProfileIds) || workflow.deviceProfileIds.some(id => typeof id !== 'string' || !PROFILE_BY_ID.has(id)))) errors.push('workflow_device_profiles_invalid');
  return { valid: errors.length === 0, errors };
}

async function resolvePlaywright(projectRoot) {
  const candidates = [
    path.join(projectRoot, 'apps/local-studio/package.json'),
    path.join(projectRoot, 'package.json'),
  ];
  for (const packagePath of candidates) {
    try { return createRequire(packagePath)('playwright'); } catch { /* try the next project boundary */ }
  }
  try { return await import('playwright'); }
  catch { throw new Error('visual_qa_playwright_missing: install playwright and its Chromium browser before running this automation'); }
}


async function runStep(page, step, findings, routeName) {
  if (step.requiresOperator) {
    findings.push({ severity: 'info', code: 'operator_confirmation_required', route: routeName, detail: step.label || step.text || step.selector || step.type });
    return;
  }
  const locator = step.role && step.name
    ? page.getByRole(step.role, { name: step.name, exact: Boolean(step.exact) })
    : step.text
      ? page.getByText(step.text, { exact: Boolean(step.exact) })
      : step.selector
        ? page.locator(step.selector)
        : null;
  if (step.type !== 'wait' && !locator) throw new Error('visual_qa_step_locator_required');
  const timeout = Number.isInteger(step.timeoutMs) ? step.timeoutMs : 8000;
  if (step.type === 'expectVisible') await locator.first().waitFor({ state: 'visible', timeout });
  else if (step.type === 'expectText') {
    const text = await locator.first().innerText({ timeout });
    if (!text.includes(step.expectedText || step.text || '')) throw new Error(`visual_qa_expected_text_missing:${step.expectedText || step.text}`);
  } else if (step.type === 'click') await locator.first().click({ timeout });
  else if (step.type === 'fill') await locator.first().fill(String(step.value ?? ''), { timeout });
  else if (step.type === 'select') await locator.first().selectOption(String(step.value ?? ''), { timeout });
  else if (step.type === 'press') await locator.first().press(String(step.key || 'Enter'), { timeout });
  else if (step.type === 'wait') await page.waitForTimeout(Math.min(Math.max(Number(step.ms) || 250, 0), 10000));
  else throw new Error(`visual_qa_step_type_unsupported:${step.type}`);
}

async function inspectViewport(page, profile, assertions, routeName, findings) {
  const metrics = await page.evaluate((options) => {
    const visible = element => {
      const style = getComputedStyle(element);
      const rect = element.getBoundingClientRect();
      return style.display !== 'none' && style.visibility !== 'hidden' && Number(style.opacity) !== 0 && rect.width > 0 && rect.height > 0;
    };
    const rectOf = element => {
      const rect = element.getBoundingClientRect();
      return { left: rect.left, top: rect.top, right: rect.right, bottom: rect.bottom, width: rect.width, height: rect.height };
    };
    const documentWidth = Math.max(document.documentElement?.scrollWidth || 0, document.body?.scrollWidth || 0);
    const interactive = [...document.querySelectorAll('a[href],button,input,select,textarea,[role="button"],[tabindex]')].filter(visible);
    const missingNames = interactive.filter(element => !String(
      element.getAttribute('aria-label')
      || element.getAttribute('title')
      || element.getAttribute('alt')
      || element.getAttribute('value')
      || element.innerText
      || element.textContent
      || ''
    ).trim()).map(element => ({ tag: element.tagName.toLowerCase(), id: element.id || null, role: element.getAttribute('role') || null }));
    const smallTargets = options.hasTouch ? interactive.filter(element => {
      const rect = element.getBoundingClientRect();
      return rect.width < options.minTouchTarget || rect.height < options.minTouchTarget;
    }).map(element => ({ tag: element.tagName.toLowerCase(), label: String(element.getAttribute('aria-label') || element.innerText || element.textContent || '').trim().slice(0, 100), width: Math.round(element.getBoundingClientRect().width), height: Math.round(element.getBoundingClientRect().height) })) : [];
    const missingAlt = [...document.querySelectorAll('img:not([alt])')].filter(visible).map(element => element.getAttribute('src') || 'image-without-alt');
    const smallText = [...document.querySelectorAll('body *')].filter(element => visible(element) && element.children.length === 0 && String(element.textContent || '').trim() && !element.closest('[aria-hidden="true"],.sr-only,[data-qa-ignore]')).map(element => ({ size: Number.parseFloat(getComputedStyle(element).fontSize), text: String(element.textContent || '').trim().slice(0, 70) })).filter(item => Number.isFinite(item.size) && item.size > 0 && item.size < options.minFontSize).slice(0, 40);
    const regions = [];
    const regionElements = new Set(document.querySelectorAll('[data-qa-region]'));
    for (const selector of options.regionSelectors || []) {
      try { document.querySelectorAll(selector).forEach(element => regionElements.add(element)); } catch { /* invalid custom selectors are reported by the caller */ }
    }
    for (const element of regionElements) {
      if (!visible(element)) continue;
      const rect = rectOf(element);
      regions.push({ name: element.getAttribute('data-qa-region') || element.getAttribute('data-testid') || element.tagName.toLowerCase(), ...rect, overlapAllowed: element.hasAttribute('data-qa-overlap-allowed') });
    }
    const overlaps = [];
    if (options.checkRegionOverlaps) {
      for (let i = 0; i < regions.length; i += 1) for (let j = i + 1; j < regions.length; j += 1) {
        const a = regions[i], b = regions[j];
        if (a.overlapAllowed || b.overlapAllowed) continue;
        const contains = (x, y) => x.left <= y.left + 1 && x.top <= y.top + 1 && x.right >= y.right - 1 && x.bottom >= y.bottom - 1;
        if (contains(a, b) || contains(b, a)) continue;
        const width = Math.max(0, Math.min(a.right, b.right) - Math.max(a.left, b.left));
        const height = Math.max(0, Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top));
        if (width > 3 && height > 3) overlaps.push({ first: a.name, second: b.name, width: Math.round(width), height: Math.round(height) });
      }
    }
    const clippedRegions = regions.filter(rect => rect.left < -1 || rect.right > window.innerWidth + 1).map(rect => ({ name: rect.name, left: Math.round(rect.left), right: Math.round(rect.right) }));
    const clippedInteractive = interactive.filter(element => {
      const rect = element.getBoundingClientRect();
      const style = getComputedStyle(element);
      const fixed = style.position === 'fixed' || style.position === 'sticky';
      return rect.width <= 0 || rect.height <= 0 || rect.left < -1 || rect.right > window.innerWidth + 1 || (fixed && (rect.top < -1 || rect.bottom > window.innerHeight + 1));
    }).map(element => ({ tag: element.tagName.toLowerCase(), label: String(element.getAttribute('aria-label') || element.innerText || element.textContent || '').trim().slice(0, 80) }));
    return {
      viewport: { width: window.innerWidth, height: window.innerHeight, devicePixelRatio: window.devicePixelRatio },
      documentWidth,
      horizontalOverflow: Math.max(0, documentWidth - window.innerWidth),
      bodyVisible: Boolean(document.body && document.body.getBoundingClientRect().height > 0),
      title: document.title,
      interactiveCount: interactive.length,
      missingAccessibleNames: missingNames.slice(0, 40),
      undersizedTouchTargets: smallTargets.slice(0, 80),
      imagesMissingAlt: missingAlt.slice(0, 60),
      smallText: smallText.slice(0, 40),
      regions,
      regionOverlaps: overlaps,
      clippedRegions,
      clippedInteractive,
    };
  }, {
    hasTouch: Boolean(profile.hasTouch),
    minTouchTarget: assertions.minTouchTarget || 44,
    minFontSize: assertions.minFontSize || 12,
    checkRegionOverlaps: Boolean(assertions.regionOverlaps),
    regionSelectors: Array.isArray(assertions.regionSelectors) ? assertions.regionSelectors : [],
  });

  if (assertions.noHorizontalOverflow && metrics.horizontalOverflow > 1) findings.push({ severity: 'error', code: 'horizontal_overflow', route: routeName, detail: `${metrics.horizontalOverflow}px beyond ${profile.width}px viewport` });
  if (assertions.noClippedInteractive && metrics.clippedInteractive.length) findings.push({ severity: 'error', code: 'interactive_control_clipped', route: routeName, detail: metrics.clippedInteractive });
  if (assertions.regionOverlaps && metrics.regionOverlaps.length) findings.push({ severity: 'error', code: 'layout_regions_overlap', route: routeName, detail: metrics.regionOverlaps });
  if (assertions.regionOverlaps && !metrics.regions.length) findings.push({ severity: 'warning', code: 'qa_regions_not_instrumented', route: routeName, detail: 'Add data-qa-region attributes to shared shell regions for overlap acceptance.' });
  if (assertions.accessibleNames && metrics.missingAccessibleNames.length) findings.push({ severity: assertions.accessibilitySeverity || 'warning', code: 'interactive_name_missing', route: routeName, detail: metrics.missingAccessibleNames });
  if (assertions.imageAlt && metrics.imagesMissingAlt.length) findings.push({ severity: assertions.accessibilitySeverity || 'warning', code: 'image_alt_missing', route: routeName, detail: metrics.imagesMissingAlt });
  if (profile.hasTouch && metrics.undersizedTouchTargets.length) findings.push({ severity: assertions.touchTargetSeverity || 'warning', code: 'touch_target_below_minimum', route: routeName, detail: metrics.undersizedTouchTargets });
  if (metrics.smallText.length) findings.push({ severity: 'warning', code: 'text_below_readability_floor', route: routeName, detail: metrics.smallText });
  if (!metrics.bodyVisible) findings.push({ severity: 'error', code: 'page_body_not_visible', route: routeName, detail: 'The page body has no visible layout height.' });
  return metrics;
}

function escapeHtml(value) {
  return String(value ?? '').replace(/[&<>"']/g, character => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[character]);
}

function createHtmlReport(report) {
  const rows = report.cases.map(item => `<tr><td>${escapeHtml(item.routeName)}</td><td>${escapeHtml(item.profile.label)}</td><td>${escapeHtml(item.status)}</td><td>${item.findings.length}</td><td>${item.screenshotPath ? `<a href="${escapeHtml(item.screenshotPath)}">Screenshot</a>` : '—'}</td></tr>`).join('');
  const findings = report.cases.flatMap(item => item.findings.map(finding => `<li><strong>${escapeHtml(finding.severity)} · ${escapeHtml(finding.code)}</strong> — ${escapeHtml(item.routeName)} / ${escapeHtml(item.profile.id)}: ${escapeHtml(JSON.stringify(finding.detail))}</li>`)).join('');
  return `<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${escapeHtml(report.workflow.title)} · Visual QA</title><style>body{font:14px/1.5 system-ui,sans-serif;background:#101318;color:#edf1f6;margin:0;padding:32px}main{max-width:1200px;margin:auto}h1{font-size:28px;margin:0 0 8px}.muted{color:#a5b0bf}.summary{display:flex;gap:12px;flex-wrap:wrap;margin:24px 0}.metric{background:#1b222c;border:1px solid #303a49;border-radius:12px;padding:14px 18px;min-width:120px}.metric strong{display:block;font-size:22px}table{width:100%;border-collapse:collapse;background:#171d26;border:1px solid #303a49;border-radius:12px;overflow:hidden}th,td{text-align:left;padding:10px 12px;border-bottom:1px solid #303a49}th{color:#a5b0bf}a{color:#8bc6d2}li{margin:8px 0;overflow-wrap:anywhere}.status{font-weight:700;text-transform:uppercase;letter-spacing:.06em}</style><main><p class="muted">AgentSam · PrimeTech Visual QA · ${escapeHtml(report.createdAt)}</p><h1>${escapeHtml(report.workflow.title)}</h1><p class="muted">${escapeHtml(report.target.baseUrl)} · ${report.summary.totalCases} route/device cases · ${report.summary.deviceCount} device profiles</p><div class="summary"><div class="metric"><strong class="status">${escapeHtml(report.status)}</strong><span class="muted">Overall result</span></div><div class="metric"><strong>${report.summary.passed}</strong><span class="muted">Cases without errors</span></div><div class="metric"><strong>${report.summary.errors}</strong><span class="muted">Errors</span></div><div class="metric"><strong>${report.summary.warnings}</strong><span class="muted">Warnings</span></div><div class="metric"><strong>${report.summary.baselineMissing}</strong><span class="muted">Baselines missing</span></div></div><h2>Viewport matrix</h2><table><thead><tr><th>Route</th><th>Device profile</th><th>Status</th><th>Findings</th><th>Evidence</th></tr></thead><tbody>${rows}</tbody></table><h2>Findings</h2><ul>${findings || '<li>No findings.</li>'}</ul><p class="muted">Pixel similarity is not a substitute for semantic design review. Baselines are never overwritten by this runner.</p></main></html>`;
}

async function loadWorkflow(input, projectRoot) {
  if (isObject(input.workflow)) return input.workflow;
  if (!input.workflowCollectionPath || !input.workflowId) return null;
  const filePath = resolveProjectPath(projectRoot, input.workflowCollectionPath, 'workflow_collection_path');
  const parsed = JSON.parse(await fs.readFile(filePath, 'utf8'));
  const workflows = Array.isArray(parsed.workflows) ? parsed.workflows : [];
  return workflows.find(workflow => workflow.id === input.workflowId) || null;
}

export async function runResponsiveVisualQa(input = {}) {
  const projectRoot = path.resolve(input.projectRoot || process.cwd());
  const workflow = await loadWorkflow(input, projectRoot);
  if (!workflow) throw new Error('visual_qa_workflow_not_found');
  const targetPreset = input.targetPreset && workflow.targetPresets?.[input.targetPreset] ? workflow.targetPresets[input.targetPreset] : null;
  const baseUrl = input.baseUrl || targetPreset?.baseUrl || workflow.baseUrl;
  if (typeof baseUrl !== 'string' || !/^https?:\/\//i.test(baseUrl)) throw new Error('visual_qa_base_url_required');
  const parsedBase = new URL(baseUrl);
  if (parsedBase.username || parsedBase.password) throw new Error('visual_qa_base_url_credentials_not_allowed');
  const routes = input.routes || targetPreset?.routes || workflow.routes;
  const validation = validateResponsiveQaWorkflow({ ...workflow, routes });
  if (!validation.valid) throw new Error(`visual_qa_workflow_invalid:${validation.errors.join(',')}`);
  const profiles = normalizeProfiles(input.deviceProfileIds || workflow.deviceProfileIds);
  const assertions = { ...DEFAULT_ASSERTIONS, ...(workflow.assertions || {}), ...(input.assertions || {}) };
  const runId = `vqa_${new Date().toISOString().replace(/[:.]/g, '-')}_${randomUUID().slice(0, 8)}`;
  const outputDir = input.outputDir || workflow.outputDir || `.agentsam/visual-qa/${slug(workflow.id)}/${runId}`;
  const outputRoot = await ensureProjectDirectory(projectRoot, outputDir);
  const storageState = input.storageStatePath ? resolveProjectPath(projectRoot, input.storageStatePath, 'storage_state_path') : undefined;
  if (storageState) await fs.access(storageState);

  const playwright = input.browserType ? null : await resolvePlaywright(projectRoot);
  const browserName = input.browserName || 'chromium';
  const browserType = input.browserType || playwright?.[browserName];
  if (!browserType || typeof browserType.launch !== 'function') throw new Error(`visual_qa_browser_unavailable:${browserName}`);
  const launchOptions = { headless: input.headless !== false, ...(input.launchOptions || {}) };
  if (input.browserExecutablePath) launchOptions.executablePath = input.browserExecutablePath;
  else if (browserType.executablePath) {
    const bundled = browserType.executablePath();
    try { await fs.access(bundled); }
    catch {
      const systemChrome = '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
      try { await fs.access(systemChrome); launchOptions.executablePath = systemChrome; } catch { /* Playwright will report the missing browser with its install hint. */ }
    }
  }

  const browser = await browserType.launch(launchOptions);
  const cases = [];
  const runStartedAt = new Date().toISOString();
  try {
    for (const route of routes) {
      const routeName = route.name || route.path;
      const routeSlug = slug(route.id || route.name || route.path);
      for (const profile of profiles) {
        const caseDir = path.join(outputRoot, routeSlug, profile.id);
        await fs.mkdir(caseDir, { recursive: true });
        const screenshotPath = path.join(caseDir, 'current.png');
        const findings = [];
        const consoleErrors = [];
        const pageErrors = [];
        const requestFailures = [];
        let responseStatus = null;
        let metrics = null;
        let navigationError = null;
        const contextOptions = {
          viewport: { width: profile.width, height: profile.height },
          deviceScaleFactor: profile.deviceScaleFactor || 1,
          isMobile: Boolean(profile.isMobile),
          hasTouch: Boolean(profile.hasTouch),
          locale: input.locale || 'en-US',
          colorScheme: input.colorScheme || 'dark',
          ...(storageState ? { storageState } : {}),
          ...(input.extraHTTPHeaders ? { extraHTTPHeaders: input.extraHTTPHeaders } : {}),
        };
        const context = await browser.newContext(contextOptions);
        const page = await context.newPage();
        page.on('console', message => { if (message.type() === 'error') consoleErrors.push(message.text().slice(0, 600)); });
        page.on('pageerror', error => pageErrors.push(String(error?.message || error).slice(0, 600)));
        page.on('requestfailed', request => requestFailures.push({ url: (() => { try { const u = new URL(request.url()); return u.origin + u.pathname; } catch { return 'request'; } })(), error: request.failure()?.errorText || 'request_failed' }));
        try {
          const destination = new URL(route.path, baseUrl).toString();
          const response = await page.goto(destination, { waitUntil: 'domcontentloaded', timeout: input.timeoutMs || 30000 });
          responseStatus = response?.status?.() ?? null;
          await page.evaluate(async () => { if (document.fonts?.ready) await document.fonts.ready; });
          if (input.settleMs) await page.waitForTimeout(Math.min(Math.max(input.settleMs, 0), 5000));
          if (responseStatus && responseStatus >= 400) findings.push({ severity: 'error', code: 'http_status_error', route: routeName, detail: responseStatus });
          for (const check of route.manualChecks || []) {
            findings.push({ severity: 'info', code: 'manual_acceptance_check', route: routeName, detail: check });
          }
          for (const text of route.requiredTexts || []) {
            const locator = page.getByText(text, { exact: false }).first();
            if (!await locator.isVisible().catch(() => false)) findings.push({ severity: 'error', code: 'required_text_missing', route: routeName, detail: text });
          }
          for (const selector of route.requiredSelectors || []) {
            if (!await page.locator(selector).first().isVisible().catch(() => false)) findings.push({ severity: 'error', code: 'required_selector_missing', route: routeName, detail: selector });
          }
          for (const selector of route.forbiddenSelectors || []) {
            if (await page.locator(selector).count().catch(() => 0)) findings.push({ severity: 'error', code: 'forbidden_selector_present', route: routeName, detail: selector });
          }
          for (const step of route.steps || []) {
            try { await runStep(page, step, findings, routeName); }
            catch (error) { findings.push({ severity: 'error', code: 'journey_step_failed', route: routeName, detail: { step: step.label || step.type, message: String(error?.message || error).slice(0, 500) } }); if (step.stopOnFailure !== false) break; }
          }
          metrics = await inspectViewport(page, profile, assertions, routeName, findings);
          if (assertions.focusVisible) {
            for (let index = 0; index < Math.min(6, metrics.interactiveCount); index += 1) {
              await page.keyboard.press('Tab').catch(() => {});
              const focus = await page.evaluate(() => {
                const element = document.activeElement;
                if (!element || element === document.body) return null;
                const style = getComputedStyle(element);
                return { tag: element.tagName.toLowerCase(), name: String(element.getAttribute('aria-label') || element.innerText || element.textContent || '').trim().slice(0, 80), outline: style.outlineStyle !== 'none' && Number.parseFloat(style.outlineWidth) > 0, shadow: style.boxShadow !== 'none' };
              });
              if (focus && !focus.outline && !focus.shadow) { findings.push({ severity: assertions.accessibilitySeverity || 'warning', code: 'focus_indicator_not_detected', route: routeName, detail: focus }); break; }
            }
          }
          await page.screenshot({ path: screenshotPath, fullPage: Boolean(input.fullPage), animations: 'disabled', caret: 'hide', timeout: input.timeoutMs || 30000 });
        } catch (error) {
          navigationError = String(error?.message || error).slice(0, 1000);
          findings.push({ severity: 'error', code: 'navigation_or_capture_failed', route: routeName, detail: navigationError });
        }
        if (assertions.consoleErrors && consoleErrors.length) findings.push({ severity: 'error', code: 'browser_console_errors', route: routeName, detail: consoleErrors });
        if (pageErrors.length) findings.push({ severity: 'error', code: 'uncaught_page_errors', route: routeName, detail: pageErrors });
        if (requestFailures.length) findings.push({ severity: 'warning', code: 'network_requests_failed', route: routeName, detail: requestFailures.slice(0, 30) });
        let baseline = { status: 'not_configured' };
        if (input.baselineDir || workflow.baselineDir) {
          const baselineDir = input.baselineDir || workflow.baselineDir;
          const baselinePath = path.resolve(projectRoot, baselineDir, `${routeSlug}--${profile.id}.png`);
          if (inside(projectRoot, baselinePath) && await fs.access(baselinePath).then(() => true).catch(() => false) && await fs.access(screenshotPath).then(() => true).catch(() => false)) {
            try {
              baseline = await compareVisuals({ projectRoot, referencePath: path.relative(projectRoot, baselinePath), renderedPath: path.relative(projectRoot, screenshotPath), outputDir: path.relative(projectRoot, caseDir), ...(workflow.visualThresholds || {}) });
              if (baseline.status !== 'pass') findings.push({ severity: 'warning', code: 'visual_baseline_diff', route: routeName, detail: baseline.metrics || baseline.status });
            } catch (error) {
              baseline = { status: 'error', error: String(error?.message || error) };
              findings.push({ severity: 'warning', code: 'visual_baseline_compare_failed', route: routeName, detail: baseline.error });
            }
          } else {
            baseline = { status: 'missing' };
            findings.push({ severity: assertions.requireBaselines ? 'error' : 'warning', code: 'approved_baseline_missing', route: routeName, detail: `${routeSlug}--${profile.id}.png` });
          }
        } else if (assertions.requireBaselines) {
          findings.push({ severity: 'error', code: 'baseline_directory_required', route: routeName, detail: 'Configure baselineDir with approved reference captures.' });
          baseline = { status: 'not_configured' };
        } else {
          findings.push({ severity: 'warning', code: 'baseline_not_configured', route: routeName, detail: 'First run captured evidence only; approve reference screenshots before treating pixel regression as a release gate.' });
          baseline = { status: 'not_configured' };
        }
        const screenshotExists = await fs.access(screenshotPath).then(() => true).catch(() => false);
        const screenshotBytes = screenshotExists ? await fs.readFile(screenshotPath) : null;
        const status = findings.some(finding => finding.severity === 'error') ? 'fail' : findings.some(finding => finding.severity === 'warning') ? 'review' : 'pass';
        cases.push({
          routeName, routePath: route.path, profile, status, responseStatus, navigationError,
          screenshotPath: screenshotExists ? path.relative(projectRoot, screenshotPath) : null,
          screenshotSha256: screenshotBytes ? sha256(screenshotBytes) : null,
          metrics, baseline, consoleErrors, pageErrors, requestFailures, findings,
        });
        await context.close();
      }
    }
  } finally {
    await browser.close();
  }

  const errors = cases.reduce((sum, item) => sum + item.findings.filter(finding => finding.severity === 'error').length, 0);
  const warnings = cases.reduce((sum, item) => sum + item.findings.filter(finding => finding.severity === 'warning').length, 0);
  const baselineMissing = cases.filter(item => item.baseline.status === 'missing' || item.baseline.status === 'not_configured').length;
  const passed = cases.filter(item => !item.findings.some(finding => finding.severity === 'error')).length;
  const status = errors ? 'fail' : warnings ? 'review' : 'pass';
  const report = {
    schema: 'agentsam.responsive-visual-qa-report.v1',
    runId,
    createdAt: runStartedAt,
    status,
    ok: status !== 'fail',
    workflow: { id: workflow.id, title: workflow.title, version: workflow.version || '1.0.0' },
    target: { baseUrl: parsedBase.origin, preset: input.targetPreset || null, routes: routes.length },
    deviceProfiles: profiles.map(({ id, label, width, height, deviceScaleFactor, isMobile, hasTouch }) => ({ id, label, width, height, deviceScaleFactor, isMobile, hasTouch })),
    summary: { totalCases: cases.length, passed, errors, warnings, baselineMissing, deviceCount: profiles.length, routeCount: routes.length },
    cases,
  };
  await fs.writeFile(path.join(outputRoot, 'report.json'), JSON.stringify(report, null, 2) + '\n', { mode: 0o600 });
  await fs.writeFile(path.join(outputRoot, 'index.html'), createHtmlReport(report), { mode: 0o600 });
  return {
    ok: report.ok,
    status: report.status,
    workflowId: workflow.id,
    runId,
    reportPath: path.relative(projectRoot, path.join(outputRoot, 'report.json')),
    htmlReportPath: path.relative(projectRoot, path.join(outputRoot, 'index.html')),
    summary: report.summary,
    findings: cases.flatMap(item => item.findings.map(finding => ({ ...finding, profile: item.profile.id }))).slice(0, 250),
  };
}
