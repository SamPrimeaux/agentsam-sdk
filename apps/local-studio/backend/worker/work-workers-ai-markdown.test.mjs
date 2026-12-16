import assert from 'node:assert/strict';
import test from 'node:test';
import { handleWorkersAIMarkdownRequest, isWorkersAIMarkdownRequest } from './work-workers-ai-markdown.js';

function mockBinding({ supported = [{ extension: 'pdf', mimeType: 'application/pdf' }], results = [] } = {}) {
  const calls = [];
  const binding = {
    calls,
    toMarkdown(files, options) {
      if (files === undefined) return { supported: async () => supported };
      calls.push({ files, options });
      return results;
    },
  };
  return binding;
}

function mockDb({ attachmentRows = [] } = {}) {
  const writes = [];
  const queries = [];
  return {
    writes,
    queries,
    prepare(sql) {
      queries.push(sql);
      return {
        bind(...values) {
          return {
            async all() { return { results: attachmentRows }; },
            async run() { writes.push({ sql, values }); return { success: true }; },
          };
        },
      };
    },
  };
}

test('Workers AI Markdown routes are explicit and require AGENTSAM_WAI', async () => {
  assert.equal(isWorkersAIMarkdownRequest('/api/work/markdown/supported'), true);
  assert.equal(isWorkersAIMarkdownRequest('/api/work/markdown/convert'), true);
  assert.equal(isWorkersAIMarkdownRequest('/api/work/markdown/anything'), false);
  const response = await handleWorkersAIMarkdownRequest(
    new Request('https://agentsam.test/api/work/markdown/supported'), {}, 'acct_1',
  );
  assert.equal(response.status, 503);
  assert.deepEqual(await response.json(), { ok: false, error: 'workers_ai_markdown_binding_unavailable', binding: 'AGENTSAM_WAI' });
});

test('supported formats come from AGENTSAM_WAI.toMarkdown().supported()', async () => {
  const binding = mockBinding();
  const response = await handleWorkersAIMarkdownRequest(
    new Request('https://agentsam.test/api/work/markdown/supported'),
    { AGENTSAM_WAI: binding }, 'acct_1',
  );
  const payload = await response.json();
  assert.equal(response.status, 200);
  assert.equal(payload.binding, 'AGENTSAM_WAI');
  assert.deepEqual(payload.formats, [{ extension: 'pdf', mimeType: 'application/pdf' }]);
});

test('uploaded PDFs convert through AGENTSAM_WAI and conversion tokens are recorded without fake neurons', async () => {
  const binding = mockBinding({ results: [{ id: 'md_1', name: 'brief.pdf', format: 'markdown', mimetype: 'application/pdf', tokens: 24, data: '# Brief' }] });
  const db = mockDb();
  const form = new FormData();
  form.append('files', new Blob(['pdf-bytes'], { type: 'application/pdf' }), 'brief.pdf');
  form.append('options', JSON.stringify({ output: { format: 'markdown' }, image: { descriptionLanguage: 'fr' }, pdf: { metadata: false } }));
  const response = await handleWorkersAIMarkdownRequest(
    new Request('https://agentsam.test/api/work/markdown/convert', { method: 'POST', body: form }),
    { AGENTSAM_WAI: binding, DB: db }, 'acct_1',
  );
  const payload = await response.json();
  assert.equal(response.status, 200);
  assert.equal(payload.results[0].data, '# Brief');
  assert.equal(payload.results[0].tokens, 24);
  assert.equal(binding.calls.length, 1);
  assert.deepEqual(binding.calls[0].options, {
    conversionOptions: { output: { format: 'markdown' }, image: { descriptionLanguage: 'fr' }, pdf: { metadata: false } },
  });
  assert.equal(db.writes.length, 1);
  assert.match(db.writes[0].sql, /agentsam_usage_events/);
  assert.equal(db.writes[0].values.includes(24), true);
  assert.equal(db.writes[0].values[8], null);
  assert.equal(db.writes[0].values.includes('workers_ai_markdown_usage_unreported'), true);
});

test('persisted attachments are fetched by account-scoped ID from ARTIFACTS, never by caller-supplied R2 key', async () => {
  const pdfBytes = new TextEncoder().encode('%PDF-1.7 fake');
  const imageBytes = new Uint8Array([0xff, 0xd8, 0xff, 0xd9]);
  const binding = mockBinding({ supported: [{ extension: 'pdf', mimeType: 'application/pdf' }, { extension: 'jpeg', mimeType: 'image/jpeg' }], results: [
    { name: 'from-r2.pdf', format: 'text', mimetype: 'application/pdf', tokens: 5, data: 'Converted PDF' },
    { name: 'cat.jpeg', format: 'markdown', mimetype: 'image/jpeg', tokens: 10, data: 'A cat sitting on a desk.' },
  ] });
  const db = mockDb({ attachmentRows: [
    { id: 'ast_file1', file_name: 'from-r2.pdf', mime_type: 'application/pdf', file_size_bytes: pdfBytes.byteLength, r2_key: 'accounts/acct_1/attachments/ast_file1' },
    { id: 'ast_image1', file_name: 'cat.jpeg', mime_type: 'image/jpeg', file_size_bytes: imageBytes.byteLength, r2_key: 'accounts/acct_1/attachments/ast_image1' },
  ] });
  const fetchedKeys = [];
  const response = await handleWorkersAIMarkdownRequest(
    new Request('https://agentsam.test/api/work/markdown/convert', {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ attachment_ids: ['ast_file1', 'ast_image1'] }),
    }),
    {
      AGENTSAM_WAI: binding,
      DB: db,
      ARTIFACTS: { async get(key) { fetchedKeys.push(key); const bytes = key.endsWith('ast_image1') ? imageBytes : pdfBytes; return { async arrayBuffer() { return bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength); } }; } },
    },
    'acct_1',
  );
  const payload = await response.json();
  assert.equal(response.status, 200);
  assert.equal(payload.results[0].data, 'Converted PDF');
  assert.equal(payload.results[1].data, 'A cat sitting on a desk.');
  assert.deepEqual(binding.calls[0].files.map((file) => file.name), ['from-r2.pdf', 'cat.jpeg']);
  assert.deepEqual(fetchedKeys, ['accounts/acct_1/attachments/ast_file1', 'accounts/acct_1/attachments/ast_image1']);
  assert.match(db.queries[0], /account_id = \?/);
  assert.equal(db.queries[0].includes('r2_key = ?'), false);
  assert.equal(db.writes[0].values[0], 'acct_1');
});

test('unsupported file types return an explicit result without calling the converter', async () => {
  const binding = mockBinding();
  const form = new FormData();
  form.append('files', new Blob(['archive'], { type: 'application/zip' }), 'archive.zip');
  const response = await handleWorkersAIMarkdownRequest(
    new Request('https://agentsam.test/api/work/markdown/convert', { method: 'POST', body: form }),
    { AGENTSAM_WAI: binding, DB: mockDb() }, 'acct_1',
  );
  const payload = await response.json();
  assert.equal(response.status, 200);
  assert.equal(payload.results[0].format, 'error');
  assert.equal(payload.results[0].error, 'unsupported_file_format');
  assert.equal(binding.calls.length, 0);
});
