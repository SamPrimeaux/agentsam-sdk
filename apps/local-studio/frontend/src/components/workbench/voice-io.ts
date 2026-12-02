import { createVad, downsample, encodeWav, rms, speakableText, splitSentences } from '@/lib/voice/audio';
import { synthesizeSpeech, transcribeWav } from '@/lib/voice/voice-api';
import { speechRecognitionConstructor, type BrowserSpeechRecognition } from './voice-session';

export type VoiceErrorCode = 'mic_denied' | 'mic_unavailable' | 'unsupported' | 'speech_failed';
export class VoiceIOError extends Error {
  readonly code: VoiceErrorCode;
  constructor(code: VoiceErrorCode) { super(code); this.code = code; }
}
export type SpeakResult = 'done' | 'interrupted' | 'cancelled';

/** Transport for a voice session. The session loop is identical for the cloud and browser implementations. */
export interface VoiceIO {
  start(): Promise<void>;
  /** Resolves with the next non-empty transcript, or null when cancelled. */
  listen(): Promise<string | null>;
  speak(text: string): Promise<SpeakResult>;
  setMicMuted(muted: boolean): void;
  setSpeakerMuted(muted: boolean): void;
  setSpeaker(speaker: string): void;
  /** True when the browser kept audio suspended because no user gesture started it. */
  needsGesture(): boolean;
  resume(): Promise<void>;
  /** 0..1 level for the orb: microphone while listening, playback while speaking. */
  level(): number;
  cancel(): void;
  dispose(): void;
}

const PREROLL_MS = 320;
const MAX_UTTERANCE_MS = 30_000;
type Waiter = { resolve: (value: string | null) => void; reject: (reason: unknown) => void };

/**
 * Server speech: Whisper transcribes silence-delimited utterances, Aura speaks replies sentence by sentence.
 * Microphone and playback share one AudioContext so speaking over the reply (barge-in) interrupts it.
 */
export class CloudVoiceIO implements VoiceIO {
  private ctx!: AudioContext;
  private stream: MediaStream | null = null;
  private source: MediaStreamAudioSourceNode | null = null;
  // ScriptProcessor is deprecated but works in every browser without a worker or blob-URL CSP allowance.
  private processor: ScriptProcessorNode | null = null;
  private outGain!: GainNode;
  private outAnalyser!: AnalyserNode;
  private outBuffer = new Uint8Array(0);
  private mode: 'listening' | 'speaking' = 'listening';
  private readonly listenVad = createVad({ startMs: 120, endMs: 850, minSpeechMs: 320 });
  private readonly speakVad = createVad({ startMs: 280, endMs: Number.MAX_SAFE_INTEGER, minSpeechMs: 0 });
  private preRoll: Float32Array[] = [];
  private preRollMs = 0;
  private capture: Float32Array[] = [];
  private captureMs = 0;
  private capturing = false;
  private floor = 0.006;
  private micLevel = 0;
  private micMuted = false;
  private speakerMuted = false;
  private ready: Promise<string>[] = [];
  private waiter: Waiter | null = null;
  private currentSource: AudioBufferSourceNode | null = null;
  private stopReason: SpeakResult | null = null;
  private epoch = 0;

  constructor(private speaker: string, private readonly language?: string) {}

