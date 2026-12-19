import { ChangeDetectionStrategy, Component, computed, inject, signal } from '@angular/core';
import {
  MAT_DIALOG_DATA,
  MatDialog,
  MatDialogModule,
  MatDialogRef,
} from '@angular/material/dialog';
import { MatButtonModule } from '@angular/material/button';
import { MatIconModule } from '@angular/material/icon';
import { displayName } from '../../core/club.service';
import { Avatar } from '../../shared/ui/avatar';
import { confirmAction } from '../../shared/ui/confirm-dialog';
import type { MemberRow } from '../members/members.data';
import { ChatData, type ChannelOverview } from './chat.data';

export interface ForwardData {
  clubId: string;
  myId: string;
  isAdmin: boolean;
  /** The chat the message is in (not offered). */
  fromChannelId: string;
  /** The message disappears where it is now (private chat or temporary channel). */
  fromTemporary: boolean;
  members: MemberRow[];
}

export type ForwardTarget =
  { kind: 'channel'; id: string; name: string } | { kind: 'person'; userId: string; name: string };

interface Option {
  key: string;
  target: ForwardTarget;
  label: string;
  hint: string;
  /** Channels: icon; people: avatar. */
  icon: string | null;
  member: MemberRow | null;
  /** Sending here makes a disappearing message permanent. */
  permanent: boolean;
}

/** "Forward": pick a channel or a person; warns when a disappearing message would stay. */
@Component({
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [MatDialogModule, MatButtonModule, MatIconModule, Avatar],
  template: `
    <h2 mat-dialog-title>Forward to…</h2>
    <mat-dialog-content>
      <label class="search">
        <mat-icon aria-hidden="true">search</mat-icon>
        <input
          type="search"
          placeholder="Search channels and people"
          aria-label="Search channels and people"
          [value]="query()"
          (input)="query.set($any($event.target).value)"
        />
      </label>
      @if (!loaded()) {
        <p class="muted">Loading…</p>
      } @else if (!shown().length) {
        <p class="muted">Nothing found.</p>
      }
      <ul class="list">
        @for (o of shown(); track o.key) {
          <li>
            <button type="button" class="row" (click)="pick(o)">
              @if (o.member; as m) {
                <app-avatar
                  [path]="m.profile.avatar_path"
                  [url]="m.profile.avatar_url"
                  [name]="o.label"
                  [size]="36"
                />
              } @else {
                <span class="chan" aria-hidden="true">
                  <mat-icon>{{ o.icon }}</mat-icon>
                </span>
              }
              <span class="lines">
                <span class="label">{{ o.label }}</span>
                <span class="hint">{{ o.hint }}</span>
              </span>
              <mat-icon class="go" aria-hidden="true">send</mat-icon>
            </button>
          </li>
        }
      </ul>
    </mat-dialog-content>
    <mat-dialog-actions align="end">
      <button mat-button mat-dialog-close type="button">Cancel</button>
    </mat-dialog-actions>
  `,
  styles: `
    .search {
      display: flex;
      align-items: center;
      gap: 8px;
      padding: 0 12px;
      margin-block-end: 8px;
      border-radius: 20px;
      background: var(--mat-sys-surface-container-highest);
      color: var(--mat-sys-on-surface-variant);
    }
    .search input {
      flex: 1;
      min-inline-size: 0;
      block-size: 40px;
      border: none;
      outline: none;
      background: transparent;
      color: var(--mat-sys-on-surface);
      font: var(--mat-sys-body-large);
    }
    .list {
      margin: 0;
      padding: 0;
      list-style: none;
    }
    .row {
      display: flex;
      align-items: center;
      gap: 12px;
      inline-size: 100%;
      padding: 8px 4px;
      border: none;
      border-radius: 12px;
      background: none;
      color: inherit;
      text-align: start;
      cursor: pointer;
    }
    .row:hover,
    .row:focus-visible {
      background: var(--mat-sys-surface-container-high);
    }
    .chan {
      flex: none;
      display: grid;
      place-items: center;
      inline-size: 36px;
      block-size: 36px;
      border-radius: 50%;
      background: var(--mat-sys-secondary-container);
      color: var(--mat-sys-on-secondary-container);
    }
    .lines {
      flex: 1;
      min-inline-size: 0;
      display: grid;
    }
    .label {
      font: var(--mat-sys-body-large);
      overflow: hidden;
      text-overflow: ellipsis;
      white-space: nowrap;
    }
    .hint {
      font: var(--mat-sys-body-small);
      color: var(--mat-sys-on-surface-variant);
    }
    .go {
      flex: none;
      color: var(--mat-sys-primary);
    }
    .muted {
      color: var(--mat-sys-on-surface-variant);
    }
  `,
})
export class ForwardDialog {
  protected readonly data = inject<ForwardData>(MAT_DIALOG_DATA);
  private readonly ref = inject(MatDialogRef<ForwardDialog, ForwardTarget>);
  private readonly dialog = inject(MatDialog);
  private readonly chat = inject(ChatData);

  protected readonly query = signal('');
  protected readonly loaded = signal(false);
  private readonly channels = signal<ChannelOverview[]>([]);

  private readonly options = computed<Option[]>(() => {
    const d = this.data;
    const chans: Option[] = this.channels()
      .filter(
        (c) =>
          c.kind !== 'direct' &&
          !c.is_archived &&
          c.id !== d.fromChannelId &&
          (c.kind !== 'announcements' || d.isAdmin),
      )
      .map((c) => ({
        key: 'c' + c.id,
        target: { kind: 'channel', id: c.id, name: c.name } as ForwardTarget,
        label: c.name,
        hint: c.expires_at
          ? 'Temporary channel'
          : c.visibility === 'members'
            ? 'Private channel'
            : 'Channel',
        icon: c.visibility === 'members' ? 'lock' : c.kind === 'announcements' ? 'campaign' : 'tag',
        member: null,
        permanent: d.fromTemporary && !c.expires_at,
      }));
    // People: your private chat with them (opened if new). Not the chat you're forwarding from.
    const fromPeer = this.channels().find((c) => c.id === d.fromChannelId)?.peer_id ?? null;
    const people: Option[] = d.members
      .filter((m) => m.status === 'active' && m.user_id !== d.myId && m.user_id !== fromPeer)
      .map((m) => ({
        key: 'p' + m.user_id,
        target: {
          kind: 'person',
          userId: m.user_id,
          name: displayName(m.profile),
        } as ForwardTarget,
        label: displayName(m.profile),
        hint: 'Private chat',
        icon: null,
        member: m,
        permanent: false,
      }))
      .sort((a, b) => a.label.localeCompare(b.label));
    return [...chans, ...people];
  });

  protected readonly shown = computed(() => {
    const q = this.query().trim().toLowerCase();
    return q ? this.options().filter((o) => o.label.toLowerCase().includes(q)) : this.options();
  });

  constructor() {
    void this.chat
      .overview(this.data.clubId)
      .then((c) => this.channels.set(c))
      .catch(() => this.channels.set([]))
      .finally(() => this.loaded.set(true));
  }

  protected async pick(o: Option): Promise<void> {
    if (o.permanent) {
      const ok = await confirmAction(this.dialog, {
        title: 'This message will stay',
        message: `This message disappears where it is now. In ${o.label} it will no longer be temporary: everyone there can see it until someone deletes it.`,
        confirmLabel: 'Forward anyway',
      });
      if (!ok) return;
    }
    this.ref.close(o.target);
  }
}
