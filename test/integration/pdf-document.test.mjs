import test from 'node:test';
import assert from 'node:assert/strict';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { createHash } from 'node:crypto';
import { discoverPdfRuntime, inspectPdf, extractPdf, parsePopplerPage } from '../../src/sam/adapters/pdf-document.js';
import { runDocument } from '../../src/commands/document.js';

// Real two-page PDF, generated from original test text, with valid xref offsets.
function fixturePdf({ blank = false } = {}) {
  const first = 'BT /F1 18 Tf 72 720 Td (AgentSam document extraction fixture) Tj ET';
  const second = blank ? 'q Q' : 'BT /F1 18 Tf 72 720 Td (Second page with distinct evidence) Tj ET';
  const objects = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Kids [3 0 R 4 0 R] /Count 2 >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 5 0 R >> >> /Contents 6 0 R >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 5 0 R >> >> /Contents 7 0 R >>',
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>',
    '<< /Length ' + first.length + ' >>\nstream\n' + first + '\nendstream',
    '<< /Length ' + second.length + ' >>\nstream\n' + second + '\nendstream',
  ];
  let pdf = '%PDF-1.4\n';
  const offsets = [0];
  for (const [i, object] of objects.entries()) {
    offsets.push(Buffer.byteLength(pdf));
    pdf += (i + 1) + ' 0 obj\n' + object + '\nendobj\n';
  }
  const xref = Buffer.byteLength(pdf);
  pdf += 'xref\n0 ' + offsets.length + '\n0000000000 65535 f \n' + offsets.slice(1).map(o => String(o).padStart(10,'0') + ' 00000 n \n').join('');
  pdf += 'trailer\n<< /Size ' + offsets.length + ' /Root 1 0 R >>\nstartxref\n' + xref + '\n%%EOF\n';
  return Buffer.from(pdf);
}
test('layout parser decodes entities and rejects missing pages', () => {
  assert.throws(() => parsePopplerPage('<html/>', 1), /page_missing/);
  const p = parsePopplerPage('<page width="612" height="792"><block xMin="1" yMin="2" xMax="100" yMax="30"><line xMin="1" yMin="2" xMax="100" yMax="30"><word xMin="1" yMin="2" xMax="100" yMax="30">A&amp;B</word></line></block></page>', 1);
  assert.equal(p.blocks[0].text, 'A&B');
  assert.equal(p.blocks[0].box.width, 99);
});
test('real PDF extraction, render, stable identities, source grounding and no overwrite', async t => {
  const runtime = await discoverPdfRuntime();
  if (!runtime.native || !runtime.render) return t.skip('Poppler not installed');
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'sam-pdf-test-'));
  try {
    const source = path.join(dir, 'report.pdf');
    const bytes = fixturePdf();
    await fs.writeFile(source, bytes);
    const inspection = await inspectPdf(source);
    assert.equal(inspection.pageCount, 2);
    const outputDir = path.join(dir, 'out');
    const manifest = await extractPdf(source, { outputDir, render: true, ocr: 'off' });
    assert.equal(manifest.status, 'complete');
    assert.equal(manifest.unitCount, 2);
    assert.equal(manifest.sourceHash, 'sha256:' + createHash('sha256').update(bytes).digest('hex'));
    assert.deepEqual(await fs.readFile(path.join(outputDir, 'source.pdf')), bytes);
    const unit = JSON.parse(await fs.readFile(path.join(outputDir, 'units/000001.json'), 'utf8'));
    assert.match(unit.text, /AgentSam document extraction fixture/);
    assert.equal(unit.width, 612);
    assert.ok(unit.blocks[0].box.width > 0);
    const png = await fs.readFile(path.join(outputDir, unit.previewKey));
    assert.equal(png.subarray(1,4).toString(), 'PNG');
    const segment = JSON.parse(await fs.readFile(path.join(outputDir, 'segments/000002.json'), 'utf8'));
    assert.equal(segment.grounding[0].pageStart, 2);
    assert.match(segment.content, /Second page/);
    await fs.access(path.join(outputDir, segment.artifact_key));
    const again = await extractPdf(source, { outputDir: path.join(dir, 'again'), startPage: 2, endPage: 2, ocr: 'off' });
    assert.equal(again.unitCount, 1);
    const replay = JSON.parse(await fs.readFile(path.join(dir, 'again/segments/000002.json'), 'utf8'));
    assert.equal(replay.segment_id, segment.segment_id);
    await assert.rejects(extractPdf(source, { outputDir, ocr: 'off' }), /EEXIST/);
    await assert.rejects(extractPdf(source, { outputDir: path.join(dir, 'invalid'), endPage: 3 }), /range/);
    if (!runtime.ocr) await assert.rejects(extractPdf(source, { outputDir: path.join(dir, 'ocr'), ocr: 'required' }), /ocr_runtime_unavailable/);
  } finally { await fs.rm(dir, { recursive: true, force: true }); }
});


test('textless pages are not silently marked complete or emitted as empty segments', async t => {
  const runtime = await discoverPdfRuntime();
  if (!runtime.native) return t.skip('Poppler not installed');
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'sam-pdf-empty-'));
  try {
    const source = path.join(dir, 'blank.pdf');
    await fs.writeFile(source, fixturePdf({ blank: true }));
    const outputDir = path.join(dir, 'out');
    const result = await extractPdf(source, { outputDir, ocr: 'off' });
    assert.equal(result.status, 'needs_review');
    assert.equal(result.unitCount, 2);
    const units = JSON.parse(await fs.readFile(path.join(outputDir, 'units/index.json'), 'utf8'));
    assert.equal(units[1].needsReview, true);
    const segments = JSON.parse(await fs.readFile(path.join(outputDir, 'segments/index.json'), 'utf8'));
    assert.equal(segments.length, 1);
  } finally { await fs.rm(dir, { recursive: true, force: true }); }
});


test('document CLI reports invalid syntax with a structured usage error', async () => {
  await assert.rejects(runDocument(['unknown']), error => {
    assert.equal(error.exitCode, 2);
    assert.equal(error.envelope?.reason, 'input_invalid');
    assert.match(error.message, /Use agentsam document/);
    return true;
  });
});
