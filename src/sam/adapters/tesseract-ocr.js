/**
 * Optional deterministic OCR engine for AgentSam-owned media.
 * Uses the installed Tesseract binary; no package download, provider key or
 * parallel asset store is introduced by a chat request.
 */
import { spawnSync, execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdtemp, writeFile, rm } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { promisify } from 'node:util';
import { defineSamOperation } from '../define.js';

const runFile = promisify(execFile);
const HASH = bytes => createHash('sha256').update(bytes).digest('hex');
const MAX_IMAGE_BYTES = 10 * 1024 * 1024;
const IMAGE_TYPES = Object.freeze({
  'image/png': '.png',
  'image/jpeg': '.jpg',
  'image/webp': '.webp',
});

const probes = new Map();

export function hasTesseract(executable) {
  if (!executable) return false;
  if (probes.get(executable) === true) return true;
  const result = spawnSync(executable, ['--version'], {
    timeout: 4000, encoding: 'utf8', maxBuffer: 2048, windowsHide: true,
    env: { PATH: process.env.PATH || '', HOME: process.env.HOME || '', LANG: 'C' },
  });
  const available = !result.error && result.status === 0 && /tesseract\s+v?\d/i.test(result.stdout || '');
  if (available) probes.set(executable, true);
  return available;
}

/** Discover only; never install software or mutate the user's machine. */
export function findTesseract({ executable = null } = {}) {
  const candidates = [
    executable,
    process.env.AGENTSAM_TESSERACT_BIN,
    'tesseract',
    ...(process.platform === 'darwin' ? ['/opt/homebrew/bin/tesseract', '/usr/local/bin/tesseract'] : []),
    ...(process.platform === 'win32' ? ['C:\\Program Files\\Tesseract-OCR\\tesseract.exe'] : []),
  ];
  return [...new Set(candidates.filter(Boolean))].find(hasTesseract) || null;
}

function parseTesseractTsv(tsv) {
  const words = [];
  const groups = new Map();
  for (const line of String(tsv || '').split(/\r?\n/).slice(1)) {
    if (!line.trim()) continue;
    const columns = line.split('\t');
    if (columns.length < 12 || columns[0] !== '5') continue;
    const text = columns.slice(11).join('\t').trim();
    const confidence = Number(columns[10]);
    const left = Number(columns[6]);
    const top = Number(columns[7]);
    const width = Number(columns[8]);
    const height = Number(columns[9]);
    if (!text || !Number.isFinite(confidence) || confidence < 0 ||
        ![left, top, width, height].every(Number.isFinite) || width < 0 || height < 0) continue;
    const word = {
      text,
      confidence: Number(confidence.toFixed(2)),
      box: { x: left, y: top, width, height },
      page: Number(columns[1]) || 1,
      block: Number(columns[2]) || 0,
      paragraph: Number(columns[3]) || 0,
      line: Number(columns[4]) || 0,
      word: Number(columns[5]) || 0,
    };
    words.push(word);
    const key = [word.page, word.block, word.paragraph, word.line].join(':');
    const group = groups.get(key) || { page: word.page, block: word.block, paragraph: word.paragraph, line: word.line, words: [] };
    group.words.push(word);
    groups.set(key, group);
  }
  const lines = [...groups.values()].map(group => {
    group.words.sort((a, b) => a.word - b.word);
    const left = Math.min(...group.words.map(word => word.box.x));
    const top = Math.min(...group.words.map(word => word.box.y));
    const right = Math.max(...group.words.map(word => word.box.x + word.box.width));
    const bottom = Math.max(...group.words.map(word => word.box.y + word.box.height));
    return {
      text: group.words.map(word => word.text).join(' '),
      box: { x: left, y: top, width: right - left, height: bottom - top },
      confidence: Number((group.words.reduce((sum, word) => sum + word.confidence, 0) / group.words.length).toFixed(2)),
    };
  });
  return {
    text: lines.map(line => line.text).join('\n'),
    words,
    lines,
    wordCount: words.length,
    meanConfidence: words.length
      ? Number((words.reduce((sum, word) => sum + word.confidence, 0) / words.length).toFixed(2))
      : null,
  };
}

