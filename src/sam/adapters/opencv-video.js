/**
 * Optional SAM OpenCV video engine, installed only by an authenticated host.
 * Uses existing installation-owned asset storage, SAM receipts and approval.
 * No model-visible filesystem paths, provider assumptions or parallel media DB.
 */
import { spawnSync, execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdtemp, writeFile, rm } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { defineSamOperation } from '../define.js';

const runFile = promisify(execFile);
const ENGINE = fileURLToPath(new URL('../../../python/agentsam_sdk/media/opencv.py', import.meta.url));
const SHA256 = bytes => createHash('sha256').update(bytes).digest('hex');
const MAX_SOURCE_BYTES = 50 * 1024 * 1024;
const MAX_CONCURRENT_JOBS = 2;
const VIDEO_TYPES = Object.freeze({
  'video/mp4': '.mp4', 'video/quicktime': '.mov',
  'video/webm': '.webm', 'video/x-matroska': '.mkv',
  'video/x-msvideo': '.avi',
});

const openCvProbes = new Map();

/** Probe an installed Python interpreter; never install packages from chat. */
export function hasOpenCv(pythonExecutable) {
  if (!pythonExecutable || !existsSync(ENGINE)) return false;
  if (openCvProbes.get(pythonExecutable) === true) return true;
  const probe = spawnSync(pythonExecutable, ['-c', 'import cv2; print(cv2.__version__)'], {
    timeout: 5000, encoding: 'utf8', maxBuffer: 1024, windowsHide: true,
    env: { PATH: process.env.PATH || '', PYTHONNOUSERSITE: '1' },
  });
  const available = !probe.error && probe.status === 0 && /^\d+\.\d+/.test((probe.stdout || '').trim());
  if (available) openCvProbes.set(pythonExecutable, true);
  return available;
}

/** Prefer a project-specific Python extra; fall back to a host-provided Python. */
export function findOpenCvPython({ pythonExecutable = null } = {}) {
  const sdkRoot = path.resolve(path.dirname(ENGINE), '../../../');
  const candidates = [
    pythonExecutable,
    process.env.AGENTSAM_OPENCV_PYTHON,
    path.join(sdkRoot, 'python', '.venv', 'bin', 'python'),
    path.join(sdkRoot, 'python', '.venv', 'Scripts', 'python.exe'),
    'python3',
    ...(process.platform === 'win32' ? ['python'] : []),
  ];
  return [...new Set(candidates.filter(Boolean))].find(hasOpenCv) || null;
}

const OPTIONS = {
  type: 'object',
  properties: {
    assetId: { type: 'string', minLength: 1, maxLength: 128 },
    sampleCount: { type: 'integer', minimum: 1, maximum: 12 },
    maxWidth: { type: 'integer', minimum: 64, maximum: 960 },
    jpegQuality: { type: 'integer', minimum: 40, maximum: 90 },
    language: { type: 'string', minLength: 2, maxLength: 40 },
    samplingStrategy: { type: 'string', enum: ['change_aware', 'uniform'] },
    visionFrameLimit: { type: 'integer', minimum: 1, maximum: 4 },
  },
  required: ['assetId'], additionalProperties: false,
};

function requireIdentity(identity) {
  if (!identity?.accountId || !identity?.actorId || !identity?.installationId) {
    throw new Error('sam_opencv_trusted_identity_required');
  }
  return identity;
}

function validSource(source, requestedId, identity) {
  if (!source || source.id !== requestedId || source.accountId !== identity.accountId ||
      source.installationId !== identity.installationId) throw new Error('sam_opencv_asset_not_found_or_forbidden');
  if (!VIDEO_TYPES[source.contentType]) throw new Error('sam_opencv_video_required');
  if (!(source.bytes instanceof Uint8Array) || source.bytes.byteLength < 1 || source.bytes.byteLength > MAX_SOURCE_BYTES) {
    throw new Error('sam_opencv_source_invalid_or_oversized');
  }
}

