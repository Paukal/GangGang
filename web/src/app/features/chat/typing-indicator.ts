import { ChangeDetectionStrategy, Component, computed, input } from '@angular/core';
import { Avatar } from '../../shared/ui/avatar';

export interface Typer {
  id: string;
  name: string;
  avatarPath: string | null;
  avatarUrl: string | null;
}

/** Small avatars of who is typing, next to three bouncing dots (like Messenger). */
@Component({
  selector: 'app-typing-indicator',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [Avatar],
  template: `
    <span class="typers">
      @for (t of typers(); track t.id) {
        <app-avatar [path]="t.avatarPath" [url]="t.avatarUrl" [name]="t.name" [size]="24" />
      }
    </span>
    <span class="dots" aria-hidden="true">
      <i></i>
      <i></i>
      <i></i>
    </span>
    <span class="visually-hidden">{{ label() }}</span>
  `,
  host: { 'aria-live': 'polite' },
  styles: `
    :host {
      display: flex;
      align-items: center;
      gap: 6px;
      margin-block: 8px 4px;
    }
    .typers {
      display: flex;
    }
    .typers app-avatar + app-avatar {
      margin-inline-start: -8px;
      box-shadow: 0 0 0 2px var(--mat-sys-surface);
    }
    .dots {
      display: inline-flex;
      gap: 4px;
      padding: 10px 12px;
      border-radius: 16px;
      background: var(--mat-sys-surface-container-high);
    }
    .dots i {
      inline-size: 7px;
      block-size: 7px;
      border-radius: 50%;
      background: var(--mat-sys-on-surface-variant);
      animation: bounce 1.2s infinite ease-in-out;
    }
    .dots i:nth-child(2) {
      animation-delay: 0.15s;
    }
    .dots i:nth-child(3) {
      animation-delay: 0.3s;
    }
    @keyframes bounce {
      0%,
      60%,
      100% {
        transform: translateY(0);
        opacity: 0.5;
      }
      30% {
        transform: translateY(-4px);
        opacity: 1;
      }
    }
    @media (prefers-reduced-motion: reduce) {
      .dots i {
        animation: none;
      }
    }
    .visually-hidden {
      position: absolute;
      inline-size: 1px;
      block-size: 1px;
      overflow: hidden;
      clip-path: inset(50%);
      white-space: nowrap;
    }
  `,
})
export class TypingIndicator {
  readonly typers = input<Typer[]>([]);
  protected readonly label = computed(() => {
    const n = this.typers().map((t) => t.name);
    return n.length === 1 ? `${n[0]} is typing` : `${n.join(' and ')} are typing`;
  });
}
