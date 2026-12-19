import {
  ChangeDetectionStrategy,
  Component,
  ElementRef,
  OnDestroy,
  inject,
  signal,
  viewChild,
} from '@angular/core';
import { MatButtonModule } from '@angular/material/button';
import { MatDialog, MatDialogModule, MatDialogRef } from '@angular/material/dialog';
import { MatIconModule } from '@angular/material/icon';
import { shrinkPhoto, type ShrunkPhoto } from './shrink-image';
import {
  MAX_VIDEO_SECONDS,
  posterFrom,
  recorderFormat,
  recorderOptions,
  type ShrunkVideo,
} from './shrink-video';

export type CameraResult = { photo: ShrunkPhoto } | { video: ShrunkVideo };

/**
 * Microphone for recording a clip, not for a call: call processing (echo cancellation, noise
 * suppression) makes voices sound muffled. Gain control stays on so quiet voices are heard.
 */
const VOICE: MediaTrackConstraints = {
  echoCancellation: false,
  noiseSuppression: false,
  autoGainControl: true,
  channelCount: { ideal: 1 },
  sampleRate: { ideal: 48000 },
};

/** How long the shutter must be held before it records instead of taking a photo. */
const HOLD_MS = 300;
const RING = 2 * Math.PI * 34;

/** In-app camera: tap the shutter for a photo, hold it for a video (stops at 5 s). */
@Component({
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [MatDialogModule, MatButtonModule, MatIconModule],
  template: `
    <video
      #preview
      class="preview"
      [class.mirror]="facing() === 'user'"
      autoplay
      playsinline
      [muted]="true"
    ></video>

    @if (problem(); as p) {
      <div class="problem">
        <mat-icon aria-hidden="true">no_photography</mat-icon>
        <p>{{ p }}</p>
      </div>
    }

    <button mat-icon-button class="close" (click)="ref.close()" aria-label="Close camera">
      <mat-icon>close</mat-icon>
    </button>

    <div class="controls">
      <p class="hint" aria-live="polite">
        @if (recording()) {
          Recording… let go to send
        } @else if (busy()) {
          One moment…
        } @else {
          Tap for a photo{{ canRecord ? ', hold for a video' : '' }}
        }
      </p>
      <div class="row">
        <span class="spacer"></span>
        <button
          type="button"
          class="shutter"
          [class.recording]="recording()"
          [disabled]="!ready() || busy()"
          (pointerdown)="press($event)"
          (pointerup)="release()"
          (pointerleave)="release()"
          (pointercancel)="release()"
          (contextmenu)="$event.preventDefault()"
          aria-label="Shutter: tap for a photo, hold for a video"
        >
          <svg viewBox="0 0 76 76" aria-hidden="true">
            <circle class="track" cx="38" cy="38" r="34" />
            <circle
              class="ring"
              cx="38"
              cy="38"
              r="34"
              [style.stroke-dasharray]="ring"
              [style.stroke-dashoffset]="ring * (1 - progress())"
            />
          </svg>
          <span class="dot"></span>
        </button>
        <button
          mat-icon-button
          class="flip"
          (click)="flip()"
          [disabled]="recording() || busy()"
          aria-label="Switch camera"
        >
          <mat-icon>flip_camera_android</mat-icon>
        </button>
      </div>
    </div>
  `,
  styles: `
    :host {
      position: relative;
      display: block;
      block-size: 100%;
      color-scheme: dark;
      background: var(--mat-sys-scrim);
      color: var(--mat-sys-on-surface);
      overflow: hidden;
      user-select: none;
      -webkit-user-select: none;
      -webkit-touch-callout: none;
    }
    .preview {
      position: absolute;
      inset: 0;
      inline-size: 100%;
      block-size: 100%;
      object-fit: cover;
    }
    .mirror {
      transform: scaleX(-1);
    }
    .problem {
      position: absolute;
      inset: 0;
      display: grid;
      place-content: center;
      justify-items: center;
      gap: 8px;
      padding: 32px;
      text-align: center;
    }
    .close {
      position: absolute;
      inset-block-start: max(8px, env(safe-area-inset-top));
      inset-inline-end: 8px;
      background: var(--mat-sys-surface-container);
    }
    .controls {
      position: absolute;
      inset-inline: 0;
      inset-block-end: 0;
      padding: 12px 16px max(20px, env(safe-area-inset-bottom));
    }
    .hint {
      margin: 0 0 12px;
      text-align: center;
      font: var(--mat-sys-label-large);
      text-shadow: 0 1px 3px var(--mat-sys-scrim);
    }
    .row {
      display: grid;
      grid-template-columns: 1fr auto 1fr;
      align-items: center;
    }
    .flip {
      justify-self: center;
      background: var(--mat-sys-surface-container);
    }
    .shutter {
      position: relative;
      inline-size: 76px;
      block-size: 76px;
      padding: 0;
      border: none;
      background: none;
      touch-action: none;
      cursor: pointer;
    }
    .shutter:disabled {
      opacity: 0.5;
    }
    svg {
      position: absolute;
      inset: 0;
      transform: rotate(-90deg);
    }
    circle {
      fill: none;
      stroke-width: 5;
    }
    .track {
      stroke: var(--mat-sys-on-surface);
    }
    .ring {
      stroke: var(--mat-sys-error);
    }
    .dot {
      position: absolute;
      inset: 11px;
      border-radius: 50%;
      background: var(--mat-sys-on-surface);
      transition:
        inset 0.15s,
        background-color 0.15s;
    }
    .recording .dot {
      inset: 22px;
      border-radius: 8px;
      background: var(--mat-sys-error);
    }
  `,
})
export class CameraDialog implements OnDestroy {
  protected readonly ref = inject<MatDialogRef<CameraDialog, CameraResult>>(MatDialogRef);
  private readonly preview = viewChild.required<ElementRef<HTMLVideoElement>>('preview');

