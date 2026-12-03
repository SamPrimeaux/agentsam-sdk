import { parseArgs } from 'node:util';
import { usageError } from '../errors/index.js';
import { discoverPdfRuntime, inspectPdf, extractPdf } from '../sam/adapters/pdf-document.js';

export async function runDocument(argv) {
  const { values, positionals } = parseArgs({ args: argv, allowPositionals: true, options: {
    output: { type: 'string' }, 'start-page': { type: 'string' }, 'end-page': { type: 'string' },
    ocr: { type: 'string' }, render: { type: 'boolean' }, language: { type: 'string' },
    json: { type: 'boolean' },
  } });
  const [command, source, ...extra] = positionals;
  if (extra.length || !['doctor', 'inspect', 'extract'].includes(command) || (command !== 'doctor' && !source) || (command === 'doctor' && source)) {
    throw usageError('Use agentsam document doctor|inspect FILE.pdf|extract FILE.pdf --output NEW_DIRECTORY', { command: 'document', args: argv });
  }
  const result = command === 'doctor' ? await discoverPdfRuntime() :
    command === 'inspect' ? await inspectPdf(source) :
    await extractPdf(source, { outputDir: values.output, startPage: Number(values['start-page'] ?? 1),
      endPage: values['end-page'] == null ? undefined : Number(values['end-page']),
      ocr: values.ocr ?? 'auto', render: values.render, language: values.language ?? 'eng' });
  console.log(JSON.stringify(result, null, 2));
  if (['partial', 'failed', 'needs_review'].includes(result.status)) process.exitCode = 2;
}
