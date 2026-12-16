import { recordWorkersAIUsage } from "@inneranimalmedia/agentsam-local-shared/workers-ai-accounting";
/**
 * Voice transport for AgentSam's full-screen voice mode.
 *
 * Speech-to-text and text-to-speech run on the Workers AI binding (AGENTSAM_WAI).
 * The thinking turn stays on the existing authenticated agent, so any chat model
 * the user selects can be the voice brain. Consent and speaker live in the
 * existing agentsam_user_ui_preferences JSON row under the "voice" namespace.
 */
const STT_MODEL = '@cf/openai/whisper-large-v3-turbo';
const TTS_MODEL = '@cf/deepgram/aura-1';
export const VOICE_SPEAKERS = Object.freeze(['asteria', 'luna', 'stella', 'athena', 'hera', 'orion', 'arcas', 'orpheus', 'perseus', 'helios', 'zeus', 'angus']);
const DEFAULT_SPEAKER = 'asteria';
const MAX_AUDIO_BYTES = 8 * 1024 * 1024;
const MAX_SPEAK_CHARS = 1200;
const MAX_SETTINGS_BYTES = 1024;

const respond = (data, status = 200) => new Response(JSON.stringify(data), {
  status,
  headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'private, no-store' },
});
const fail = (code, status) => respond({ ok: false, error: code }, status);
const bindingReady = env => Boolean(env?.AGENTSAM_WAI && typeof env.AGENTSAM_WAI.run === 'function');

function wavDurationSeconds(bytes) {
  if (!(bytes instanceof Uint8Array) || bytes.length < 44) return null;
  const ascii = (start, length) => String.fromCharCode(...bytes.subarray(start, start + length));
  if (ascii(0, 4) !== 'RIFF' || ascii(8, 4) !== 'WAVE') return null;
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let offset = 12, byteRate = 0, dataBytes = 0;
  while (offset + 8 <= bytes.length) {
    const chunk = ascii(offset, 4);
    const size = view.getUint32(offset + 4, true);
    if (size > bytes.length || offset + 8 + size > bytes.length) break;
    if (chunk === 'fmt ' && size >= 16) byteRate = view.getUint32(offset + 16, true);
    if (chunk === 'data') dataBytes = size;
    offset += 8 + size + (size % 2);
  }
  return byteRate > 0 && dataBytes > 0 ? dataBytes / byteRate : null;
}

function toBase64(bytes) {
  let binary = '';
  for (let i = 0; i < bytes.length; i += 0x8000) binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(binary);
}
function decode(raw) {
  try { const value = JSON.parse(raw || '{}'); return value && typeof value === 'object' && !Array.isArray(value) ? value : {}; }
  catch { return {}; }
}
export function normalizeVoicePreferences(value) {
  return {
    consent: value?.consent === 'granted' || value?.consent === 'declined' ? value.consent : null,
    speaker: VOICE_SPEAKERS.includes(value?.speaker) ? value.speaker : DEFAULT_SPEAKER,
  };
}
async function readRow(env, accountId) {
  if (!accountId || !env?.DB?.prepare) return {};
  const row = await env.DB.prepare('SELECT ui_preferences_json FROM agentsam_user_ui_preferences WHERE account_id = ? LIMIT 1').bind(accountId).first();
  return decode(row?.ui_preferences_json);
}

async function settings(request, env, accountId) {
  if (!accountId) return fail('unauthorized', 401);
  if (!env?.DB?.prepare) return fail('preferences_unavailable', 503);
  if (request.method !== 'PUT') return fail('method_not_allowed', 405);
  if (!request.headers.get('content-type')?.toLowerCase().startsWith('application/json')) return fail('json_content_type_required', 415);
  const raw = await request.text();
  if (raw.length > MAX_SETTINGS_BYTES) return fail('preferences_invalid', 413);
  let input;
  try { input = JSON.parse(raw); } catch { return fail('preferences_invalid', 400); }
  if (!input || typeof input !== 'object' || Array.isArray(input)
    || Object.keys(input).some(key => key !== 'consent' && key !== 'speaker')
    || ('consent' in input && input.consent !== 'granted' && input.consent !== 'declined')
    || ('speaker' in input && !VOICE_SPEAKERS.includes(input.speaker)))
    return fail('preferences_invalid', 400);
  const previous = await readRow(env, accountId);
  const next = normalizeVoicePreferences({ ...previous.voice, ...input });
  await env.DB.prepare('INSERT INTO agentsam_user_ui_preferences (account_id,ui_preferences_json,updated_at) VALUES (?,?,unixepoch()) '
    + 'ON CONFLICT(account_id) DO UPDATE SET ui_preferences_json=excluded.ui_preferences_json,updated_at=unixepoch()')
    .bind(accountId, JSON.stringify({ ...previous, voice: next })).run();
  return respond({ ok: true, preferences: next });
}