/** Return actual executable SAM operations. No Python/OpenCV means no tools. */
export function createOpenCvVideoOperations({ assetStore, resolveTrustedContext, authorize, pythonExecutable,
                                               ocrEngine = null, visionAnalyze = null, modelIdentity = null,
                                               timeoutMs = 45000 } = {}) {
  if (!assetStore?.getOwnedAsset || !assetStore?.writeDerivative ||
      typeof resolveTrustedContext !== 'function' || typeof authorize !== 'function' ||
      !hasOpenCv(pythonExecutable)) {
    throw new TypeError('sam_opencv_host_dependencies_unavailable');
  }
  let running = 0;
  const execute = async (input, runtime, saveFrames, analyze = false) => {
    if (running >= MAX_CONCURRENT_JOBS) throw new Error('sam_opencv_host_busy');
    running += 1;
    let temporaryRoot = null;
    try {
      const identity = requireIdentity(await resolveTrustedContext(runtime));
      const operation = analyze ? 'media.video.analyze' : saveFrames ? 'media.video.sample_frames' : 'media.video.inspect';
      const granted = await authorize({
        operation, input, identity,
        policy: { effect: analyze && visionAnalyze ? 'billable' : saveFrames ? 'media_derivative_create' : 'media_asset_read', target_scope: 'owned_media' },
      });
      if (granted !== true && granted?.allow !== true) throw new Error('capability_or_resource_denied');
      const source = await assetStore.getOwnedAsset({
        assetId: input.assetId, accountId: identity.accountId,
        actorId: identity.actorId, installationId: identity.installationId,
      });
      validSource(source, input.assetId, identity);
      const sourceBytes = Buffer.from(source.bytes);
      const sourceHash = SHA256(sourceBytes);
      if (source.sha256 && source.sha256 !== sourceHash) throw new Error('sam_opencv_source_hash_mismatch');
      temporaryRoot = await mkdtemp(path.join(os.tmpdir(), 'sam-opencv-'));
      const inputPath = path.join(temporaryRoot, 'source' + VIDEO_TYPES[source.contentType]);
      await writeFile(inputPath, sourceBytes, { mode: 0o600, flag: 'wx' });
      const args = [ENGINE, '--input', inputPath,
        '--samples', String(input.sampleCount ?? 8),
        '--width', String(input.maxWidth ?? 640),
        '--quality', String(input.jpegQuality ?? 76),
        '--strategy', String(input.samplingStrategy || 'change_aware'),
      ];
      if (saveFrames || analyze) args.push('--include-frames');
      let stdout;
      try {
        ({ stdout } = await runFile(pythonExecutable, args, {
          cwd: temporaryRoot, timeout: timeoutMs, maxBuffer: 14 * 1024 * 1024,
          windowsHide: true,
          env: { PATH: process.env.PATH || '', PYTHONNOUSERSITE: '1', PYTHONDONTWRITEBYTECODE: '1' },
        }));
      } catch (error) {
        if (error.killed || error.code === 'ETIMEDOUT') throw new Error('sam_opencv_timeout');
        // The Python engine emits structured codes; do not leak stderr or paths.
        let failure = null;
        try { failure = JSON.parse(String(error.stderr || '').trim()); } catch { /* intentionally ignored */ }
        if (failure?.ok === false && /^opencv_[a-z0-9_]+$/.test(failure.code || '')) {
          throw new Error('sam_' + failure.code);
        }
        throw new Error('sam_opencv_processing_failed');
      }
      let result;
      try { result = JSON.parse(stdout); }
      catch { throw new Error('sam_opencv_output_invalid'); }
      if (result?.ok !== true || result.schema !== 'agentsam.media.opencv-video.v1' ||
          !Array.isArray(result.samples) || result.samples.length < 1 || result.samples.length > 12) {
        throw new Error('sam_opencv_output_invalid');
      }
      const { samples, ...rest } = result;
      const base = { ...rest, sourceAssetId: source.id, sourceSha256: sourceHash };
      if (!saveFrames && !analyze) {
        if (samples.some(item => item.jpeg_base64)) throw new Error('sam_opencv_unexpected_frame_bytes');
        return { ...base, samples };
      }
      // Validate all frame bytes before writing any derivatives. All resulting
      // objects inherit lineage and account/installation scope from the source.
      const verified = samples.map(sample => {
        if (!Number.isInteger(sample.frame_index) || typeof sample.jpeg_base64 !== 'string' ||
            sample.jpeg_base64.length > 2_000_000 || !/^[A-Za-z0-9+/]+={0,2}$/.test(sample.jpeg_base64)) {
          throw new Error('sam_opencv_frame_invalid');
        }
        const bytes = Buffer.from(sample.jpeg_base64, 'base64');
        if (bytes.length < 4 || bytes.length > 1_500_000 || bytes[0] !== 0xff || bytes[1] !== 0xd8) {
          throw new Error('sam_opencv_frame_invalid');
        }
        return { sample, bytes };
      });
      const frames = [];
      const visionIndexes = new Set();
      if (analyze && visionAnalyze && verified.length) {
        visionIndexes.add(0);
        if (verified.length > 1) visionIndexes.add(verified.length - 1);
        const ranked = verified.map((item, index) => ({
          index, score: Number(item.sample.visual_change_score) || 0,
        })).sort((a, b) => b.score - a.score || a.index - b.index);
        const limit = Math.min(4, Math.max(1, Number(input.visionFrameLimit) || 4));
        for (const item of ranked) {
          if (visionIndexes.size >= limit) break;
          if ([...visionIndexes].every(chosen => Math.abs(chosen - item.index) > 0)) visionIndexes.add(item.index);
        }
        while (visionIndexes.size > limit) visionIndexes.delete([...visionIndexes].sort((a, b) => b - a)[0]);
      }
      for (let index = 0; index < verified.length; index += 1) {
        const { sample, bytes } = verified[index];
        const frameHash = SHA256(bytes);
        const ocr = analyze && ocrEngine
          ? await ocrEngine({ bytes, mimeType: 'image/jpeg', language: input.language || 'eng' })
          : null;
        const visualAnalysis = analyze && visionAnalyze && visionIndexes.has(index)
          ? await visionAnalyze({
            prompt: 'Describe the visible interface, objects, text hierarchy, controls and state in this video frame. Distinguish what is directly visible from inference. Do not invent actions that cannot be established from this single frame.',
            images: [{ mimeType: 'image/jpeg', bytes }],
            context: { sourceAssetId: source.id, frameIndex: sample.frame_index, timestampMs: sample.timestamp_ms },
          })
          : null;
        const derivative = await assetStore.writeDerivative({
          accountId: identity.accountId, actorId: identity.actorId,
          installationId: identity.installationId, sourceAssetId: source.id,
          sourceHash, bytes, derivativeHash: frameHash, contentType: 'image/jpeg',
          transformations: ['opencv.video.sample_frame'],
          metadata: {
            frameIndex: sample.frame_index, timestampMs: sample.timestamp_ms,
            timestampEstimated: sample.timestamp_estimated !== false,
            visualChangeScore: sample.visual_change_score,
            ...(ocr?.text ? { ocrText: String(ocr.text).slice(0, 1000) } : {}),
            ...(visualAnalysis?.text ? { visualSummary: String(visualAnalysis.text).slice(0, 1000) } : {}),
          },
          preservation: 'retain_original',
        });
        if (!derivative?.id || derivative.id === source.id) throw new Error('sam_opencv_derivative_not_created');
        frames.push({
          assetId: derivative.id, sha256: frameHash, bytes: bytes.length,
          frame_index: sample.frame_index, timestamp_ms: sample.timestamp_ms,
          timestamp_estimated: sample.timestamp_estimated !== false,
          visual_change_score: sample.visual_change_score,
          ...(ocr ? { ocr: { text: ocr.text, lines: ocr.lines, words: ocr.words, wordCount: ocr.wordCount, meanConfidence: ocr.meanConfidence } } : {}),
          ...(visualAnalysis ? { visualAnalysis } : {}),
        });
      }
      if (!analyze) return { ...base, frames, originalPreserved: true };
      const report = {
        schema: 'agentsam.media.video-analysis.v1',
        sourceAssetId: source.id, sourceSha256: sourceHash,
        video: base.video, sampling: base.sampling, frames,
        model: modelIdentity || null,
        engines: { video: 'opencv', ocr: ocrEngine ? 'tesseract' : null, vision: visionAnalyze ? 'selected-model' : null },
        visionFramesAnalyzed: frames.filter(frame => frame.visualAnalysis).length,
        visionFrameLimit: Math.min(4, Math.max(1, Number(input.visionFrameLimit) || 4)),
        createdAt: new Date().toISOString(),
        limitations: [
          'OpenCV visual-change scores are numeric evidence, not semantic scene labels.',
          'Vision descriptions are limited to the selected model and sampled frames.',
          'OCR confidence is engine-reported and should be reviewed for critical text.',
        ],
      };
      const reportBytes = Buffer.from(JSON.stringify(report));
      const reportHash = SHA256(reportBytes);
      const reportAsset = await assetStore.writeDerivative({
        accountId: identity.accountId, actorId: identity.actorId,
        installationId: identity.installationId, sourceAssetId: source.id,
        sourceHash, bytes: reportBytes, derivativeHash: reportHash,
        contentType: 'application/vnd.agentsam.media-analysis+json',
        transformations: [
          'opencv.video.analyze',
          ...(ocrEngine ? ['tesseract.ocr'] : []),
          ...(visionAnalyze ? ['selected-model.vision'] : []),
        ],
        metadata: { analysisType: 'video', frameCount: frames.length, model: modelIdentity || null },
        preservation: 'retain_original',
      });
      if (!reportAsset?.id || reportAsset.id === source.id) throw new Error('sam_opencv_analysis_report_not_created');
      return {
        ...base, frames, analysisAssetId: reportAsset.id,
        analysisSha256: reportHash, analysis: report,
        originalPreserved: true,
      };
    } finally {
      if (temporaryRoot) await rm(temporaryRoot, { recursive: true, force: true });
      running -= 1;
    }
  };
  const operations = [
    defineSamOperation({
      id: 'media.video.inspect', version: 1, module: 'media', action: 'video.inspect',
      summary: 'Inspect an owned video with OpenCV: dimensions, nominal FPS, frame count, timecoded samples and numeric visual-change scores.',
      description: 'Model-independent OpenCV inspection. Results do not interpret scene contents or assert UI behavior.',
      execution: { lanes: ['local'], model: 'never', network: 'optional', sideEffects: 'none' },
      risk: 'read_only', capabilities: ['media.video.read'],
      input_schema: OPTIONS, handler: (input, runtime) => execute(input, runtime, false),
    }),
    defineSamOperation({
      id: 'media.video.sample_frames', version: 1, module: 'media', action: 'video.sample_frames',
      summary: 'Extract up to 12 timecoded JPEG frames from an owned video into the existing Media Library as immutable derivatives.',
      description: 'Requires host authorization for derivative creation; keeps source bytes intact.',
      execution: { lanes: ['local'], model: 'never', network: 'optional', sideEffects: 'local_write' },
      risk: 'write', capabilities: ['media.video.write'],
      input_schema: OPTIONS, handler: (input, runtime) => execute(input, runtime, true),
    }),
  ];
  if (ocrEngine || visionAnalyze) {
    operations.push(defineSamOperation({
      id: 'media.video.analyze', version: 1, module: 'media', action: 'video.analyze',
      summary: 'Analyze an owned video with timecoded OpenCV frames, optional Tesseract OCR and the exact selected vision-capable model.',
      description: 'Saves immutable frame derivatives and a source-linked JSON report. Semantic analysis is used only when the selected model explicitly supports image input.',
      execution: { lanes: ['local'], model: visionAnalyze ? 'required' : 'never', network: visionAnalyze ? 'optional' : 'never', sideEffects: visionAnalyze ? 'billable' : 'local_write' },
      risk: 'write', capabilities: ['media.video.read', 'media.video.write'],
      input_schema: OPTIONS,
      handler: (input, runtime) => execute(input, runtime, true, true),
    }));
  }
  return operations;
}
