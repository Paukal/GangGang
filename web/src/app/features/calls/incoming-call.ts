import { ChangeDetectionStrategy, Component, inject } from '@angular/core';
import { MatButtonModule } from '@angular/material/button';
import { MatIconModule } from '@angular/material/icon';
import { Avatar } from '../../shared/ui/avatar';
import { CallService } from './call.service';

/**
 * A call ringing for me. Private calls: full screen with Decline / Answer (and a ringtone).
 * Group calls in a channel: a banner with Join, without ringing.
 */
@Component({
  selector: 'app-incoming-call',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [Avatar, MatButtonModule, MatIconModule],
  template: `
    @if (calls.incoming(); as inc) {
      @if (!inc.channelName) {
        <section class="ring" role="alertdialog" aria-modal="true" aria-labelledby="ring-title">
          <div class="who">
            <app-avatar
              class="pulse"
              [path]="inc.caller.avatarPath"
              [url]="inc.caller.avatarUrl"
              [name]="inc.caller.name"
              [size]="120"
            />
            <h2 id="ring-title">{{ inc.caller.name }}</h2>
            <p>{{ inc.call.video ? 'Video call' : 'Voice call' }}…</p>
          </div>
          <div class="buttons">
            <span class="opt">
              <button
                mat-fab
                class="decline"
                type="button"
                (click)="calls.decline()"
                aria-label="Decline"
              >
                <mat-icon>call_end</mat-icon>
              </button>
              Decline
            </span>
            <span class="opt">
              <button
                mat-fab
                class="answer"
                type="button"
                (click)="calls.accept(inc.call)"
                aria-label="Answer"
              >
                <mat-icon>{{ inc.call.video ? 'videocam' : 'call' }}</mat-icon>
              </button>
              Answer
            </span>
          </div>
        </section>
      } @else {
        <section class="banner" role="status">
          <app-avatar
            [path]="inc.caller.avatarPath"
            [url]="inc.caller.avatarUrl"
            [name]="inc.caller.name"
            [size]="40"
          />
          <p>
            <strong>{{ inc.caller.short }}</strong>
            started a {{ inc.call.video ? 'video ' : '' }}call in {{ inc.channelName }}
          </p>
          <button
            mat-icon-button
            type="button"
            (click)="calls.dismissIncoming()"
            aria-label="Dismiss"
          >
            <mat-icon>close</mat-icon>
          </button>
          <button mat-flat-button class="join" type="button" (click)="calls.accept(inc.call)">
            <mat-icon>call</mat-icon>
            Join
          </button>
        </section>
      }
    }
  `,
  styles: `
    .ring {
      position: fixed;
      inset: 0;
      z-index: 1001;
      display: grid;
      grid-template-rows: minmax(0, 1fr) auto;
      padding: max(24px, env(safe-area-inset-top)) 24px max(40px, env(safe-area-inset-bottom));
      background: var(--mat-sys-surface-container-lowest);
      color: var(--mat-sys-on-surface);
      text-align: center;
    }
    .who {
      display: grid;
      place-content: center;
      justify-items: center;
      gap: 8px;
    }
    h2 {
      margin: 12px 0 0;
      font: var(--mat-sys-headline-small);
    }
    .who p {
      margin: 0;
      color: var(--mat-sys-on-surface-variant);
    }
    .pulse {
      border-radius: 50%;
      animation: pulse 1.6s ease-out infinite;
    }
    @keyframes pulse {
      0% {
        box-shadow: 0 0 0 0 color-mix(in srgb, var(--app-online) 55%, transparent);
      }
      100% {
        box-shadow: 0 0 0 28px transparent;
      }
    }
    @media (prefers-reduced-motion: reduce) {
      .pulse {
        animation: none;
      }
    }
    .buttons {
      display: flex;
      justify-content: space-around;
    }
    .opt {
      display: grid;
      justify-items: center;
      gap: 8px;
      font: var(--mat-sys-label-large);
    }
    .decline {
      background: var(--mat-sys-error);
      color: var(--mat-sys-on-error);
    }
    .answer {
      background: var(--app-online);
      color: var(--mat-sys-surface);
    }
    .banner {
      position: fixed;
      z-index: 1001;
      inset-inline: 8px;
      inset-block-start: max(8px, env(safe-area-inset-top));
      display: grid;
      grid-template-columns: auto minmax(0, 1fr) auto;
      align-items: center;
      gap: 4px 10px;
      padding: 10px 8px 10px 12px;
      border-radius: 20px;
      background: var(--mat-sys-surface-container-high);
      color: var(--mat-sys-on-surface);
      box-shadow: var(--mat-sys-level3);
    }
    .banner p {
      margin: 0;
      font: var(--mat-sys-body-medium);
    }
    .join {
      grid-column: 1 / -1;
      justify-self: end;
    }
  `,
})
export class IncomingCall {
  protected readonly calls = inject(CallService);
}