  protected readonly ring = RING;
  protected readonly canRecord = !!recorderFormat();
  protected readonly facing = signal<'environment' | 'user'>('environment');
  protected readonly ready = signal(false);
  protected readonly busy = signal(false);
  protected readonly recording = signal(false);
  protected readonly progress = signal(0);
  protected readonly problem = signal<string | null>(null);

  private stream: MediaStream | null = null;
  private holdTimer: ReturnType<typeof setTimeout> | null = null;
  private pressed = false;
  private recorder: MediaRecorder | null = null;
  private recordStart = 0;
  private tick: ReturnType<typeof setInterval> | null = null;
  private closed = false;

  constructor() {
    void this.start();
  }

  ngOnDestroy(): void {
    this.closed = true;
    this.clearTimers();
    if (this.recorder?.state === 'recording') this.recorder.stop();
    this.stopStream();
  }

  private async start(): Promise<void> {
    this.ready.set(false);
    this.problem.set(null);
    this.stopStream();
    if (!navigator.mediaDevices?.getUserMedia) {
      this.problem.set("This phone or browser doesn't allow the camera here.");
      return;
    }
    const video = { facingMode: this.facing(), width: { ideal: 1280 }, height: { ideal: 720 } };
    try {
      try {
        this.stream = await navigator.mediaDevices.getUserMedia({
          video,
          audio: this.canRecord ? VOICE : false,
        });
      } catch (e) {
        // Microphone refused: photos and silent videos still work.
        if ((e as DOMException).name !== 'NotAllowedError' || !this.canRecord) throw e;
        this.stream = await navigator.mediaDevices.getUserMedia({ video, audio: false });
      }
      if (this.closed) return this.stopStream();
      const el = this.preview().nativeElement;
      // Never play the microphone back through the speaker (the attribute alone isn't enough).
      el.muted = true;
      el.defaultMuted = true;
      el.volume = 0;
      el.srcObject = this.stream;
      await el.play().catch(() => undefined);
      this.ready.set(true);
    } catch (e) {
      const name = (e as DOMException).name;
      this.problem.set(
        name === 'NotAllowedError'
          ? 'Camera access is blocked. Allow the camera for GangGang in your phone or browser settings.'
          : name === 'NotFoundError'
            ? 'No camera found.'
            : "The camera couldn't start.",
      );
    }
  }

