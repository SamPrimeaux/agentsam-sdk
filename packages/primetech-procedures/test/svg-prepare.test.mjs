import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { prepareSvg } from '../src/index.js';

const MESSY = `<?xml version="1.0"?>
<svg xmlns="http://www.w3.org/2000/svg" width="800" height="800" viewBox="0 0 800 800" onload="alert(1)">
  <script>alert(1)</script>
  <!-- generated mark -->
  <g fill="rgb(255, 87, 34)"><circle cx="400" cy="400" r="120"/></g>
  <rect x="380" y="380" width="40" height="40" fill="white"/>
  <image href="https://evil.example/x.png" width="10" height="10"/>
  <text x="388" y="406">hi</text>
</svg>`;

async function project(files) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'primetech-svg-'));
  for (const [name, text] of Object.entries(files)) await fs.writeFile(path.join(root, name), text);
  return root;
}

test('prepareSvg sanitizes, fits the viewBox to the artwork, extracts the palette and preserves the source', async () => {
  const root = await project({ 'mark.svg': MESSY });
  const result = await prepareSvg({ projectRoot: root, sourceSvgPath: 'mark.svg' });
  assert.equal(result.ok, true);
  assert.equal(result.status, 'review');
  const codes = result.sanitize.removed.map(item => item.code);
  for (const expected of ['script_element', 'event_handler', 'external_image']) assert.ok(codes.includes(expected), expected);
  const prepared = await fs.readFile(path.join(root, result.outputDir, 'prepared.svg'), 'utf8');
  assert.doesNotMatch(prepared, /<script|onload|evil\.example|<image/i);
  const [x, y, w, h] = result.prepared.viewBox;
  assert.ok(Math.abs(w - 278.4) < 4 && w === h, `viewBox side ${w}`);
  assert.ok(Math.abs(x + w / 2 - 400) < 3 && Math.abs(y + h / 2 - 400) < 3, 'artwork stays centered');
  assert.ok(result.palette.some(color => color.hex === '#ff5722'));
  assert.ok(result.findings.some(finding => finding.code === 'svg_text_not_outlined'));
  assert.equal(await fs.readFile(path.join(root, 'mark.svg'), 'utf8'), MESSY, 'source master is never modified');
  for (const size of [256, 32, 16]) await fs.access(path.join(root, result.outputDir, 'preview', `${size}.png`));
});

test('prepareSvg passes a clean mark and resolves a missing viewBox from width and height', async () => {
  const root = await project({
    'clean.svg': '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 100"><path d="M10 90 L50 10 L90 90 Z" fill="#111111"/></svg>',
    'sized.svg': '<svg xmlns="http://www.w3.org/2000/svg" width="200px" height="100px"><rect x="20" y="20" width="160" height="60" fill="#0a84ff"/></svg>',
  });
  const clean = await prepareSvg({ projectRoot: root, sourceSvgPath: 'clean.svg', outputDir: 'out/clean' });
  assert.equal(clean.status, 'pass');
  assert.deepEqual(clean.findings.filter(finding => finding.severity === 'warn'), []);
  const sized = await prepareSvg({ projectRoot: root, sourceSvgPath: 'sized.svg', outputDir: 'out/sized', square: false });
  assert.deepEqual(sized.prepared.sourceViewBox, [0, 0, 200, 100]);
  assert.ok(sized.prepared.viewBox[2] > sized.prepared.viewBox[3], 'non-square fit keeps the artwork aspect');
});

test('prepareSvg flags full-bleed backgrounds and hairline marks that vanish at 16px', async () => {
  const root = await project({
    'bg.svg': '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 100"><rect width="100" height="100" fill="#123456"/><circle cx="50" cy="50" r="20" fill="#fff"/></svg>',
    'hair.svg': '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 100"><path d="M0 0 L100 100 M100 0 L0 100" stroke="#000" stroke-width="0.6" fill="none"/></svg>',
  });
  const bg = await prepareSvg({ projectRoot: root, sourceSvgPath: 'bg.svg', outputDir: 'out/bg' });
  assert.ok(bg.findings.some(finding => finding.code === 'svg_full_bleed_background'));
  const hair = await prepareSvg({ projectRoot: root, sourceSvgPath: 'hair.svg', outputDir: 'out/hair' });
  assert.ok(hair.findings.some(finding => finding.code === 'svg_sparse_at_16px'));
});

test('prepareSvg rejects sources it cannot size or render', async () => {
  const root = await project({
    'nosize.svg': '<svg xmlns="http://www.w3.org/2000/svg"><circle cx="5" cy="5" r="4"/></svg>',
    'empty.svg': '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 10 10"><g/></svg>',
    'notsvg.svg': '<html></html>',
  });
  await assert.rejects(prepareSvg({ projectRoot: root, sourceSvgPath: 'nosize.svg' }), /svg_viewbox_unresolvable/);
  await assert.rejects(prepareSvg({ projectRoot: root, sourceSvgPath: 'empty.svg' }), /svg_renders_empty/);
  await assert.rejects(prepareSvg({ projectRoot: root, sourceSvgPath: 'notsvg.svg' }), /svg_root_missing/);
});

test('prepareSvg ignores editor DOCTYPEs and makes color-less marks themeable without changing them', async () => {
  const root = await project({
    'plain.svg': '<?xml version="1.0"?><!DOCTYPE svg PUBLIC "-//W3C//DTD SVG 1.1//EN" "http://www.w3.org/Graphics/SVG/1.1/DTD/svg11.dtd"><svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 60"><path d="M10 50 L50 8 L90 50 Z"/></svg>',
  });
  const result = await prepareSvg({ projectRoot: root, sourceSvgPath: 'plain.svg' });
  assert.equal(result.status, 'pass');
  assert.deepEqual(result.sanitize.removed, []);
  assert.ok(result.findings.some(finding => finding.code === 'svg_made_themeable'));
  const prepared = await fs.readFile(path.join(root, result.outputDir, 'prepared.svg'), 'utf8');
  assert.match(prepared, /fill="currentColor"/);
  assert.doesNotMatch(prepared, /DOCTYPE/i);
});

test('prepareSvg falls back to unoptimized path data when the optimizer cannot rewrite a path', async () => {
  const root = await project({
    'odd.svg': '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 100"><path fill="#111" d="M10 10 T30 30 Q50 10 70 30 T90 10 L90 90 L10 90 Z"/></svg>',
  });
  const result = await prepareSvg({ projectRoot: root, sourceSvgPath: 'odd.svg' });
  assert.equal(result.ok, true);
  assert.ok(result.legibility.ink32 > 0);
});