export function createTesseractOcrEngine({ executable, timeoutMs = 15000 } = {}) {
  if (!hasTesseract(executable)) throw new TypeError('sam_tesseract_executable_unavailable');
  return async ({ bytes, mimeType, language = 'eng' } = {}) => {
    const mime = String(mimeType || '').toLowerCase();
    const source = bytes instanceof Uint8Array ? Buffer.from(bytes) : null;
    if (!IMAGE_TYPES[mime] || !source?.length || source.length > MAX_IMAGE_BYTES) {
      throw new Error('sam_tesseract_image_invalid_or_oversized');
    }
    const lang = String(language || 'eng').trim();
    if (!/^[a-z0-9_+.-]{2,40}$/i.test(lang)) throw new Error('sam_tesseract_language_invalid');
    const temporaryRoot = await mkdtemp(path.join(os.tmpdir(), 'sam-tesseract-'));
    try {
      const inputPath = path.join(temporaryRoot, 'source' + IMAGE_TYPES[mime]);
      await writeFile(inputPath, source, { mode: 0o600, flag: 'wx' });
      let stdout;
      try {
        ({ stdout } = await runFile(executable, [inputPath, 'stdout', 'tsv', '-l', lang, '--psm', '6'], {
          cwd: temporaryRoot,
          timeout: timeoutMs,
          maxBuffer: 4 * 1024 * 1024,
          windowsHide: true,
          env: { PATH: process.env.PATH || '', HOME: process.env.HOME || '', LANG: 'C' },
        }));
      } catch (error) {
        if (error.killed || error.code === 'ETIMEDOUT') throw new Error('sam_tesseract_timeout');
        const stderr = String(error.stderr || '');
        if (/failed loading language|could not initialize tesseract/i.test(stderr)) {
          throw new Error('sam_tesseract_language_unavailable');
        }
        throw new Error('sam_tesseract_processing_failed');
      }
      return Object.freeze({ engine: 'tesseract', language: lang, ...parseTesseractTsv(stdout) });
    } finally {
      await rm(temporaryRoot, { recursive: true, force: true });
    }
  };
}

function requireIdentity(identity) {
  if (!identity?.accountId || !identity?.actorId || !identity?.installationId) {
    throw new Error('sam_tesseract_trusted_identity_required');
  }
  return identity;
}

function validateSource(source, assetId, identity) {
  if (!source || source.id !== assetId || source.accountId !== identity.accountId ||
      source.installationId !== identity.installationId) throw new Error('sam_tesseract_asset_not_found_or_forbidden');
  if (!IMAGE_TYPES[source.contentType]) throw new Error('sam_tesseract_image_required');
  if (!(source.bytes instanceof Uint8Array) || source.bytes.byteLength < 1 || source.bytes.byteLength > MAX_IMAGE_BYTES) {
    throw new Error('sam_tesseract_image_invalid_or_oversized');
  }
}

const OCR_INPUT = {
  type: 'object',
  properties: {
    assetId: { type: 'string', minLength: 1, maxLength: 128 },
    language: { type: 'string', minLength: 2, maxLength: 40 },
    includeWords: { type: 'boolean' },
  },
  required: ['assetId'],
  additionalProperties: false,
};

