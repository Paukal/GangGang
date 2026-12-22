import { signal } from '@angular/core';

/** Voice messages: up to 2 minutes, mono, ~48 kbit/s (≈0.7 MB for 2 minutes). */
export const MAX_VOICE_SECONDS = 120;
const BITS = 48_000;
/** Bars in the stored waveform. */
const BARS = 40;

export interface VoiceClip {
  blob: Blob;
  ext: 'm4a' | 'webm' | 'ogg';
  /** Seconds. */
  duration: number;
  /** Waveform: one digit 0–9 per bar. */
  peaks: string;
}

/** AAC in MP4 first: every phone plays it (iPhones can't always play WebM/Opus). */
function voiceFormat(): { mimeType: string; ext: VoiceClip['ext'] } | null {
  if (typeof MediaRecorder === 'undefined') return null;
  const candidates: [string, VoiceClip['ext']][] = [
    ['audio/mp4;codecs=mp4a.40.2', 'm4a'],
    ['audio/mp4', 'm4a'],
    ['audio/webm;codecs=opus', 'webm'],
    ['audio/webm', 'webm'],
    ['audio/ogg;codecs=opus', 'ogg'],
  ];
  for (const [mimeType, ext] of candidates) {
    if (MediaRecorder.isTypeSupported(mimeType)) return { mimeType, ext };
  }
  return null;
}

export const canRecordVoice = () =>
  !!voiceFormat() && typeof navigator !== 'undefined' && !!navigator.mediaDevices?.getUserMedia;

/** Squeezes the level samples into BARS digits (0–9), scaled to the loudest moment. */
export function toPeaks(levels: number[], bars = BARS): string {
  if (!levels.length) return '';
  const out: number[] = [];
  for (let i = 0; i < bars; i++) {
    const from = Math.floor((i * levels.length) / bars);
    const to = Math.max(from + 1, Math.floor(((i + 1) * levels.length) / bars));
    out.push(Math.max(...levels.slice(from, to)));
  }
  const top = Math.max(...out, 0.0001);
  return out.map((v) => Math.min(9, Math.round((v / top) * 9))).join('');
}

/**
 * One recording at a time: start() asks for the microphone, stop() returns the clip,
 * cancel() throws it away. `seconds` and `level` (0–1) drive the recording bar.
 */
export class VoiceRecorder {
  readonly seconds = signal(0);
  readonly level = signal(0);
  readonly active = signal(false);

  private stream: MediaStream | null = null;
  private generation = 0;
  private recorder: MediaRecorder | null = null;
  private audio: AudioContext | null = null;
  private chunks: Blob[] = [];
  private levels: number[] = [];
  private startedAt = 0;
  private timer: ReturnType<typeof setInterval> | null = null;
  private format: ReturnType<typeof voiceFormat> = null;
  /** Called when the 2-minute limit is reached (the caller then sends it). */
  onLimit: (() => void) | null = null;

  async start(): Promise<void> {
    if (this.active()) return;
    const generation = ++this.generation;
    this.format = voiceFormat();
    if (!this.format) throw new Error("This phone can't record voice messages here.");
    // Speech: keep the phone's voice processing (echo cancellation, noise suppression).
    const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
    if (generation !== this.generation) {
      stream.getTracks().forEach((track) => track.stop());
      return;
    }
    this.stream = stream;
    try {
      this.begin(this.format.mimeType, stream);
    } catch (error) {
      this.release();
      throw error;
    }
  }

  private begin(mimeType: string, stream: MediaStream): void {
    this.chunks = [];
    this.levels = [];
    this.recorder = new MediaRecorder(stream, {
      mimeType,
      audioBitsPerSecond: BITS,
    });
    const chunks = this.chunks;
    this.recorder.ondataavailable = (e) => e.data.size && chunks.push(e.data);
    // Permission revocation or a disconnected microphone can end recording
    // without a user action. Explicit stop() installs its own completion handler.
    const recorder = this.recorder;
    recorder.onstop = () => {
      if (this.recorder === recorder) this.release();
    };

    // Level meter (and the waveform): loudness every 100 ms.
    let read: () => number = () => 0;
    try {
      this.audio = new AudioContext();
      const analyser = this.audio.createAnalyser();
      analyser.fftSize = 512;
      this.audio.createMediaStreamSource(stream).connect(analyser);
      const buf = new Uint8Array(analyser.fftSize);
      read = () => {
        analyser.getByteTimeDomainData(buf);
        let sum = 0;
        for (const v of buf) sum += ((v - 128) / 128) ** 2;
        return Math.sqrt(sum / buf.length);
      };
    } catch {
      // No meter; recording still works.
    }

    this.recorder.start(250);
    this.startedAt = performance.now();
    this.active.set(true);
    this.seconds.set(0);
    this.timer = setInterval(() => {
      const rms = read();
      this.levels.push(rms);
      this.level.set(Math.min(1, rms * 4));
      const s = (performance.now() - this.startedAt) / 1000;
      this.seconds.set(s);
      if (s >= MAX_VOICE_SECONDS) this.onLimit?.();
    }, 100);
  }

  /** Stops and returns the clip (null if it was too short to keep). */
  async stop(): Promise<VoiceClip | null> {
    const recorder = this.recorder;
    const format = this.format;
    if (!recorder || !format || recorder.state === 'inactive') return null;
    const duration = Math.min(MAX_VOICE_SECONDS, (performance.now() - this.startedAt) / 1000);
    const stopped = new Promise<void>((resolve) => (recorder.onstop = () => resolve()));
    recorder.stop();
    await stopped;
    if (this.recorder !== recorder) return null;
    const blob = new Blob(this.chunks, { type: format.mimeType.split(';')[0] });
    const peaks = toPeaks(this.levels);
    this.release();
    if (duration < 0.7 || !blob.size) return null;
    return { blob, ext: format.ext, duration: Math.round(duration * 10) / 10, peaks };
  }

  cancel(): void {
    this.generation++;
    if (this.recorder && this.recorder.state !== 'inactive') {
      this.recorder.onstop = null;
      this.recorder.stop();
    }
    this.release();
  }

  private release(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
    this.stream?.getTracks().forEach((t) => t.stop());
    this.stream = null;
    void this.audio?.close().catch(() => undefined);
    this.audio = null;
    this.recorder = null;
    this.active.set(false);
    this.level.set(0);
  }
}
