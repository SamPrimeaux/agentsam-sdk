import { useEffect, useRef, useState, type CSSProperties } from 'react';
import { AudioLines, Mic, MicOff, Settings2, Volume2, VolumeX, X } from 'lucide-react';
import { useWorkStore } from '@/lib/work/store';
import { useCurrentUser } from '@/lib/auth/use-current-user';
import { ModelSelect } from '@/components/workbench/model-select';
import { FALLBACK_VOICE_PREFERENCES, loadVoiceConfig, saveVoicePreferences, type VoiceConfig, type VoicePreferences } from '@/lib/voice/voice-api';
import { BrowserVoiceIO, CloudVoiceIO, VoiceIOError, type VoiceIO } from './voice-io';

type Phase = 'consent' | 'connecting' | 'listening' | 'thinking' | 'speaking' | 'blocked';
type Props = { open: boolean; onClose: () => void; targetId: string; targetKind: 'chat' | 'side'; onSubmit?: (text: string) => Promise<void> };

const MESSAGES: Record<string, string> = {
  mic_denied: 'Microphone access is blocked. Allow it in your browser settings, then try again.',
  mic_unavailable: 'No microphone was found on this device.',
  unsupported: 'Voice needs a browser with microphone and audio support.',
  speech_failed: 'AgentSam couldn’t speak that reply. Still listening.',
};
const errorText = (error: unknown) => (error instanceof VoiceIOError ? MESSAGES[error.code] : null) ?? 'Voice hit a problem. Still listening.';
const label = (speaker: string) => speaker.charAt(0).toUpperCase() + speaker.slice(1);