async function transcribe(request, env, accountId) {
  if (request.method !== 'POST') return fail('method_not_allowed', 405);
  if (!bindingReady(env)) return fail('voice_unavailable', 503);
  if (!request.headers.get('content-type')?.toLowerCase().startsWith('audio/')) return fail('audio_content_type_required', 415);
  if (Number(request.headers.get('content-length')) > MAX_AUDIO_BYTES) return fail('audio_too_large', 413);
  const bytes = new Uint8Array(await request.arrayBuffer());
  if (!bytes.length) return fail('audio_empty', 400);
  if (bytes.length > MAX_AUDIO_BYTES) return fail('audio_too_large', 413);
  const language = new URL(request.url).searchParams.get('language');
  if (language && !/^[a-z]{2,3}$/i.test(language)) return fail('language_invalid', 400);
  const startedAt = Date.now();
  const audioSeconds = wavDurationSeconds(bytes);
  try {
    const result = await env.AGENTSAM_WAI.run(STT_MODEL, {
      audio: toBase64(bytes), vad_filter: true, ...(language ? { language: language.toLowerCase() } : {}),
    });
    await recordWorkersAIUsage(env.DB, {
      accountId, modelId: STT_MODEL, usage: result, providerRequestId: result?.id || result?.request_id || null, usageKind: 'voice_transcription',
      eventType: 'model', sourceClient: 'voice', units: audioSeconds ? { audioSeconds } : {},
      durationMs: Date.now() - startedAt, status: 'ok',
    });
    return respond({ ok: true, text: String(result?.text ?? '').trim() });
  } catch (error) {
    await recordWorkersAIUsage(env.DB, {
      accountId, modelId: STT_MODEL, usageKind: 'voice_transcription', eventType: 'model',
      sourceClient: 'voice', units: audioSeconds ? { audioSeconds } : {},
      durationMs: Date.now() - startedAt, status: 'failed',
      errorCode: String(error?.code || error?.status || 'transcription_failed').slice(0, 100),
    });
    console.warn('voice_transcribe_error', String(error?.message || error).slice(0, 120));
    return fail('transcription_failed', 502);
  }
}

async function speak(request, env, accountId) {
  if (request.method !== 'POST') return fail('method_not_allowed', 405);
  if (!bindingReady(env)) return fail('voice_unavailable', 503);
  if (!request.headers.get('content-type')?.toLowerCase().startsWith('application/json')) return fail('json_content_type_required', 415);
  let input;
  try { input = JSON.parse(await request.text()); } catch { return fail('speech_invalid', 400); }
  const text = typeof input?.text === 'string' ? input.text.trim() : '';
  const speaker = input?.speaker ?? DEFAULT_SPEAKER;
  if (!text || text.length > MAX_SPEAK_CHARS || !VOICE_SPEAKERS.includes(speaker)) return fail('speech_invalid', 400);
  const startedAt = Date.now();
  try {
    const out = await env.AGENTSAM_WAI.run(TTS_MODEL, { text, speaker, encoding: 'mp3' }, { returnRawResponse: true });
    const body = out instanceof Response ? out.body : out;
    if (!body) throw new Error('speech_response_empty');
    await recordWorkersAIUsage(env.DB, {
      accountId, modelId: TTS_MODEL, usage: out, usageKind: 'voice_synthesis',
      eventType: 'model', sourceClient: 'voice', units: { characters: text.length },
      durationMs: Date.now() - startedAt, status: 'ok',
    });
    return new Response(body, { status: 200, headers: { 'content-type': 'audio/mpeg', 'cache-control': 'private, no-store' } });
  } catch (error) {
    await recordWorkersAIUsage(env.DB, {
      accountId, modelId: TTS_MODEL, usageKind: 'voice_synthesis', eventType: 'model',
      sourceClient: 'voice', units: { characters: text.length }, durationMs: Date.now() - startedAt,
      status: 'failed', errorCode: String(error?.code || error?.status || 'speech_failed').slice(0, 100),
    });
    console.warn('voice_speak_error', String(error?.message || error).slice(0, 120));
    return fail('speech_failed', 502);
  }
}

export async function handleVoiceRequest(request, env, { userId, accountId } = {}) {
  if (!userId) return fail('unauthorized', 401);
  const url = new URL(request.url);
  if (request.method !== 'GET' && request.headers.get('origin') && request.headers.get('origin') !== url.origin)
    return fail('origin_not_allowed', 403);
  switch (url.pathname) {
    case '/api/voice/config': {
      if (request.method !== 'GET') return fail('method_not_allowed', 405);
      const previous = await readRow(env, accountId).catch(() => ({}));
      return respond({ ok: true, available: bindingReady(env), speakers: VOICE_SPEAKERS, preferences: normalizeVoicePreferences(previous.voice) });
    }
    case '/api/voice/settings': return settings(request, env, accountId);
    case '/api/voice/transcribe': return transcribe(request, env, accountId);
    case '/api/voice/speak': return speak(request, env, accountId);
    default: return fail('not_found', 404);
  }
}