  protected flip(): void {
    this.facing.update((f) => (f === 'user' ? 'environment' : 'user'));
    void this.start();
  }

  protected press(e: PointerEvent): void {
    if (!this.ready() || this.busy()) return;
    (e.target as HTMLElement).setPointerCapture?.(e.pointerId);
    this.pressed = true;
    if (this.canRecord) this.holdTimer = setTimeout(() => this.startRecording(), HOLD_MS);
  }

  protected release(): void {
    if (!this.pressed) return;
    this.pressed = false;
    if (this.recording()) {
      this.stopRecording();
      return;
    }
    if (this.holdTimer) {
      clearTimeout(this.holdTimer);
      this.holdTimer = null;
    }
    void this.takePhoto();
  }

  private async takePhoto(): Promise<void> {
    const el = this.preview().nativeElement;
    if (!el.videoWidth) return;
    this.busy.set(true);
    try {
      const canvas = document.createElement('canvas');
      canvas.width = el.videoWidth;
      canvas.height = el.videoHeight;
      canvas.getContext('2d')?.drawImage(el, 0, 0);
      const blob = await new Promise<Blob | null>((r) => canvas.toBlob(r, 'image/jpeg', 0.92));
      if (!blob) throw new Error('No photo');
      const photo = await shrinkPhoto(new File([blob], 'camera.jpg', { type: 'image/jpeg' }));
      this.ref.close({ photo });
    } catch {
      this.problem.set("Couldn't take the photo. Try again.");
      this.busy.set(false);
    }
  }

  private startRecording(): void {
    this.holdTimer = null;
    const fmt = recorderFormat();
    const el = this.preview().nativeElement;
    if (!fmt || !this.stream || !this.pressed) return;
    const poster = posterFrom(el);
    const width = el.videoWidth;
    const height = el.videoHeight;
    const chunks: Blob[] = [];
    const recorder = new MediaRecorder(this.stream, recorderOptions(fmt.mimeType));
    recorder.ondataavailable = (e) => e.data.size && chunks.push(e.data);
    recorder.onstop = () => {
      this.clearTimers();
      this.recording.set(false);
      if (this.closed) return;
      const duration = Math.min(MAX_VIDEO_SECONDS, (performance.now() - this.recordStart) / 1000);
      const blob = new Blob(chunks, { type: fmt.mimeType.split(';')[0] });
      if (duration < 0.5 || !blob.size) {
        this.progress.set(0);
        return;
      }
      this.ref.close({
        video: {
          blob,
          width,
          height,
          ext: fmt.ext,
          duration: Math.round(duration * 10) / 10,
          poster,
        },
      });
    };
    this.recorder = recorder;
    this.recordStart = performance.now();
    recorder.start(250);
    this.recording.set(true);
    navigator.vibrate?.(15);
    this.tick = setInterval(() => {
      const t = (performance.now() - this.recordStart) / 1000;
      this.progress.set(Math.min(1, t / MAX_VIDEO_SECONDS));
      if (t >= MAX_VIDEO_SECONDS) this.stopRecording();
    }, 50);
  }

  private stopRecording(): void {
    if (this.tick) {
      clearInterval(this.tick);
      this.tick = null;
    }
    if (this.recorder?.state === 'recording') this.recorder.stop();
  }

  private clearTimers(): void {
    if (this.holdTimer) clearTimeout(this.holdTimer);
    if (this.tick) clearInterval(this.tick);
    this.holdTimer = null;
    this.tick = null;
  }

  private stopStream(): void {
    this.stream?.getTracks().forEach((t) => t.stop());
    this.stream = null;
  }
}

/** Opens the camera full screen; resolves with the photo or video, or null if closed. */
export function openCamera(dialog: MatDialog): Promise<CameraResult | null> {
  const ref = dialog.open<CameraDialog, unknown, CameraResult>(CameraDialog, {
    maxWidth: '100vw',
    maxHeight: '100dvh',
    width: '100vw',
    height: '100dvh',
    panelClass: 'photo-viewer-panel',
    ariaLabel: 'Camera',
    autoFocus: false,
  });
  return new Promise((resolve) => ref.afterClosed().subscribe((r) => resolve(r ?? null)));
}