/** Full-screen voice conversation. Speech runs through /api/voice; the thinking turn uses the normal agent and selected model. */
export function VoiceMode({ open, onClose, targetId, targetKind, onSubmit }: Props) {
  const user = useCurrentUser();
  const [config, setConfig] = useState<VoiceConfig | null>(null);
  const [prefs, setPrefs] = useState<VoicePreferences>(FALLBACK_VOICE_PREFERENCES);
  const [phase, setPhase] = useState<Phase>('connecting');
  const [notice, setNotice] = useState<string | null>(null);
  const [micMuted, setMicMuted] = useState(false);
  const [speakerMuted, setSpeakerMuted] = useState(false);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const io = useRef<VoiceIO | null>(null);
  const run = useRef(0);
  const spoken = useRef('');
  const mark = useRef<HTMLSpanElement>(null);
  const flags = useRef({ micMuted: false, speakerMuted: false });
  const turn = useRef({ onSubmit, targetId, targetKind });
  turn.current = { onSubmit, targetId, targetKind };

  function stop() { run.current++; io.current?.dispose(); io.current = null; }

  async function runTurn(text: string): Promise<string> {
    const { onSubmit: submit, targetId: id, targetKind: kind } = turn.current;
    await (submit ? submit(text) : useWorkStore.getState().send(id, kind, text));
    const state = useWorkStore.getState();
    const items = kind === 'chat' ? state.chats.find(item => item.id === id)?.messages : state.sideTabs.find(item => item.id === id)?.messages;
    const reply = [...(items || [])].reverse().find(message => message.role === 'assistant' && message.content.trim());
    if (!reply || reply.id === spoken.current) return '';
    spoken.current = reply.id;
    return reply.content;
  }

  async function converse(voice: VoiceIO, id: number) {
    while (run.current === id) {
      setPhase('listening');
      let text: string | null;
      try { text = await voice.listen(); }
      catch (error) {
        if (run.current !== id) return;
        if (error instanceof VoiceIOError && error.code === 'mic_denied') { setNotice(errorText(error)); setPhase('blocked'); return; }
        setNotice('I couldn’t catch that. Still listening.');
        continue;
      }
      if (text === null || run.current !== id) return;
      setNotice(null); setPhase('thinking');
      let reply = '';
      try { reply = await runTurn(text); }
      catch (error) {
        if (run.current !== id) return;
        setNotice(error instanceof Error && error.message ? error.message : 'That turn didn’t go through. Still listening.');
        continue;
      }
      if (run.current !== id) return;
      if (!reply) continue;
      setPhase('speaking');
      try { if ((await voice.speak(reply)) === 'cancelled' || run.current !== id) return; }
      catch (error) { if (run.current !== id) return; setNotice(errorText(error)); }
    }
  }

  async function begin(available: boolean, speaker: string) {
    stop();
    const id = run.current;
    setPhase('connecting'); setNotice(null);
    const voice: VoiceIO = available ? new CloudVoiceIO(speaker, (navigator.language || 'en').slice(0, 2)) : new BrowserVoiceIO();
    io.current = voice;
    try { await voice.start(); }
    catch (error) { if (run.current !== id) return; setNotice(errorText(error)); setPhase('blocked'); return; }
    if (run.current !== id) { voice.dispose(); return; }
    voice.setMicMuted(flags.current.micMuted);
    voice.setSpeakerMuted(flags.current.speakerMuted);
    if (voice.needsGesture()) setNotice('Tap the microphone to start.');
    void converse(voice, id);
  }

  useEffect(() => {
    if (!open) { stop(); setSettingsOpen(false); return; }
    let cancelled = false;
    const controller = new AbortController();
    setPhase('connecting'); setNotice(null);
    void loadVoiceConfig(controller.signal).catch(() => null).then(loaded => {
      if (cancelled) return;
      const next = loaded ?? { available: false, speakers: [], preferences: FALLBACK_VOICE_PREFERENCES };
      setConfig(next); setPrefs(next.preferences);
      if (next.preferences.consent !== 'granted') { setPhase('consent'); return; }
      void begin(next.available, next.preferences.speaker);
    });
    return () => { cancelled = true; controller.abort(); stop(); };
    // begin/stop only touch refs and setters; the session restarts solely when the screen opens or closes.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);

  useEffect(() => {
    if (!open) return;
    let frame = 0;
    const tick = () => { mark.current?.style.setProperty('--level', String(io.current?.level() ?? 0)); frame = requestAnimationFrame(tick); };
    frame = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(frame);
  }, [open]);

  if (!open) return null;

  const close = () => { stop(); onClose(); };
  // Start inside the tap so mobile browsers allow audio; save the choice in the background.
  const allow = () => {
    void begin(config?.available ?? false, prefs.speaker);
    void saveVoicePreferences({ consent: 'granted' }).then(setPrefs).catch(() => setPrefs(current => ({ ...current, consent: 'granted' })));
  };
  const toggleMic = () => {
    if (io.current?.needsGesture()) { void io.current.resume().then(() => setNotice(null)); return; }
    const next = !micMuted;
    flags.current.micMuted = next; setMicMuted(next); io.current?.setMicMuted(next);
  };
  const toggleSpeaker = () => {
    const next = !speakerMuted;
    flags.current.speakerMuted = next; setSpeakerMuted(next); io.current?.setSpeakerMuted(next);
  };
  const chooseSpeaker = (speaker: string) => {
    setPrefs(current => ({ ...current, speaker })); io.current?.setSpeaker(speaker);
    void saveVoicePreferences({ speaker }).then(setPrefs).catch(() => {});
  };
  const turnOff = () => { void saveVoicePreferences({ consent: 'declined' }).catch(() => {}); close(); };

  const first = user && !user.isDevFallback ? user.displayName?.trim().split(/\s+/)[0] : '';
  const heading = phase === 'connecting' ? 'Hold tight, connecting…' : first ? `Let’s talk, ${first}` : 'Let’s talk';
  const caption = phase === 'thinking' ? 'Thinking…' : phase === 'speaking' ? 'Speaking' : phase === 'listening' ? (micMuted ? 'Mic is off' : 'Listening') : '';

  return <div className="as-voicemode" role="dialog" aria-modal="true" aria-label="AgentSam voice">
    <header className="as-voicemode__top">
      <button type="button" className="as-voicemode__round" aria-label="Voice settings" onClick={() => setSettingsOpen(true)}><Settings2 size={20} aria-hidden="true" /></button>
    </header>
    {notice ? <div className="as-voicemode__notice" role="status">
      <span>{notice}</span>
      {phase === 'blocked' ? <button type="button" onClick={() => void begin(config?.available ?? false, prefs.speaker)}>Try again</button> : null}
    </div> : null}
    <main className="as-voicemode__stage" data-phase={phase} data-muted={micMuted || undefined}>
      <span ref={mark} className="as-voicemode__mark" aria-hidden="true" style={{ '--as-voicemode-mark': 'url("/brand/agentsam-mark.svg")' } as CSSProperties} />
      <h2>{heading}</h2>
      <p role="status" aria-live="polite">{caption}</p>
    </main>
    <footer className="as-voicemode__dock">
      <button type="button" className="as-voicemode__mic" data-off={micMuted || undefined} aria-pressed={!micMuted}
        aria-label={micMuted ? 'Turn microphone on' : 'Mute microphone'} onClick={toggleMic}>
        {micMuted ? <MicOff size={26} aria-hidden="true" /> : <Mic size={26} aria-hidden="true" />}
      </button>
      <div className="as-voicemode__bar">
        <div className="as-voicemode__model"><ModelSelect /></div>
        <button type="button" className="as-voicemode__round" aria-pressed={speakerMuted} aria-label={speakerMuted ? 'Turn voice replies on' : 'Mute voice replies'} onClick={toggleSpeaker}>
          {speakerMuted ? <VolumeX size={20} aria-hidden="true" /> : <Volume2 size={20} aria-hidden="true" />}
        </button>
        <button type="button" className="as-voicemode__round as-voicemode__round--close" aria-label="End voice session" onClick={close}><X size={22} aria-hidden="true" /></button>
      </div>
    </footer>
    {settingsOpen ? <div className="as-voicemode__sheet-wrap" onPointerDown={event => { if (event.target === event.currentTarget) setSettingsOpen(false); }}>
      <section className="as-voicemode__sheet" role="dialog" aria-label="Voice settings">
        <header><strong>Voice</strong><button type="button" className="as-voicemode__round" aria-label="Close settings" onClick={() => setSettingsOpen(false)}><X size={18} aria-hidden="true" /></button></header>
        {config?.available ? <div role="radiogroup" aria-label="AgentSam voice" className="as-voicemode__voices">
          {config.speakers.map(speaker => <button key={speaker} type="button" role="radio" aria-checked={prefs.speaker === speaker} onClick={() => chooseSpeaker(speaker)}>{label(speaker)}</button>)}
        </div> : <p className="as-voicemode__hint">AgentSam is using your browser’s built-in voice.</p>}
        <button type="button" className="as-voicemode__ghost" onClick={turnOff}>Turn off voice mode</button>
      </section>
    </div> : null}
    {phase === 'consent' ? <section className="as-voicemode__consent" role="alertdialog" aria-labelledby="as-voicemode-consent-title">
      <button type="button" className="as-voicemode__round as-voicemode__consent-close" aria-label="Close" onClick={close}><X size={22} aria-hidden="true" /></button>
      <div className="as-voicemode__consent-body">
        <span className="as-voicemode__consent-icon" aria-hidden="true"><AudioLines size={44} /></span>
        <h2 id="as-voicemode-consent-title">Let AgentSam listen</h2>
        <p>Voice mode uses your microphone. Short clips of what you say are sent to speech services to transcribe you and to speak replies back. AgentSam doesn’t keep the recordings, and you can turn voice off anytime in voice settings.</p>
        <button type="button" className="as-voicemode__primary" onClick={allow}>Allow</button>
        <button type="button" className="as-voicemode__secondary" onClick={close}>Not now</button>
      </div>
    </section> : null}
  </div>;
}
