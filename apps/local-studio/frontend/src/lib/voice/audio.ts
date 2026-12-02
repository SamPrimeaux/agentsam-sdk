/** Pure audio and text helpers for AgentSam voice mode. No browser APIs, so they are unit-testable. */
export const STT_SAMPLE_RATE = 16000;

export function rms(samples: Float32Array): number {
  if (!samples.length) return 0;
  let sum = 0;
  for (let i = 0; i < samples.length; i++) sum += samples[i] * samples[i];
  return Math.sqrt(sum / samples.length);
}

/** Box-filter decimation to the speech-to-text rate; keeps speech intelligible without a resampler dependency. */
export function downsample(input: Float32Array, inRate: number, outRate = STT_SAMPLE_RATE): Float32Array {
  if (outRate >= inRate) return input;
  const ratio = inRate / outRate;
  const out = new Float32Array(Math.floor(input.length / ratio));
  for (let i = 0; i < out.length; i++) {
    const start = Math.floor(i * ratio);
    const end = Math.min(input.length, Math.floor((i + 1) * ratio));
    let sum = 0;
    for (let j = start; j < end; j++) sum += input[j];
    out[i] = sum / Math.max(1, end - start);
  }
  return out;
}

/** 16-bit PCM mono WAV: decodes everywhere, so Whisper never depends on a browser-specific container. */
export function encodeWav(samples: Float32Array, sampleRate = STT_SAMPLE_RATE): Blob {
  const buffer = new ArrayBuffer(44 + samples.length * 2);
  const view = new DataView(buffer);
  const text = (offset: number, value: string) => { for (let i = 0; i < value.length; i++) view.setUint8(offset + i, value.charCodeAt(i)); };
  text(0, 'RIFF'); view.setUint32(4, 36 + samples.length * 2, true); text(8, 'WAVE'); text(12, 'fmt ');
  view.setUint32(16, 16, true); view.setUint16(20, 1, true); view.setUint16(22, 1, true);
  view.setUint32(24, sampleRate, true); view.setUint32(28, sampleRate * 2, true); view.setUint16(32, 2, true); view.setUint16(34, 16, true);
  text(36, 'data'); view.setUint32(40, samples.length * 2, true);
  for (let i = 0; i < samples.length; i++) {
    const clamped = Math.max(-1, Math.min(1, samples[i]));
    view.setInt16(44 + i * 2, clamped < 0 ? clamped * 0x8000 : clamped * 0x7fff, true);
  }
  return new Blob([buffer], { type: 'audio/wav' });
}

/** Turns a markdown reply into text that sounds natural when read aloud. */
export function speakableText(markdown: string): string {
  return markdown
    .replace(/```[\s\S]*?```/g, ' Code block omitted. ')
    .replace(/`([^`]*)`/g, '$1')
    .replace(/!\[[^\]]*\]\([^)]*\)/g, '')
    .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
    .replace(/https?:\/\/\S+/g, 'link')
    .replace(/^\s{0,3}#{1,6}\s+/gm, '')
    .replace(/^\s*[-*+]\s+/gm, '')
    .replace(/^\s*\d+\.\s+/gm, '')
    .replace(/[*_~>|]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
}

/** Sentence-sized chunks so playback can start after the first sentence while the next is synthesized. */
export function splitSentences(text: string, max = 260): string[] {
  const sentences = text.split(/(?<=[.!?])\s+/).map(s => s.trim()).filter(Boolean);
  const out: string[] = [];
  const push = (value: string) => {
    let rest = value;
    while (rest.length > max) {
      const cut = Math.max(rest.lastIndexOf(', ', max), rest.lastIndexOf(' ', max));
      const at = cut > max / 3 ? cut + 1 : max;
      out.push(rest.slice(0, at).trim());
      rest = rest.slice(at).trim();
    }
    if (rest) out.push(rest);
  };
  let current = '';
  for (const sentence of sentences) {
    if (current && (current + ' ' + sentence).length > max) { push(current); current = sentence; }
    else current = current ? current + ' ' + sentence : sentence;
  }
  if (current) push(current);
  return out;
}

export type VadEvent = 'start' | 'end' | 'discard' | null;
export interface Vad {
  readonly speaking: boolean;
  push(active: boolean, ms: number): VadEvent;
  /** Enter the speaking state directly, used when barge-in hands an utterance to the listener. */
  begin(): void;
  reset(): void;
}
/** Speech-activity state machine with onset and hangover timing. Thresholds are chosen by the caller. */
export function createVad({ startMs = 120, endMs = 900, minSpeechMs = 300 } = {}): Vad {
  let speaking = false, above = 0, below = 0, speechMs = 0;
  return {
    get speaking() { return speaking; },
    push(active, ms) {
      if (!speaking) {
        above = active ? above + ms : 0;
        if (above >= startMs) { speaking = true; below = 0; speechMs = above; return 'start'; }
        return null;
      }
      speechMs += ms;
      below = active ? 0 : below + ms;
      if (below < endMs) return null;
      const long = speechMs >= minSpeechMs;
      speaking = false; above = 0; below = 0; speechMs = 0;
      return long ? 'end' : 'discard';
    },
    begin() { speaking = true; below = 0; speechMs = startMs; },
    reset() { speaking = false; above = 0; below = 0; speechMs = 0; },
  };
}
