import { ChangeDetectionStrategy, Component, input, output } from '@angular/core';
import { Avatar } from '../../shared/ui/avatar';
import type { Person } from './people';

/** "@" suggestions above the message box: people in the channel matching what you type. */
@Component({
  selector: 'app-mention-picker',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [Avatar],
  template: `
    <ul role="listbox" aria-label="Mention someone">
      @for (p of people(); track p.id; let first = $first) {
        <li role="option" [attr.aria-selected]="first">
          <!-- mousedown keeps the focus (and caret) in the message box -->
          <button
            type="button"
            [class.first]="first"
            (mousedown)="$event.preventDefault()"
            (click)="pick.emit(p)"
          >
            <app-avatar
              [path]="p.avatarPath"
              [url]="p.avatarUrl"
              [name]="p.name"
              [size]="28"
              [presenceOf]="p.id"
            />
            <span>{{ p.name }}</span>
          </button>
        </li>
      }
    </ul>
  `,
  styles: `
    :host {
      position: absolute;
      inset-inline: 0;
      inset-block-end: 100%;
      z-index: 2;
      margin-block-end: 4px;
      animation: gg-rise 160ms ease-out both;
    }
    @media (prefers-reduced-motion: reduce) {
      :host {
        animation: none;
      }
    }
    ul {
      list-style: none;
      margin: 0;
      padding: 4px;
      max-block-size: 240px;
      overflow-y: auto;
      border-radius: 12px;
      background: var(--mat-sys-surface-container-high);
      box-shadow: var(--mat-sys-level2);
    }
    button {
      display: flex;
      align-items: center;
      gap: 10px;
      inline-size: 100%;
      min-block-size: 44px;
      padding: 4px 8px;
      border: 0;
      border-radius: 8px;
      background: none;
      color: var(--mat-sys-on-surface);
      font: var(--mat-sys-body-large);
      text-align: start;
      cursor: pointer;
    }
    button:hover,
    button.first {
      background: var(--mat-sys-surface-container-highest);
    }
  `,
})
export class MentionPicker {
  readonly people = input.required<Person[]>();
  readonly pick = output<Person>();
}
