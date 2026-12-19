import {
  ChangeDetectionStrategy,
  Component,
  DestroyRef,
  Directive,
  ElementRef,
  computed,
  effect,
  inject,
  input,
  signal,
} from '@angular/core';
import { MatButtonModule } from '@angular/material/button';
import { MatIconModule } from '@angular/material/icon';
import { Avatar } from '../../shared/ui/avatar';
import { CallService, MAX_VIDEO_PEOPLE, type PeerView } from './call.service';

/** Plays a MediaStream in a <video> element. */
@Directive({ selector: 'video[appSrcObject]' })
export class SrcObject {
  readonly appSrcObject = input<MediaStream | null>(null);
  constructor() {
    const el = inject<ElementRef<HTMLVideoElement>>(ElementRef).nativeElement;
    effect(() => {
      const stream = this.appSrcObject();
      if (el.srcObject !== stream) el.srcObject = stream;
      if (stream) void el.play().catch(() => undefined);
    });
  }
}

/** Full-screen call: everyone's video (or picture), my preview, and the call buttons. */
@Component({
  selector: 'app-call-screen',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [Avatar, MatButtonModule, MatIconModule, SrcObject],
  template: `
    @if (calls.call()) {
      <section
        class="call"
        role="dialog"
        aria-modal="true"
        [attr.aria-label]="'Call: ' + calls.chatName()"
      >
        <header>
          <h2>{{ calls.chatName() }}</h2>
          <p class="status" aria-live="polite">{{ status() }}</p>
        </header>

        <div class="tiles" [attr.data-count]="tiles().length">
          @for (p of tiles(); track p.userId) {
            <div class="tile" [class.has-video]="showsVideo(p)">
              <!-- Plays the person's sound too, so it stays even when their camera is off. -->
              <video
                [appSrcObject]="p.stream"
                autoplay
                playsinline
                [attr.aria-label]="p.name + (showsVideo(p) ? ' video' : '')"
              ></video>
              @if (!showsVideo(p)) {
                <div class="who">
                  <app-avatar
                    [path]="p.avatarPath"
                    [url]="p.avatarUrl"
                    [name]="p.name"
                    [size]="tiles().length > 2 ? 72 : 112"
                  />
                </div>
              }
              <span class="name">
                @if (!p.mic) {
                  <mat-icon inline aria-label="Muted">mic_off</mat-icon>
                }
                {{ p.short }}
                @if (p.state !== 'connected') {
                  <span class="dim">
                    · {{ p.state === 'connecting' ? 'connecting…' : 'reconnecting…' }}
                  </span>
                }
              </span>
            </div>
          } @empty {
            <div class="tile waiting">
              <div class="who">
                <mat-icon aria-hidden="true">
                  {{ calls.phase() === 'outgoing' ? 'ring_volume' : 'group' }}
                </mat-icon>
              </div>
            </div>
          }
        </div>

        @if (calls.local(); as local) {
          @if (calls.camOn()) {
            <video
              class="me"
              [class.mirror]="calls.facing() === 'user'"
              [appSrcObject]="local"
              autoplay
              playsinline
              [muted]="true"
              aria-label="Your camera"
            ></video>
          }
        }

        @if (calls.videoBlocked()) {
          <p class="note">Voice only: video works with up to {{ maxVideo }} people.</p>
        }

        <div class="controls">
          <button
            mat-fab
            class="ctl"
            [class.off]="!calls.micOn()"
            type="button"
            (click)="calls.toggleMic()"
            [attr.aria-label]="calls.micOn() ? 'Mute' : 'Unmute'"
            [attr.aria-pressed]="!calls.micOn()"
          >
            <mat-icon>{{ calls.micOn() ? 'mic' : 'mic_off' }}</mat-icon>
          </button>
          <button
            mat-fab
            class="ctl"
            [class.off]="!calls.camOn()"
            type="button"
            (click)="calls.toggleCam()"
            [disabled]="calls.videoBlocked() && !calls.camOn()"
            [attr.aria-label]="calls.camOn() ? 'Turn camera off' : 'Turn camera on'"
            [attr.aria-pressed]="calls.camOn()"
          >
            <mat-icon>{{ calls.camOn() ? 'videocam' : 'videocam_off' }}</mat-icon>
          </button>
          @if (calls.camOn()) {
            <button
              mat-fab
              class="ctl"
              type="button"
              (click)="calls.flipCam()"
              aria-label="Switch camera"
            >
              <mat-icon>cameraswitch</mat-icon>
            </button>
          }
          <button mat-fab class="end" type="button" (click)="calls.hangUp()" aria-label="Hang up">
            <mat-icon>call_end</mat-icon>
          </button>
        </div>
      </section>
    }
  `,
  styles: `
    .call {
      position: fixed;
      inset: 0;
      z-index: 1000;
      display: grid;
      grid-template-rows: auto minmax(0, 1fr) auto;
      gap: 12px;
      padding: max(16px, env(safe-area-inset-top)) 12px max(20px, env(safe-area-inset-bottom));
      background: var(--mat-sys-surface-container-lowest);
      color: var(--mat-sys-on-surface);
    }
    header {
      text-align: center;
    }
    h2 {
      margin: 0;
      font: var(--mat-sys-title-large);
      overflow: hidden;
      text-overflow: ellipsis;
      white-space: nowrap;
    }
    .status {
      margin: 4px 0 0;
      color: var(--mat-sys-on-surface-variant);
      font: var(--mat-sys-body-medium);
      font-variant-numeric: tabular-nums;
    }
    .tiles {
      display: grid;
      gap: 8px;
      min-block-size: 0;
      grid-template-columns: minmax(0, 1fr);
      grid-auto-rows: minmax(0, 1fr);
    }
    .tiles[data-count='3'],
    .tiles[data-count='4'] {
      grid-template-columns: repeat(2, minmax(0, 1fr));
    }
    .tiles[data-count='5'],
    .tiles[data-count='6'],
    .tiles[data-count='7'] {
      grid-template-columns: repeat(2, minmax(0, 1fr));
      grid-auto-rows: minmax(0, 1fr);
    }
    .tile {
      position: relative;
      overflow: hidden;
      border-radius: 20px;
      background: var(--mat-sys-surface-container-high);
      min-block-size: 0;
    }
    .tile video {
      position: absolute;
      inset: 0;
      inline-size: 100%;
      block-size: 100%;
      object-fit: cover;
      opacity: 0;
    }
    .tile.has-video video {
      opacity: 1;
    }
    .who {
      position: absolute;
      inset: 0;
      display: grid;
      place-items: center;
    }
    .waiting mat-icon {
      inline-size: 64px;
      block-size: 64px;
      font-size: 64px;
      color: var(--mat-sys-on-surface-variant);
    }
    .name {
      position: absolute;
      inset-inline-start: 10px;
      inset-block-end: 10px;
      display: inline-flex;
      align-items: center;
      gap: 4px;
      max-inline-size: calc(100% - 20px);
      padding: 2px 10px;
      border-radius: 12px;
      background: color-mix(in srgb, var(--mat-sys-surface) 75%, transparent);
      font: var(--mat-sys-label-large);
      overflow: hidden;
      white-space: nowrap;
      text-overflow: ellipsis;
    }
    .dim {
      color: var(--mat-sys-on-surface-variant);
    }
    .me {
      position: fixed;
      inset-inline-end: 16px;
      inset-block-start: max(80px, calc(env(safe-area-inset-top) + 72px));
      inline-size: 96px;
      block-size: 128px;
      object-fit: cover;
      border-radius: 14px;
      border: 2px solid var(--mat-sys-surface);
      box-shadow: var(--mat-sys-level3);
      background: var(--mat-sys-surface-container-high);
    }
    .mirror {
      transform: scaleX(-1);
    }
    .note {
      margin: 0;
      text-align: center;
      color: var(--mat-sys-on-surface-variant);
      font: var(--mat-sys-body-small);
    }
    .controls {
      display: flex;
      justify-content: center;
      gap: 16px;
    }
    .ctl {
      --mdc-fab-container-color: var(--mat-sys-surface-container-highest);
      --mat-fab-foreground-color: var(--mat-sys-on-surface);
      background: var(--mat-sys-surface-container-highest);
      color: var(--mat-sys-on-surface);
    }
    .ctl.off {
      background: var(--mat-sys-on-surface);
      color: var(--mat-sys-surface);
    }
    .end {
      background: var(--mat-sys-error);
      color: var(--mat-sys-on-error);
    }
  `,
})
export class CallScreen {
  protected readonly calls = inject(CallService);
  protected readonly maxVideo = MAX_VIDEO_PEOPLE;
  private readonly now = signal(Date.now());

