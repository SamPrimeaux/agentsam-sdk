import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

const consoleCssPath = new URL('../../local-studio/frontend/agentsam/platform-console.css', import.meta.url);
const hostCssPath = new URL('../src/workflow-workspace.css', import.meta.url);
const sharedCssPath = new URL('../../../packages/agentsam-workbench/src/workflows/workflow-studio.css', import.meta.url);
const [consoleCss, hostCss, sharedCss] = await Promise.all([
  readFile(consoleCssPath, 'utf8'),
  readFile(hostCssPath, 'utf8'),
  readFile(sharedCssPath, 'utf8'),
]);

function ruleBody(css, selector) {
  const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const match = css.match(new RegExp(escaped + String.raw`\s*\{([^}]*)\}`, 's'));
  assert.ok(match, `Missing CSS rule: ${selector}`);
  return match[1];
}

test('full-stage canvas route gives its nested editor a definite height', () => {
  const layout = ruleBody(consoleCss, '.studio-canvas-layout');
  const editor = ruleBody(consoleCss, '.studio-canvas-editor');
  assert.match(layout, /height:\s*100%/);
  assert.match(layout, /min-height:\s*0/);
  assert.match(editor, /height:\s*100%/);
  assert.match(editor, /min-height:\s*0/);
});

test('PrimeTech host does not override the shared workflow canvas minimum height', () => {
  assert.doesNotMatch(hostCss, /\.pt-wf-workspace\s+\.as-wf-canvas-shell\s*\{[^}]*min-height\s*:\s*0/s);
  const canvasShell = ruleBody(sharedCss, '.as-wf-canvas-shell');
  assert.match(canvasShell, /min-height:\s*280px/);
});

test('compact workflow layout keeps the mobile step list instead of the graph canvas', () => {
  assert.match(sharedCss, /@container\s*\(max-width:\s*680px\)[\s\S]*?\.as-wf-canvas\s*\{\s*display:\s*none/);
  assert.match(sharedCss, /@container\s*\(max-width:\s*680px\)[\s\S]*?\.as-wf-mobile-flow\s*\{\s*display:\s*grid/);
  assert.match(sharedCss, /@container\s*\(max-width:\s*680px\)[\s\S]*?\.as-wf-canvas-shell\s*\{\s*min-height:\s*0/);
});