  async start(): Promise<void> {
    const Ctor = window.AudioContext || (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    if (!Ctor || !navigator.mediaDevices?.getUserMedia) throw new VoiceIOError('unsupported');
    this.ctx = new Ctor();
    void this.ctx.resume().catch(() => {});
    try {
      this.stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true } });
    } catch (error) {
      const name = (error as DOMException | undefined)?.name;
      void this.ctx.close().catch(() => {});
      throw new VoiceIOError(name === 'NotAllowedError' || name === 'SecurityError' ? 'mic_denied' : 'mic_unavailable');
    }
    this.outGain = this.ctx.createGain();
    this.outAnalyser = this.ctx.createAnalyser();
    this.outAnalyser.fftSize = 512;
    this.outBuffer = new Uint8Array(this.outAnalyser.fftSize);
    this.outGain.connect(this.outAnalyser);
    this.outAnalyser.connect(this.ctx.destination);
    this.source = this.ctx.createMediaStreamSource(this.stream);
    this.processor = this.ctx.createScriptProcessor(2048, 1, 1);
    this.processor.onaudioprocess = event => this.onAudio(event);
    this.source.connect(this.processor);
    this.processor.connect(this.ctx.destination); // never written to, so the output stays silent
  }

  needsGesture() { return this.ctx?.state === 'suspended'; }
  async resume() { if (this.ctx?.state === 'suspended') await this.ctx.resume(); }
  setSpeaker(speaker: string) { this.speaker = speaker; }
  setMicMuted(muted: boolean) { this.micMuted = muted; if (muted) { this.resetCapture(); this.preRoll = []; this.preRollMs = 0; this.listenVad.reset(); } }
  setSpeakerMuted(muted: boolean) {
    this.speakerMuted = muted;
    if (muted && this.currentSource) { this.stopReason = 'done'; this.stopPlayback(); }
  }

  level(): number {
    if (this.mode === 'speaking' && this.currentSource) {
      this.outAnalyser.getByteTimeDomainData(this.outBuffer);
      let sum = 0;
      for (const value of this.outBuffer) { const centered = (value - 128) / 128; sum += centered * centered; }
      return Math.min(1, Math.sqrt(sum / this.outBuffer.length) * 4);
    }
    return this.micMuted ? 0 : Math.min(1, this.micLevel * 9);
  }

  private onAudio(event: AudioProcessingEvent) {
    const chunk = new Float32Array(event.inputBuffer.getChannelData(0));
    const ms = (chunk.length / this.ctx.sampleRate) * 1000;
    const level = rms(chunk);
    this.micLevel = this.micLevel * 0.6 + level * 0.4;
    if (this.micMuted) return;
    if (!this.capturing) {
      this.preRoll.push(chunk);
      this.preRollMs += ms;
      while (this.preRollMs > PREROLL_MS && this.preRoll.length > 1) this.preRollMs -= (this.preRoll.shift()!.length / this.ctx.sampleRate) * 1000;
      if (this.mode === 'listening') this.floor = Math.max(0.003, this.floor * 0.97 + level * 0.03);
    }
    const threshold = Math.max(0.014, this.floor * 3);
    if (this.mode === 'speaking') {
      // Echo cancellation is imperfect, so interrupting the reply needs louder, longer speech than normal listening.
      if (this.speakVad.push(level > threshold * 2.2, ms) === 'start') this.bargeIn();
      return;
    }
    if (this.capturing) { this.capture.push(chunk); this.captureMs += ms; }
    const event_ = this.listenVad.push(level > threshold, ms);
    if (event_ === 'start' && !this.capturing) {
      this.capturing = true; this.capture = [...this.preRoll]; this.captureMs = this.preRollMs;
      this.preRoll = []; this.preRollMs = 0;
    } else if (event_ === 'end') this.finalize();
    else if (event_ === 'discard') this.resetCapture();
    if (this.capturing && this.captureMs > MAX_UTTERANCE_MS) { this.listenVad.reset(); this.finalize(); }
  }

  private bargeIn() {
    this.stopReason = 'interrupted';
    this.stopPlayback();
    this.mode = 'listening';
    this.listenVad.begin();
    this.capturing = true; this.capture = [...this.preRoll]; this.captureMs = this.preRollMs;
    this.preRoll = []; this.preRollMs = 0;
  }

  private resetCapture() { this.capture = []; this.captureMs = 0; this.capturing = false; }

  private finalize() {
    const chunks = this.capture;
    this.resetCapture();
    const pcm = new Float32Array(chunks.reduce((n, chunk) => n + chunk.length, 0));
    let offset = 0;
    for (const chunk of chunks) { pcm.set(chunk, offset); offset += chunk.length; }
    const transcript = transcribeWav(encodeWav(downsample(pcm, this.ctx.sampleRate)), this.language);
    if (this.waiter) { const waiter = this.waiter; this.waiter = null; transcript.then(waiter.resolve, waiter.reject); }
    else { transcript.catch(() => {}); this.ready.push(transcript); }
  }

  async listen(): Promise<string | null> {
    this.mode = 'listening';
    for (;;) {
      const text = this.ready.length
        ? await this.ready.shift()!
        : await new Promise<string | null>((resolve, reject) => { this.waiter = { resolve, reject }; });
      if (text === null) return null;
      if (text.trim()) return text.trim();
    }
  }

  async speak(text: string): Promise<SpeakResult> {
    const chunks = splitSentences(speakableText(text));
    if (!chunks.length || this.speakerMuted) return 'done';
    const epoch = ++this.epoch;
    this.stopReason = null; this.mode = 'speaking'; this.speakVad.reset();
    const synthesize = (sentence: string) => synthesizeSpeech(sentence, this.speaker).then(data => this.ctx.decodeAudioData(data));
    let next = synthesize(chunks[0]);
    next.catch(() => {});
    try {
      for (let i = 0; i < chunks.length; i++) {
        const buffer = await next;
        if (epoch !== this.epoch) return 'cancelled';
        if (this.stopReason) return this.stopReason;
        if (i + 1 < chunks.length) { next = synthesize(chunks[i + 1]); next.catch(() => {}); }
        await this.play(buffer);
        if (this.stopReason) return this.stopReason;
      }
      return 'done';
    } catch {
      if (epoch !== this.epoch) return 'cancelled';
      throw new VoiceIOError('speech_failed');
    } finally {
      if (epoch === this.epoch && this.mode === 'speaking') { this.mode = 'listening'; this.listenVad.reset(); }
    }
  }

  private play(buffer: AudioBuffer): Promise<void> {
    return new Promise(resolve => {
      const node = this.ctx.createBufferSource();
      node.buffer = buffer;
      node.connect(this.outGain);
      node.onended = () => { if (this.currentSource === node) this.currentSource = null; resolve(); };
      this.currentSource = node;
      node.start();
    });
  }
  private stopPlayback() { try { this.currentSource?.stop(); } catch { /* already stopped */ } }

  cancel() {
    this.epoch++;
    this.stopReason = 'cancelled';
    this.stopPlayback();
    if (this.waiter) { const waiter = this.waiter; this.waiter = null; waiter.resolve(null); }
    this.resetCapture();
    this.ready = [];
  }

  dispose() {
    this.cancel();
    if (this.processor) { this.processor.onaudioprocess = null; this.processor.disconnect(); }
    this.source?.disconnect();
    this.stream?.getTracks().forEach(track => track.stop());
    void this.ctx?.close().catch(() => {});
    this.processor = null; this.source = null; this.stream = null;
  }
}

