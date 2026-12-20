import { Directive, inject, input } from '@angular/core';
import { MatDialog } from '@angular/material/dialog';
import { ClubService } from '../../core/club.service';
import { MembersData, type MemberRow } from '../members/members.data';
import { OutService } from './out.service';
import { openOutViewer } from './out-viewer.dialog';

/**
 * Put on someone's picture: when they have an "I'm out / I'm free" story, a tap opens it
 * (and stops the surrounding link). Without a story the tap does what it did before.
 */
@Directive({
  selector: '[appStoryTap]',
  host: { '(click)': 'onClick($event)' },
})
export class StoryTap {
  /** The person's member id. */
  readonly appStoryTap = input<string | null | undefined>(null);
  private readonly outs = inject(OutService);
  private readonly dialog = inject(MatDialog);
  private readonly club = inject(ClubService);
  private readonly membersData = inject(MembersData);

  protected onClick(e: Event): void {
    const id = this.appStoryTap();
    const story = id ? this.outs.byUser().get(id) : undefined;
    if (!story) return;
    e.preventDefault();
    e.stopPropagation();
    void this.open(story.id);
  }

  private async open(statusId: string): Promise<void> {
    const clubId = this.club.clubId();
    let members = new Map<string, MemberRow>();
    try {
      if (clubId)
        members = new Map(
          (await this.membersData.list(clubId, ['active', 'paused'])).map((m) => [m.user_id, m]),
        );
    } catch {
      // Names fall back to "Former member"; the story still opens.
    }
    const s = this.outs.active().find((x) => x.id === statusId);
    if (s) openOutViewer(this.dialog, { statuses: [s], index: 0, members });
  }
}
