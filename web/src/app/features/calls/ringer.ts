/**
 * Ring tones made with Web Audio (no sound files): an incoming ring with vibration, and a
 * softer "ringing…" while you wait for someone to answer.
 */
export class Ringer {
  private ctx: AudioContext | null = null;
  private timer: ReturnType<typeof setInterval> | null = null;

  /** Two short rings every 3 s, and the phone vibrates (Android). */
  incoming(): void {
    this.loop(3000, () => {
      this.beep(0, 0.4, [523, 659], 0.18);
      this.beep(0.5, 0.4, [523, 659], 0.18);
      // Browsers only allow vibration after the person has tapped the page once.
      if (navigator.userActivation?.hasBeenActive) navigator.vibrate?.([400, 200, 400]);
    });
  }

  /** Classic ring-back: 1 s tone every 3 s, quiet. */
  outgoing(): void {
    this.loop(3000, () => this.beep(0, 1, [440, 480], 0.06));
  }

  stop(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
    if (navigator.userActivation?.hasBeenActive) navigator.vibrate?.(0);
    void this.ctx?.close().catch(() => undefined);
    this.ctx = null;
  }

  private loop(every: number, play: () => void): void {
    this.stop();
    try {
      this.ctx = new AudioContext();
      void this.ctx.resume().catch(() => undefined);
    } catch {
      this.ctx = null;
    }
    play();
    this.timer = setInterval(play, every);
  }

  private beep(at: number, length: number, freqs: number[], volume: number): void {
    const ctx = this.ctx;
    if (!ctx) return;
    const start = ctx.currentTime + at;
    const gain = ctx.createGain();
    gain.gain.setValueAtTime(0, start);
    gain.gain.linearRampToValueAtTime(volume, start + 0.03);
    gain.gain.setValueAtTime(volume, start + length - 0.05);
    gain.gain.linearRampToValueAtTime(0, start + length);
    gain.connect(ctx.destination);
    for (const f of freqs) {
      const osc = ctx.createOscillator();
      osc.frequency.value = f;
      osc.connect(gain);
      osc.start(start);
      osc.stop(start + length);
    }
  }
}
