import { ChangeDetectionStrategy, Component, computed, inject, input } from '@angular/core';
import { ClubEmojiService } from './club-emoji.service';

/** Emoji text: ordinary emoji as text, club emoji (:name:) as their pictures. */
@Component({
  selector: 'app-emoji',
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    @for (p of parts(); track $index) {
      @if (p.url) {
        <img [src]="p.url" [alt]="p.text" [title]="p.text" draggable="false" />
      } @else {
        {{ p.text }}
      }
    }
  `,
  styles: `
    :host {
      display: inline-flex;
      align-items: center;
      justify-content: center;
      gap: 0.1em;
      line-height: 1;
    }
    img {
      inline-size: 1.25em;
      block-size: 1.25em;
      object-fit: contain;
    }
  `,
})
export class Emoji {
  private readonly clubEmoji = inject(ClubEmojiService);
  readonly value = input.required<string>();
  protected readonly parts = computed(() => this.clubEmoji.parts(this.value()));
}