  protected readonly tiles = computed(() => this.calls.peers());
  protected readonly status = computed(() => {
    const phase = this.calls.phase();
    if (phase === 'outgoing') return 'Ringing…';
    if (phase === 'connecting') return 'Connecting…';
    const at = this.calls.connectedAt();
    if (!at) return this.tiles().length ? 'Connecting…' : 'Waiting for others to join…';
    const s = Math.max(0, Math.floor((this.now() - at) / 1000));
    const m = Math.floor(s / 60);
    const h = Math.floor(m / 60);
    const mm = String(m % 60).padStart(h ? 2 : 1, '0');
    return `${h ? h + ':' : ''}${mm}:${String(s % 60).padStart(2, '0')}`;
  });

  constructor() {
    let timer: ReturnType<typeof setInterval> | null = null;
    effect(() => {
      const inCall = !!this.calls.call();
      if (inCall && !timer) timer = setInterval(() => this.now.set(Date.now()), 1000);
      if (!inCall && timer) {
        clearInterval(timer);
        timer = null;
      }
    });
    inject(DestroyRef).onDestroy(() => timer && clearInterval(timer));
  }

  protected showsVideo(p: PeerView): boolean {
    return p.cam && !!p.stream?.getVideoTracks().some((t) => t.readyState === 'live' && !t.muted);
  }
}
