import { ChangeDetectionStrategy, Component, computed, inject, input } from '@angular/core';
import { ClubEmojiService } from './club-emoji.service';

/** Running text with club emoji (:name:) shown as small pictures inside the line. */
@Component({
  selector: 'app-emoji-text',
  changeDetection: ChangeDetectionStrategy.OnPush,
  // One line: whitespace here would add spaces around the pictures.
  template: `
    <!-- prettier-ignore -->
    @for (p of parts(); track $index) {@if (p.url) {<img [src]="p.url" [alt]="p.text" [title]="p.text" draggable="false" />} @else {<ng-container>{{ p.text }}</ng-container>}}
  `,
  styles: `
    img {
      inline-size: 1.25em;
      block-size: 1.25em;
      object-fit: contain;
      vertical-align: -0.25em;
    }
  `,
})
export class EmojiText {
  private readonly clubEmoji = inject(ClubEmojiService);
  readonly value = input.required<string>();
  protected readonly parts = computed(() => this.clubEmoji.parts(this.value()));
}
