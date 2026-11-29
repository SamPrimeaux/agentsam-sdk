/**
 * Model-backed transcription operation bound to the exact selected AgentSam model.
 * The host supplies a modality-verified callback; this module owns media access,
 * authorization, source lineage and persistent transcript evidence.
 */
import { createHash } from 'node:crypto';
import { defineSamOperation } from '../define.js';

const HASH = bytes => createHash('sha256').update(bytes).digest('hex');
const MAX_AUDIO_BYTES = 25 * 1024 * 1024;
const AUDIO_TYPES = new Set([
  'audio/aac', 'audio/flac', 'audio/mp3', 'audio/mpeg', 'audio/mp4',
  'audio/ogg', 'audio/opus', 'audio/wav', 'audio/webm', 'audio/x-wav',
]);

function requireIdentity(identity) {
  if (!identity?.accountId || !identity?.actorId || !identity?.installationId) {
    throw new Error('sam_audio_transcription_trusted_identity_required');
  }
  return identity;
}

function validateSource(source, assetId, identity) {
  if (!source || source.id !== assetId || source.accountId !== identity.accountId ||
      source.installationId !== identity.installationId) throw new Error('sam_audio_asset_not_found_or_forbidden');
  if (!AUDIO_TYPES.has(String(source.contentType || '').toLowerCase())) {
    throw new Error('sam_audio_source_type_unsupported');
  }
  if (!(source.bytes instanceof Uint8Array) || source.bytes.byteLength < 1 ||
      source.bytes.byteLength > MAX_AUDIO_BYTES) throw new Error('sam_audio_source_invalid_or_oversized');
}

const INPUT = {
  type: 'object',
  properties: {
    assetId: { type: 'string', minLength: 1, maxLength: 128 },
    language: { type: 'string', minLength: 2, maxLength: 24 },
    prompt: { type: 'string', maxLength: 1200 },
  },
  required: ['assetId'],
  additionalProperties: false,
};

export function createAudioTranscriptionOperations({
  assetStore, resolveTrustedContext, authorize, transcribeAudio, modelIdentity = null,
} = {}) {
  if (!assetStore?.getOwnedAsset || !assetStore?.writeDerivative ||
      typeof resolveTrustedContext !== 'function' || typeof authorize !== 'function' ||
      typeof transcribeAudio !== 'function') {
    throw new TypeError('sam_audio_transcription_host_dependencies_unavailable');
  }

  const execute = async (input, runtime) => {
    const identity = requireIdentity(await resolveTrustedContext(runtime));
    const granted = await authorize({
      operation: 'media.audio.transcribe', input, identity,
      policy: { effect: 'billable', target_scope: 'owned_media' },
    });
    if (granted !== true && granted?.allow !== true) throw new Error('capability_or_resource_denied');
    const source = await assetStore.getOwnedAsset({
      assetId: input.assetId, accountId: identity.accountId,
      actorId: identity.actorId, installationId: identity.installationId,
    });
    validateSource(source, input.assetId, identity);
    const bytes = Buffer.from(source.bytes);
    const sourceHash = HASH(bytes);
    if (source.sha256 && source.sha256 !== sourceHash) throw new Error('sam_audio_source_hash_mismatch');
    const result = await transcribeAudio({
      bytes,
      mimeType: source.contentType,
      language: input.language || null,
      prompt: input.prompt || 'Transcribe the spoken words faithfully. Preserve wording and speaker turns where distinguishable. Do not summarize.',
      context: { sourceAssetId: source.id, sourceSha256: sourceHash },
    });
    const text = String(result?.text || '').trim();
    if (!text) throw new Error('sam_audio_transcription_empty');
    const report = {
      schema: 'agentsam.media.transcript.v1',
      sourceAssetId: source.id,
      sourceSha256: sourceHash,
      sourceMimeType: source.contentType,
      text,
      language: result.language || input.language || null,
      segments: Array.isArray(result.segments) ? result.segments : [],
      timing: Array.isArray(result.segments) && result.segments.length ? (result.timing || 'provider') : 'untimed',
      model: result.provider && result.model ? { provider: result.provider, model: result.model } : modelIdentity,
      usage: result.usage || null,
      cost: result.cost || null,
      createdAt: new Date().toISOString(),
    };
    const reportBytes = Buffer.from(JSON.stringify(report));
    const reportHash = HASH(reportBytes);
    const derivative = await assetStore.writeDerivative({
      accountId: identity.accountId, actorId: identity.actorId,
      installationId: identity.installationId, sourceAssetId: source.id,
      sourceHash, bytes: reportBytes, derivativeHash: reportHash,
      contentType: 'application/vnd.agentsam.media-transcript+json',
      transformations: ['selected-model.audio.transcribe'],
      metadata: {
        analysisType: 'transcript', language: report.language,
        model: report.model, segmentCount: report.segments.length,
      },
      preservation: 'retain_original',
    });
    if (!derivative?.id || derivative.id === source.id) throw new Error('sam_audio_transcript_not_created');
    return {
      ...report, transcriptAssetId: derivative.id,
      transcriptSha256: reportHash, originalPreserved: true,
    };
  };

  return [
    defineSamOperation({
      id: 'media.audio.transcribe', version: 1, module: 'media', action: 'audio.transcribe',
      summary: 'Transcribe an owned audio asset with the exact selected audio-capable model and save a source-linked transcript.',
      description: 'Requires a model whose provider/runtime explicitly supports audio input. No other model is silently substituted.',
      execution: { lanes: ['local'], model: 'required', network: 'required', sideEffects: 'billable' },
      risk: 'write', capabilities: ['media.audio.read', 'media.audio.write'],
      input_schema: INPUT, handler: execute,
    }),
  ];
}
