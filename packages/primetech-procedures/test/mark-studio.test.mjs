import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import opentype from 'opentype.js';
import sharp from 'sharp';
import { buildWordmark, proposeMarks, selectMark } from '../src/creative/mark-studio.js';

async function project(files = {}) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'pt-mark-'));
  for (const [name, content] of Object.entries(files)) {
    await fs.mkdir(path.dirname(path.join(root, name)), { recursive: true });
    await fs.writeFile(path.join(root, name), content);
  }
  return root;
}

const good = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 100"><circle cx="50" cy="50" r="38" fill="#0a7"/><path d="M30 55 L50 25 L70 55 Z" fill="#fff"/></svg>';
const hairline = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 100"><path d="M5 50 L95 50" stroke="#000" stroke-width="0.4" fill="none"/></svg>';
const hostile = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 100" onload="x()"><script>alert(1)</script><rect x="20" y="20" width="60" height="60" fill="#c33"/></svg>';

function squareFont() {
  const glyph = (name, unicode) => {
    const p = new opentype.Path();
    p.moveTo(100, 0); p.lineTo(100, 700); p.lineTo(500, 700); p.lineTo(500, 0); p.close();
    return new opentype.Glyph({ name, unicode, advanceWidth: 600, path: p });
  };
  const notdef = new opentype.Glyph({ name: '.notdef', unicode: 0, advanceWidth: 600, path: new opentype.Path() });
  return new opentype.Font({ familyName: 'TestSquare', styleName: 'Regular', unitsPerEm: 1000, ascender: 800, descender: -200, glyphs: [notdef, glyph('A', 65), glyph('B', 66)] });
}

test('proposeMarks ranks candidates, rejects broken ones, and renders a contact sheet with the reference', async () => {
  const reference = await sharp({ create: { width: 120, height: 80, channels: 4, background: '#445566' } }).png().toBuffer();
  const root = await project({ 'ref/old-logo.png': reference });
  const result = await proposeMarks({
    projectRoot: root, brand: 'acme', referencePath: 'ref/old-logo.png',
    candidates: [
      { id: 'thin', svg: hairline }, { id: 'solid', svg: good }, { id: 'hostile', svg: hostile },
      { id: 'broken', svg: '<svg xmlns="http://www.w3.org/2000/svg"><rect width="5" height="5"/></svg>' },
    ],
  });
  assert.equal(result.ok, true);
  assert.equal(result.order[0], 'solid');
  assert.equal(result.candidates.find(c => c.id === 'broken').ok, false);
  assert.ok(result.candidates.find(c => c.id === 'hostile').ok, 'hostile content is sanitized, not rejected');
  const prepared = await fs.readFile(path.join(root, result.candidates.find(c => c.id === 'hostile').preparedPath), 'utf8');
  assert.doesNotMatch(prepared, /script|onload/i);
  const sheet = await sharp(path.join(root, result.sheet)).metadata();
  assert.equal(sheet.width, 24 + 4 * (256 + 24)); // reference + three usable candidates
  await assert.rejects(proposeMarks({ projectRoot: root, brand: 'acme', candidates: [{ id: 'a', svg: 'nope' }] }), /mark_candidate_svg_invalid/);
  await assert.rejects(proposeMarks({ projectRoot: root, brand: 'Bad Name', candidates: [{ id: 'a', svg: good }] }), /brand_invalid/);
});

test('selectMark promotes a verified candidate, records provenance, and guards review status and tampering', async () => {
  const root = await project();
  const proposal = await proposeMarks({ projectRoot: root, brand: 'acme', candidates: [{ id: 'solid', svg: good }, { id: 'thin', svg: hairline }] });
  await assert.rejects(selectMark({ projectRoot: root, brand: 'acme', proposalDir: proposal.outputDir, candidateId: 'thin' }), /mark_candidate_needs_review/);
  await assert.rejects(selectMark({ projectRoot: root, brand: 'other', proposalDir: proposal.outputDir, candidateId: 'solid' }), /mark_proposal_brand_mismatch/);
  const chosen = await selectMark({ projectRoot: root, brand: 'acme', proposalDir: proposal.outputDir, candidateId: 'solid' });
  assert.equal(chosen.mark.path, 'brand/acme/acme-mark.svg');
  assert.equal(chosen.mark.previousSha256, null);
  assert.match(await fs.readFile(path.join(root, chosen.mark.path), 'utf8'), /<svg/);
  const saved = JSON.parse(await fs.readFile(path.join(root, chosen.recordPath), 'utf8'));
  assert.equal(saved.selectedFrom.candidate, 'solid');
  const again = await selectMark({ projectRoot: root, brand: 'acme', proposalDir: proposal.outputDir, candidateId: 'thin', acceptReview: true });
  assert.equal(again.mark.previousSha256, chosen.mark.sha256);
  assert.equal(again.selectedFrom.acceptedReview, true);
  await fs.appendFile(path.join(root, proposal.candidates.find(c => c.id === 'solid').preparedPath), '<!-- edited -->');
  await assert.rejects(selectMark({ projectRoot: root, brand: 'acme', proposalDir: proposal.outputDir, candidateId: 'solid' }), /mark_candidate_changed_since_proposal/);
});

test('buildWordmark outlines text into a real vector with no live text and validates inputs', async () => {
  const font = squareFont();
  const root = await project({ 'fonts/test.ttf': Buffer.from(font.toArrayBuffer()) });
  const result = await buildWordmark({ projectRoot: root, brand: 'acme', text: 'AB', fontPath: 'fonts/test.ttf', letterSpacing: 0.05 });
  assert.equal(result.ok, true);
  assert.equal(result.wordmark.outlined, true);
  assert.equal(result.wordmark.font.family, 'TestSquare');
  const svg = await fs.readFile(path.join(root, result.outputDir, 'prepared.svg'), 'utf8');
  assert.doesNotMatch(svg, /<text/i);
  assert.match(svg, /<path/);
  assert.equal(result.findings.some(f => f.code === 'svg_text_not_outlined'), false);
  const [x, y, w, h] = result.prepared.viewBox;
  assert.ok(w > h, 'two glyphs make a wide wordmark (not forced square)');
  await assert.rejects(buildWordmark({ projectRoot: root, brand: 'acme', text: 'AZ', fontPath: 'fonts/test.ttf' }), /wordmark_font_missing_glyphs:Z/);
  await assert.rejects(buildWordmark({ projectRoot: root, brand: 'acme', text: '  ', fontPath: 'fonts/test.ttf' }), /wordmark_text_invalid/);
  await fs.writeFile(path.join(root, 'fonts/bad.ttf'), 'not a font');
  await assert.rejects(buildWordmark({ projectRoot: root, brand: 'acme', text: 'A', fontPath: 'fonts/bad.ttf' }), /wordmark_font_unreadable/);
});
