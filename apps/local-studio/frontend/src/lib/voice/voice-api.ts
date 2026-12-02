/** Client for the authenticated /api/voice endpoints. Audio goes to Workers AI; the brain turn uses the normal agent. */
export type VoiceConsent = 'granted' | 'declined' | null;
export type VoicePreferences = { consent: VoiceConsent; speaker: string };
export type VoiceConfig = { available: boolean; speakers: string[]; preferences: VoicePreferences };

export const FALLBACK_VOICE_PREFERENCES: VoicePreferences = { consent: null, speaker: 'asteria' };

async function failure(response: Response): Promise<Error> {
  const data = await response.json().catch(() => null);
  return Error(typeof data?.error === 'string' ? data.error : `voice_http_${response.status}`);
}

export async function loadVoiceConfig(signal?: AbortSignal): Promise<VoiceConfig> {
  const response = await fetch('/api/voice/config', { credentials: 'same-origin', headers: { accept: 'application/json' }, signal });
  if (!response.ok) throw await failure(response);
  const data = await response.json();
  return { available: Boolean(data?.available), speakers: Array.isArray(data?.speakers) ? data.speakers : [], preferences: { ...FALLBACK_VOICE_PREFERENCES, ...(data?.preferences || {}) } };
}

export async function saveVoicePreferences(patch: Partial<VoicePreferences>): Promise<VoicePreferences> {
  const response = await fetch('/api/voice/settings', {
    method: 'PUT', credentials: 'same-origin', headers: { 'content-type': 'application/json', accept: 'application/json' }, body: JSON.stringify(patch),
  });
  if (!response.ok) throw await failure(response);
  return (await response.json()).preferences as VoicePreferences;
}

export async function transcribeWav(wav: Blob, language?: string, signal?: AbortSignal): Promise<string> {
  const query = language && /^[a-z]{2,3}$/i.test(language) ? `?language=${encodeURIComponent(language)}` : '';
  const response = await fetch(`/api/voice/transcribe${query}`, { method: 'POST', credentials: 'same-origin', headers: { 'content-type': 'audio/wav' }, body: wav, signal });
  if (!response.ok) throw await failure(response);
  return String((await response.json()).text ?? '');
}

export async function synthesizeSpeech(text: string, speaker: string, signal?: AbortSignal): Promise<ArrayBuffer> {
  const response = await fetch('/api/voice/speak', {
    method: 'POST', credentials: 'same-origin', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ text, speaker }), signal,
  });
  if (!response.ok) throw await failure(response);
  return response.arrayBuffer();
}