export function createTesseractOcrOperations({
  assetStore, resolveTrustedContext, authorize, ocrEngine = null,
  visionAnalyze = null, modelIdentity = null,
} = {}) {
  if (!assetStore?.getOwnedAsset || !assetStore?.writeDerivative ||
      typeof resolveTrustedContext !== 'function' || typeof authorize !== 'function' ||
      (typeof ocrEngine !== 'function' && typeof visionAnalyze !== 'function')) {
    throw new TypeError('sam_media_intelligence_host_dependencies_unavailable');
  }

  const run = async (input, runtime, withVision = false) => {
    const operation = withVision ? 'media.image.analyze' : 'media.image.ocr';
    const identity = requireIdentity(await resolveTrustedContext(runtime));
    const granted = await authorize({
      operation, input, identity,
      policy: { effect: withVision ? 'billable' : 'media_derivative_create', target_scope: 'owned_media' },
    });
    if (granted !== true && granted?.allow !== true) throw new Error('capability_or_resource_denied');
    const source = await assetStore.getOwnedAsset({
      assetId: input.assetId, accountId: identity.accountId,
      actorId: identity.actorId, installationId: identity.installationId,
    });
    validateSource(source, input.assetId, identity);
    const bytes = Buffer.from(source.bytes);
    const sourceHash = HASH(bytes);
    if (source.sha256 && source.sha256 !== sourceHash) throw new Error('sam_tesseract_source_hash_mismatch');
    const recognized = ocrEngine
      ? await ocrEngine({ bytes, mimeType: source.contentType, language: input.language || 'eng' })
      : null;
    const visualAnalysis = withVision && visionAnalyze
      ? await visionAnalyze({
        prompt: input.prompt || 'Describe the visible content, layout, text hierarchy, objects and meaningful visual details. Distinguish what is directly visible from inference.',
        images: [{ mimeType: source.contentType, bytes }],
        context: { sourceAssetId: source.id },
      })
      : null;
    const report = {
      schema: withVision ? 'agentsam.media.image-analysis.v1' : 'agentsam.media.ocr.v1',
      sourceAssetId: source.id,
      sourceSha256: sourceHash,
      sourceMimeType: source.contentType,
      ...(recognized ? {
        ocr: {
          engine: recognized.engine, language: recognized.language, text: recognized.text,
          lines: recognized.lines,
          ...(input.includeWords === false ? {} : { words: recognized.words }),
          wordCount: recognized.wordCount, meanConfidence: recognized.meanConfidence,
        },
      } : {}),
      ...(visualAnalysis ? { visualAnalysis } : {}),
      model: visualAnalysis ? (modelIdentity || { provider: visualAnalysis.provider, model: visualAnalysis.model }) : null,
      createdAt: new Date().toISOString(),
    };
    const reportBytes = Buffer.from(JSON.stringify(report));
    const reportHash = HASH(reportBytes);
    const derivative = await assetStore.writeDerivative({
      accountId: identity.accountId, actorId: identity.actorId,
      installationId: identity.installationId, sourceAssetId: source.id,
      sourceHash, bytes: reportBytes, derivativeHash: reportHash,
      contentType: withVision ? 'application/vnd.agentsam.media-analysis+json' : 'application/vnd.agentsam.media-ocr+json',
      transformations: [
        ...(recognized ? ['tesseract.ocr'] : []),
        ...(visualAnalysis ? ['selected-model.vision'] : []),
      ],
      metadata: {
        analysisType: withVision ? 'image' : 'ocr',
        language: recognized?.language || input.language || null,
        wordCount: recognized?.wordCount || 0,
        model: report.model,
      },
      preservation: 'retain_original',
    });
    if (!derivative?.id || derivative.id === source.id) throw new Error('sam_media_analysis_report_not_created');
    return {
      ...report, analysisAssetId: derivative.id, analysisSha256: reportHash,
      originalPreserved: true,
    };
  };

  const operations = [];
  if (ocrEngine) {
    operations.push(defineSamOperation({
      id: 'media.image.ocr', version: 1, module: 'media', action: 'image.ocr',
      summary: 'Run deterministic Tesseract OCR on an owned image and save a source-linked JSON analysis derivative.',
      description: 'Returns recognized text, word/line boxes and confidence. It does not infer meaning, identity or UI behavior.',
      execution: { lanes: ['local'], model: 'never', network: 'never', sideEffects: 'local_write' },
      risk: 'write', capabilities: ['media.image.read', 'media.image.write'],
      input_schema: OCR_INPUT, handler: (input, runtime) => run(input, runtime, false),
    }));
  }
  if (visionAnalyze) {
    operations.push(defineSamOperation({
      id: 'media.image.analyze', version: 1, module: 'media', action: 'image.analyze',
      summary: 'Analyze an owned image with the exact selected vision-capable model and optional local OCR.',
      description: 'Stores a source-linked analysis report. Provider and model identity are recorded; unsupported models are never substituted.',
      execution: { lanes: ['local'], model: 'required', network: 'optional', sideEffects: 'billable' },
      risk: 'write', capabilities: ['media.image.read', 'media.image.write'],
      input_schema: {
        ...OCR_INPUT,
        properties: {
          ...OCR_INPUT.properties,
          prompt: { type: 'string', maxLength: 1200 },
        },
      },
      handler: (input, runtime) => run(input, runtime, true),
    }));
  }
  return operations;
}