/** Fallback for installs without the Workers AI binding: the browser's own recognition and synthesis. No barge-in. */
export class BrowserVoiceIO implements VoiceIO {
  private recognizer: BrowserSpeechRecognition | null = null;
  private cancelled = false;
  private micMuted = false;
  private speakerMuted = false;

  async start() {
    if (!speechRecognitionConstructor() || !('speechSynthesis' in window)) throw new VoiceIOError('unsupported');
  }
  needsGesture() { return false; }
  async resume() {}
  setSpeaker() {}
  level() { return 0; }
  setMicMuted(muted: boolean) { this.micMuted = muted; if (muted) this.recognizer?.abort(); }
  setSpeakerMuted(muted: boolean) { this.speakerMuted = muted; if (muted) speechSynthesis.cancel(); }

  listen(): Promise<string | null> {
    return new Promise((resolve, reject) => {
      const attempt = () => {
        if (this.cancelled) { resolve(null); return; }
        if (this.micMuted) { setTimeout(attempt, 400); return; }
        const Recognition = speechRecognitionConstructor();
        if (!Recognition) { reject(new VoiceIOError('unsupported')); return; }
        const recognition = new Recognition();
        this.recognizer = recognition;
        recognition.lang = navigator.language || 'en-US';
        recognition.continuous = false;
        recognition.interimResults = false;
        let settled = false;
        recognition.onresult = result => {
          const text = Array.from(result.results).filter(item => item.isFinal).map(item => item[0]?.transcript || '').join(' ').trim();
          if (text && !settled) { settled = true; resolve(text); }
        };
        recognition.onerror = failure => {
          if (failure.error === 'not-allowed' || failure.error === 'service-not-allowed') { settled = true; reject(new VoiceIOError('mic_denied')); }
        };
        recognition.onend = () => { if (!settled) setTimeout(attempt, 200); };
        try { recognition.start(); } catch { setTimeout(attempt, 500); }
      };
      attempt();
    });
  }

  speak(text: string): Promise<SpeakResult> {
    return new Promise(resolve => {
      const chunks = splitSentences(speakableText(text));
      if (!chunks.length || this.speakerMuted) { resolve('done'); return; }
      chunks.forEach((chunk, index) => {
        const utterance = new SpeechSynthesisUtterance(chunk);
        utterance.lang = navigator.language || 'en-US';
        if (index === chunks.length - 1) {
          utterance.onend = () => resolve(this.cancelled ? 'cancelled' : 'done');
          utterance.onerror = () => resolve(this.cancelled ? 'cancelled' : 'done');
        }
        speechSynthesis.speak(utterance);
      });
    });
  }

  cancel() { this.cancelled = true; this.recognizer?.abort(); if ('speechSynthesis' in window) speechSynthesis.cancel(); }
  dispose() { this.cancel(); this.recognizer = null; }
}
