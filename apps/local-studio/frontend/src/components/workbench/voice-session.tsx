/** Browser speech is a capability-gated voice transport; text turns use the existing authenticated AgentSam agent. */
type SpeechResult = { isFinal: boolean; 0: { transcript: string } };
type RecognitionEvent = { resultIndex: number; results: ArrayLike<SpeechResult> };
type SpeechError = { error?: string };
export type BrowserSpeechRecognition = {
  lang: string; continuous: boolean; interimResults: boolean;
  onresult: ((event: RecognitionEvent) => void) | null;
  onerror: ((event: SpeechError) => void) | null;
  onend: (() => void) | null;
  start(): void; stop(): void; abort(): void;
};
type SpeechRecognitionConstructor = new () => BrowserSpeechRecognition;
export function speechRecognitionConstructor(): SpeechRecognitionConstructor | null {
  if (typeof window === 'undefined') return null;
  const host = window as typeof window & { SpeechRecognition?: SpeechRecognitionConstructor; webkitSpeechRecognition?: SpeechRecognitionConstructor };
  return host.SpeechRecognition || host.webkitSpeechRecognition || null;
}
export function canDictate() { return Boolean(speechRecognitionConstructor()); }

/** One-shot dictation; the transcript remains an editable draft and is never submitted automatically. */
export function startDictation(onText: (text: string) => void, onStatus: (status: string) => void): () => void {
  const Constructor = speechRecognitionConstructor();
  if (!Constructor) { onStatus('Dictation is unavailable in this browser.'); return () => {}; }
  const recognition = new Constructor();
  recognition.lang = navigator.language || 'en-US';
  recognition.continuous = false;
  recognition.interimResults = false;
  recognition.onresult = event => {
    const text = Array.from(event.results).filter(result => result.isFinal).map(result => result[0]?.transcript || '').join(' ').trim();
    if (text) onText(text);
  };
  recognition.onerror = event => onStatus(event.error === 'not-allowed' ? 'Microphone permission was denied.' : `Dictation unavailable: ${event.error || 'speech service error'}`);
  try { recognition.start(); onStatus('Listening for dictation…'); }
  catch { onStatus('Could not start dictation. Check microphone permissions.'); }
  return () => { recognition.onend = null; recognition.onresult = null; recognition.abort(); };
}
