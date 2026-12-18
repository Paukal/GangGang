import {
  ChangeDetectionStrategy,
  Component,
  DestroyRef,
  ElementRef,
  Injector,
  afterNextRender,
  computed,
  effect,
  inject,
  input,
  signal,
  untracked,
  viewChild,
} from '@angular/core';
import { NgTemplateOutlet } from '@angular/common';
import { NonNullableFormBuilder, ReactiveFormsModule } from '@angular/forms';
import { RouterLink } from '@angular/router';
import { Subject, debounceTime } from 'rxjs';
import { Clipboard } from '@angular/cdk/clipboard';
import { MatBottomSheet } from '@angular/material/bottom-sheet';
import { MatButtonModule } from '@angular/material/button';
import { MatDialog } from '@angular/material/dialog';
import { MatIconModule } from '@angular/material/icon';
import { MatMenuModule } from '@angular/material/menu';
import { MatProgressSpinnerModule } from '@angular/material/progress-spinner';
import { MatTooltipModule } from '@angular/material/tooltip';
import { AuthService } from '../../core/auth.service';
import { ClubService, displayName } from '../../core/club.service';
import { NotifyService } from '../../core/notify.service';
import { formatClubInstant, formatDate, localDate } from '../../shared/time/club-time';
import { Avatar } from '../../shared/ui/avatar';
import { confirmAction } from '../../shared/ui/confirm-dialog';
import { PageState } from '../../shared/ui/page-state';
import { MembersData, type MemberRow } from '../members/members.data';
import { PollCard } from '../polls/poll-card';
import { openPollCreate } from '../polls/poll-create.dialog';
import { openPollView } from '../polls/poll-view.dialog';
import { PollsData, isPollOpen, type Poll } from '../polls/polls.data';
import { ChatData, PAGE_SIZE, type Channel, type Message, type Reaction } from './chat.data';
import {
  MessageActionsSheet,
  type MessageAction,
  type MessageActionsData,
} from './message-actions.sheet';
import { ChatService } from './chat.service';

/** A message plus local send state (optimistic sends). */
type Row = Message & { pending?: boolean; failed?: boolean };

interface Chip {
  emoji: string;
  count: number;
  mine: boolean;
  names: string;
}

interface Item {
  type: 'day' | 'message';
  key: string;
  label?: string;
  msg?: Row;
  /** Same sender as the previous message within 5 minutes: compact layout. */
  grouped?: boolean;
}

@Component({
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [
    NgTemplateOutlet,
    ReactiveFormsModule,
    RouterLink,
    MatButtonModule,
    MatIconModule,
    MatMenuModule,
    MatProgressSpinnerModule,
    MatTooltipModule,
    Avatar,
    PageState,
    PollCard,
  ],
  template: `
    @if (notFound()) {
      <app-page-state kind="empty" icon="forum" title="Channel not found">
        <a mat-button routerLink="/chat">All channels</a>
      </app-page-state>
    } @else if (loadError()) {
      <app-page-state kind="error" title="Couldn't load messages" (retry)="reload()" />
    } @else if (channel(); as c) {
      <header class="head">
        <a mat-icon-button routerLink="/chat" aria-label="All channels">
          <mat-icon>arrow_back</mat-icon>
        </a>
        <div class="title">
          <h1>
            <mat-icon aria-hidden="true">
              {{ c.kind === 'announcements' ? 'campaign' : 'tag' }}
            </mat-icon>
            {{ c.name }}
          </h1>
          @if (c.description) {
            <p class="muted">{{ c.description }}</p>
          }
        </div>
        @if (!connected()) {
          <mat-icon class="offline" aria-label="Reconnecting" title="Reconnecting…">
            cloud_off
          </mat-icon>
        }
        <button
          mat-icon-button
          type="button"
          (click)="toggleMute()"
          [attr.aria-label]="muted() ? 'Unmute channel' : 'Mute channel'"
          [attr.aria-pressed]="muted()"
        >
          <mat-icon>{{ muted() ? 'notifications_off' : 'notifications' }}</mat-icon>
        </button>
        @if (club.isAdmin() && c.slug !== 'general' && c.slug !== 'announcements') {
          <button
            mat-icon-button
            type="button"
            [matMenuTriggerFor]="admin"
            aria-label="Channel settings"
          >
            <mat-icon>more_vert</mat-icon>
          </button>
          <mat-menu #admin="matMenu">
            <button mat-menu-item type="button" (click)="toggleArchive()">
              <mat-icon>{{ c.is_archived ? 'unarchive' : 'archive' }}</mat-icon>
              {{ c.is_archived ? 'Unarchive channel' : 'Archive channel' }}
            </button>
          </mat-menu>
        }
      </header>

      <div class="scroller" #scroller (scroll)="onScroll()">
        @if (hasOlder()) {
          <div class="older">
            <button mat-button type="button" (click)="loadOlder()" [disabled]="loadingOlder()">
              {{ loadingOlder() ? 'Loading…' : 'Load older messages' }}
            </button>
          </div>
        }
        @if (!items().length && loaded()) {
          <p class="empty muted">No messages yet. Say hello!</p>
        }
        @for (it of items(); track it.key) {
          @if (it.type === 'day') {
            <div class="day" role="separator">
              <span>{{ it.label }}</span>
            </div>
          } @else {
            @let m = it.msg!;
            @if (m.kind === 'system') {
              <div
                class="system"
                (contextmenu)="onContextMenu($event, m)"
                (pointerdown)="pressStart($event, m)"
                (pointerup)="pressEnd()"
                (pointercancel)="pressEnd()"
                (pointermove)="pressMove($event)"
              >
                <mat-icon aria-hidden="true">info</mat-icon>
                <span>
                  {{ m.body }}
                  @if (linkOf(m); as url) {
                    <a [routerLink]="url">Open</a>
                  }
                  @if (pollOf(m); as pollId) {
                    <button type="button" class="link" (click)="viewPoll(pollId)">View poll</button>
                  }
                </span>
                <time class="muted">{{ time(m.created_at) }}</time>
              </div>
              @if (chips().get(m.id); as list) {
                <ng-container
                  *ngTemplateOutlet="chipRow; context: { $implicit: list, m: m, system: true }"
                />
              }
            } @else {
              <div class="msg" [class.mine]="m.sender_id === myId()" [class.grouped]="it.grouped">
                <span class="avatar">
                  @if (!it.grouped && m.sender_id !== myId()) {
                    <a
                      class="who"
                      [routerLink]="['/members', m.sender_id]"
                      [attr.aria-label]="'Profile of ' + senderName(m)"
                    >
                      <app-avatar
                        [path]="sender(m)?.profile?.avatar_path ?? null"
                        [url]="sender(m)?.profile?.avatar_url ?? null"
                        [name]="senderName(m)"
                        [size]="32"
                      />
                    </a>
                  }
                </span>
                <div class="body">
                  <div
                    class="bubble"
                    [class.deleted]="m.deleted_at"
                    [class.failed]="m.failed"
                    (contextmenu)="onContextMenu($event, m)"
                    (pointerdown)="pressStart($event, m)"
                    (pointerup)="pressEnd()"
                    (pointercancel)="pressEnd()"
                    (pointermove)="pressMove($event)"
                  >
                    @if (!it.grouped && m.sender_id !== myId()) {
                      <a class="sender" [routerLink]="['/members', m.sender_id]">
                        {{ senderName(m) }}
                      </a>
                    }
                    @if (m.deleted_at) {
                      <span class="muted"><em>Message deleted</em></span>
                    } @else {
                      <span class="text">{{ m.body }}</span>
                    }
                    <span class="meta">
                      @if (m.edited_at && !m.deleted_at) {
                        <span>edited ·</span>
                      }
                      @if (m.pending) {
                        <mat-icon inline aria-label="Sending">schedule</mat-icon>
                      } @else if (m.failed) {
                        <button type="button" class="retry" (click)="retry(m)">
                          Not sent · Retry
                        </button>
                      } @else {
                        <time>{{ time(m.created_at) }}</time>
                      }
                    </span>
                  </div>
                  @if (chips().get(m.id); as list) {
                    <ng-container *ngTemplateOutlet="chipRow; context: { $implicit: list, m: m }" />
                  }
                </div>
                @if (!m.deleted_at && !m.pending && !m.failed) {
                  <button
                    mat-icon-button
                    type="button"
                    class="more"
                    aria-label="React or more actions"
                    (click)="openActions(m)"
                  >
                    <mat-icon>add_reaction</mat-icon>
                  </button>
                }
              </div>
            }
          }
        }
      </div>

      <ng-template #chipRow let-list let-m="m" let-system="system">
        <div
          class="reactions"
          [class.mine]="m.sender_id === myId() && !system"
          [class.system-r]="system"
        >
          @for (c of list; track c.emoji) {
            <button
              type="button"
              class="chip"
              [class.on]="c.mine"
              [attr.aria-pressed]="c.mine"
              [attr.aria-label]="c.emoji + ' ' + c.count + ': ' + c.names"
              [matTooltip]="c.names"
              (click)="toggleReaction(m, c.emoji)"
            >
              <span class="e">{{ c.emoji }}</span>
              @if (c.count > 1) {
                <span class="n">{{ c.count }}</span>
              }
            </button>
          }
        </div>
      </ng-template>

      @if (newBelow()) {
        <button class="jump" mat-flat-button type="button" (click)="scrollToBottom(true)">
          <mat-icon>arrow_downward</mat-icon>
          New messages
        </button>
      }

      @if (openPolls().length) {
        <section class="polls" aria-label="Open polls">
          <button
            type="button"
            class="polls-head"
            (click)="pollsExpanded.set(!showPolls())"
            [attr.aria-expanded]="showPolls()"
          >
            <mat-icon aria-hidden="true">ballot</mat-icon>
            <span class="grow">
              @if (showPolls()) {
                {{ openPolls().length === 1 ? 'Open poll' : openPolls().length + ' open polls' }}
              } @else {
                {{
                  openPolls().length === 1
                    ? openPolls()[0].question
                    : openPolls().length + ' open polls'
                }}
              }
            </span>
            <mat-icon aria-hidden="true">
              {{ showPolls() ? 'expand_more' : 'expand_less' }}
            </mat-icon>
          </button>
          @if (showPolls()) {
            <div class="polls-body">
              @for (p of openPolls(); track p.id) {
                <app-poll-card
                  [poll]="p"
                  [members]="members()"
                  [myId]="myId()"
                  [now]="now()"
                  (changed)="loadPolls()"
                />
              }
            </div>
          }
        </section>
      }

      @if (c.is_archived) {
        <p class="note muted">This channel is archived.</p>
      } @else if (canPost()) {
        <form class="composer" [formGroup]="form" (ngSubmit)="submit()">
          @if (editing(); as e) {
            <div class="editing">
              <mat-icon inline>edit</mat-icon>
              Editing message
              <button mat-button type="button" (click)="cancelEdit()">Cancel</button>
            </div>
          }
          <button
            mat-icon-button
            type="button"
            class="poll-btn"
            (click)="newPoll()"
            [disabled]="!!editing()"
            aria-label="New poll"
          >
            <mat-icon>ballot</mat-icon>
          </button>
          <textarea
            #box
            formControlName="body"
            rows="1"
            maxlength="4000"
            [attr.aria-label]="'Message ' + c.name"
            [placeholder]="'Message ' + c.name"
            (keydown.enter)="onEnter($event)"
            (input)="autosize()"
          ></textarea>
          <button
            mat-icon-button
            type="submit"
            [disabled]="!form.controls.body.value.trim()"
            [attr.aria-label]="editing() ? 'Save' : 'Send'"
          >
            <mat-icon>{{ editing() ? 'check' : 'send' }}</mat-icon>
          </button>
        </form>
      } @else {
        <p class="note muted">Only admins post announcements.</p>
      }
    } @else {
      <app-page-state kind="loading" />
    }
  `,
  styles: `
    :host {
      display: flex;
      flex-direction: column;
      block-size: calc(100dvh - var(--app-chrome-block-size, 160px));
      min-block-size: 320px;
      position: relative;
    }
    .head {
      display: flex;
      align-items: center;
      gap: 4px;
      padding-block-end: 8px;
      border-block-end: 1px solid var(--mat-sys-outline-variant);
    }
    .title {
      flex: 1;
      min-inline-size: 0;
    }
    .title h1 {
      display: flex;
      align-items: center;
      gap: 6px;
      margin: 0;
      font: var(--mat-sys-title-large);
    }
    .title p {
      margin: 0;
      font: var(--mat-sys-body-small);
      overflow: hidden;
      text-overflow: ellipsis;
      white-space: nowrap;
    }
    .offline {
      color: var(--mat-sys-error);
    }
    .scroller {
      flex: 1;
      overflow-y: auto;
      overscroll-behavior: contain;
      padding-block: 8px;
      display: flex;
      flex-direction: column;
      gap: 2px;
    }
    .older,
    .empty {
      text-align: center;
    }
    .day {
      display: flex;
      justify-content: center;
      margin: 12px 0 4px;
    }
    .day span {
      padding: 2px 10px;
      border-radius: 10px;
      font: var(--mat-sys-label-small);
      background: var(--mat-sys-surface-container-high);
      color: var(--mat-sys-on-surface-variant);
    }
    .system {
      display: flex;
      align-items: center;
      gap: 8px;
      margin: 6px auto;
      max-inline-size: 90%;
      padding: 6px 12px;
      border-radius: 12px;
      background: var(--mat-sys-tertiary-container);
      color: var(--mat-sys-on-tertiary-container);
      font: var(--mat-sys-body-small);
    }
    .system mat-icon {
      font-size: 18px;
      inline-size: 18px;
      block-size: 18px;
      flex: none;
    }
    .system a {
      color: inherit;
      font-weight: 600;
    }
    .system time {
      flex: none;
      color: inherit;
      opacity: 0.7;
    }
    .msg {
      display: flex;
      align-items: flex-end;
      gap: 8px;
      margin-block-start: 8px;
    }
    .msg.grouped {
      margin-block-start: 0;
    }
    .msg.mine {
      flex-direction: row-reverse;
    }
    .avatar {
      inline-size: 32px;
      flex: none;
    }
    .mine .avatar {
      display: none;
    }
    .body {
      display: grid;
      justify-items: start;
      min-inline-size: 0;
      max-inline-size: min(75%, 560px);
    }
    .mine .body {
      justify-items: end;
    }
    .bubble {
      display: grid;
      gap: 2px;
      max-inline-size: 100%;
      -webkit-touch-callout: none;
      padding: 8px 12px;
      border-radius: 16px;
      background: var(--mat-sys-surface-container-high);
      color: var(--mat-sys-on-surface);
    }
    .mine .bubble {
      background: var(--mat-sys-primary-container);
      color: var(--mat-sys-on-primary-container);
    }
    .bubble.failed {
      outline: 1px solid var(--mat-sys-error);
    }
    .sender {
      font: var(--mat-sys-label-medium);
      color: var(--mat-sys-primary);
      text-decoration: none;
      justify-self: start;
    }
    .sender:hover {
      text-decoration: underline;
    }
    .who {
      display: block;
      border-radius: 50%;
    }
    .text {
      white-space: pre-wrap;
      overflow-wrap: anywhere;
    }
    .meta {
      justify-self: end;
      display: flex;
      align-items: center;
      gap: 4px;
      font: var(--mat-sys-label-small);
      opacity: 0.7;
    }
    .retry {
      border: none;
      background: none;
      padding: 0;
      font: inherit;
      color: var(--mat-sys-error);
      cursor: pointer;
    }
    .reactions {
      display: flex;
      flex-wrap: wrap;
      gap: 4px;
      margin-block: -4px 2px;
      padding-inline: 8px;
      position: relative;
    }
    .reactions.system-r {
      justify-content: center;
      margin-block: 2px 4px;
    }
    .chip {
      display: inline-flex;
      align-items: center;
      gap: 2px;
      min-block-size: 26px;
      padding: 0 7px;
      border: 1px solid var(--mat-sys-outline-variant);
      border-radius: 13px;
      background: var(--mat-sys-surface-container);
      color: var(--mat-sys-on-surface);
      font: var(--mat-sys-label-medium);
      cursor: pointer;
    }
    .chip .e {
      font-size: 15px;
      line-height: 1;
    }
    .chip.on {
      border-color: var(--mat-sys-primary);
      background: var(--mat-sys-primary-container);
      color: var(--mat-sys-on-primary-container);
    }
    .system {
      -webkit-touch-callout: none;
    }
    .more {
      opacity: 0;
    }
    .msg:hover .more,
    .more:focus-visible,
    .more[aria-expanded='true'] {
      opacity: 1;
    }
    /* Touch screens: long-press a message instead of a button on every row. */
    @media (hover: none) {
      .more {
        display: none;
      }
    }
    .jump {
      position: absolute;
      inset-inline-start: 50%;
      inset-block-end: 72px;
      transform: translateX(-50%);
    }
    .composer {
      display: grid;
      grid-template-columns: auto minmax(0, 1fr) auto;
      align-items: end;
      gap: 4px;
      padding-block-start: 8px;
      border-block-start: 1px solid var(--mat-sys-outline-variant);
    }
    .editing {
      grid-column: 1 / -1;
      display: flex;
      align-items: center;
      gap: 6px;
      font: var(--mat-sys-label-medium);
      color: var(--mat-sys-primary);
    }
    textarea {
      resize: none;
      max-block-size: 160px;
      padding: 10px 14px;
      border-radius: 20px;
      border: 1px solid var(--mat-sys-outline);
      background: var(--mat-sys-surface);
      color: var(--mat-sys-on-surface);
      font: var(--mat-sys-body-large);
    }
    textarea:focus {
      outline: 2px solid var(--mat-sys-primary);
      outline-offset: -1px;
    }
    .system .link {
      padding: 0;
      border: 0;
      background: none;
      color: inherit;
      font: inherit;
      text-decoration: underline;
      cursor: pointer;
    }
    .polls {
      border-block-start: 1px solid var(--mat-sys-outline-variant);
      padding-block-start: 4px;
    }
    .polls-head {
      display: flex;
      align-items: center;
      gap: 8px;
      inline-size: 100%;
      padding: 8px 4px;
      border: 0;
      background: none;
      color: var(--mat-sys-on-surface);
      font: var(--mat-sys-title-small);
      text-align: start;
      cursor: pointer;
    }
    .polls-head mat-icon:first-child {
      color: var(--mat-sys-primary);
    }
    .polls-head .grow {
      flex: 1;
      min-inline-size: 0;
      overflow: hidden;
      text-overflow: ellipsis;
      white-space: nowrap;
    }
    .polls-body {
      display: grid;
      gap: 16px;
      max-block-size: 40dvh;
      overflow-y: auto;
      overscroll-behavior: contain;
      padding: 4px 4px 12px;
    }
    .polls-body app-poll-card + app-poll-card {
      padding-block-start: 16px;
      border-block-start: 1px solid var(--mat-sys-outline-variant);
    }
    .note {
      text-align: center;
      padding-block-start: 8px;
      border-block-start: 1px solid var(--mat-sys-outline-variant);
    }
  `,
})
export class ChannelPage {
  private readonly data = inject(ChatData);
  private readonly chat = inject(ChatService);
  private readonly membersData = inject(MembersData);
  private readonly auth = inject(AuthService);
  private readonly notify = inject(NotifyService);
  private readonly dialog = inject(MatDialog);
  private readonly sheet = inject(MatBottomSheet);
  private readonly clipboard = inject(Clipboard);
  private readonly destroyRef = inject(DestroyRef);
  private readonly injector = inject(Injector);
  protected readonly club = inject(ClubService);

  readonly slug = input.required<string>();

  private readonly scroller = viewChild<ElementRef<HTMLElement>>('scroller');
  private readonly box = viewChild<ElementRef<HTMLTextAreaElement>>('box');

  protected readonly channel = signal<Channel | null>(null);
  protected readonly messages = signal<Row[]>([]);
  protected readonly members = signal<Map<string, MemberRow>>(new Map());
  protected readonly notFound = signal(false);
  protected readonly loadError = signal(false);
  protected readonly loaded = signal(false);
  protected readonly hasOlder = signal(false);
  protected readonly loadingOlder = signal(false);
  protected readonly connected = signal(true);
  protected readonly newBelow = signal(false);
  protected readonly editing = signal<Row | null>(null);
  /** message id → (user id → emoji). */
  protected readonly reactions = signal<Map<string, Map<string, string>>>(new Map());
  /** message id → chips, most used first. */
  protected readonly chips = computed(() => {
    const me = this.myId();
    const out = new Map<string, Chip[]>();
    for (const [msgId, byUser] of this.reactions()) {
      const groups = new Map<string, string[]>();
      for (const [uid, emoji] of byUser) {
        const names = groups.get(emoji) ?? [];
        names.push(uid);
        groups.set(emoji, names);
      }
      if (!groups.size) continue;
      out.set(
        msgId,
        [...groups.entries()]
          .map(([emoji, uids]) => ({
            emoji,
            count: uids.length,
            mine: !!me && uids.includes(me),
            names: uids.map((u) => (u === me ? 'You' : this.nameOf(u))).join(', '),
          }))
          .sort((a, b) => b.count - a.count),
      );
    }
    return out;
  });

  protected readonly myId = computed(() => this.auth.user()?.id ?? null);
  protected readonly muted = computed(
    () => this.chat.channels()?.find((c) => c.id === this.channel()?.id)?.muted ?? false,
  );
  private readonly pollsData = inject(PollsData);
  protected readonly polls = signal<Poll[]>([]);
  /** Ticks so deadlines take polls out of the pinned bar without a reload. */
  protected readonly now = signal(Date.now());
  protected readonly openPolls = computed(() =>
    this.polls().filter((p) => isPollOpen(p, this.now())),
  );
  /** null = default: one poll is shown open, several start collapsed. */
  protected readonly pollsExpanded = signal<boolean | null>(null);
  protected readonly showPolls = computed(
    () => this.pollsExpanded() ?? this.openPolls().length === 1,
  );
  protected readonly canPost = computed(
    () => this.channel()?.kind !== 'announcements' || this.club.isAdmin(),
  );
  protected readonly items = computed<Item[]>(() => {
    const out: Item[] = [];
    let day = '';
    let prev: Row | null = null;
    for (const m of this.messages()) {
      const d = localDate(new Date(m.created_at));
      if (d !== day) {
        day = d;
        prev = null;
        out.push({ type: 'day', key: 'd' + d, label: this.dayLabel(d) });
      }
      const grouped =
        !!prev &&
        prev.kind === 'user' &&
        m.kind === 'user' &&
        prev.sender_id === m.sender_id &&
        Date.parse(m.created_at) - Date.parse(prev.created_at) < 5 * 60_000;
      out.push({ type: 'message', key: m.client_id ?? m.id, msg: m, grouped });
      prev = m;
    }
    return out;
  });

  protected readonly form = inject(NonNullableFormBuilder).group({ body: [''] });

  private readonly readRequests = new Subject<void>();
  /** Newest updated_at seen, for backfill after reconnecting. */
  private lastSeen: string | null = null;
  /** Newest reaction updated_at seen, for backfill. */
  private lastReactionSeen: string | null = null;
  private pressTimer: ReturnType<typeof setTimeout> | null = null;
  private pressAt: { x: number; y: number } | null = null;
  private pressFired = false;
  private stickToBottom = true;

  constructor() {
    effect((onCleanup) => {
      const slug = this.slug();
      const clubId = this.club.clubId();
      if (!clubId) return;
      let sub: { unsubscribe(): void } | null = null;
      let pollSub: { unsubscribe(): void } | null = null;
      let reactSub: { unsubscribe(): void } | null = null;
      let alive = true;
      untracked(() => {
        this.reset();
        void this.open(clubId, slug).then((channel) => {
          if (!alive || !channel) return;
          this.chat.openChannelId.set(channel.id);
          sub = this.data
            .channelChanges(channel.id, (ok) => {
              const wasDown = !this.connected();
              this.connected.set(ok);
              if (ok && (wasDown || this.lastSeen)) void this.backfill(channel.id);
            })
            .subscribe((m) => this.upsert(m));
          reactSub = this.data
            .reactionChanges(channel.id)
            .subscribe((r) => this.applyReactions([r]));
          void this.loadPolls();
          pollSub = this.pollsData
            .changes(clubId, `chat:${channel.id}`)
            .pipe(debounceTime(250))
            .subscribe(() => void this.loadPolls());
        });
      });
      onCleanup(() => {
        alive = false;
        sub?.unsubscribe();
        pollSub?.unsubscribe();
        reactSub?.unsubscribe();
        this.chat.openChannelId.set(null);
      });
    });

    this.readRequests.pipe(debounceTime(800)).subscribe(() => void this.markRead());
    const onVisible = () => {
      if (document.visibilityState === 'visible') {
        const id = this.channel()?.id;
        if (id) void this.backfill(id);
        this.readRequests.next();
      }
    };
    document.addEventListener('visibilitychange', onVisible);
    const tick = setInterval(() => this.now.set(Date.now()), 30_000);
    this.destroyRef.onDestroy(() => {
      clearInterval(tick);
      document.removeEventListener('visibilitychange', onVisible);
      this.readRequests.complete();
    });
  }

  private reset(): void {
    this.channel.set(null);
    this.messages.set([]);
    this.polls.set([]);
    this.reactions.set(new Map());
    this.lastReactionSeen = null;
    this.pollsExpanded.set(null);
    this.notFound.set(false);
    this.loadError.set(false);
    this.loaded.set(false);
    this.editing.set(null);
    this.lastSeen = null;
    this.stickToBottom = true;
  }

  protected reload(): void {
    const clubId = this.club.clubId();
    if (clubId) void this.open(clubId, this.slug());
  }

  private async open(clubId: string, slug: string): Promise<Channel | null> {
    try {
      const [channel, members] = await Promise.all([
        this.data.channelBySlug(clubId, slug),
        this.members().size
          ? Promise.resolve([...this.members().values()])
          : this.membersData.list(clubId, ['active', 'paused', 'former', 'invited']),
      ]);
      this.members.set(new Map(members.map((m) => [m.user_id, m])));
      if (!channel) {
        this.notFound.set(true);
        return null;
      }
      const page = await this.data.messages(channel.id);
      this.channel.set(channel);
      this.messages.set(page.reverse());
      this.hasOlder.set(page.length === PAGE_SIZE);
      void this.loadReactions(page.map((m) => m.id));
      this.trackSeen(page);
      this.loaded.set(true);
      this.scrollToBottom(false);
      this.readRequests.next();
      return channel;
    } catch (e) {
      console.error(e);
      this.loadError.set(true);
      return null;
    }
  }

  async loadOlder(): Promise<void> {
    const oldest = this.messages().find((m) => !m.pending && !m.failed);
    const channel = this.channel();
    if (!oldest || !channel || this.loadingOlder()) return;
    this.loadingOlder.set(true);
    const el = this.scroller()?.nativeElement;
    const fromBottom = el ? el.scrollHeight - el.scrollTop : 0;
    try {
      const page = await this.data.messages(channel.id, oldest);
      this.messages.update((list) => [...page.reverse(), ...list]);
      this.hasOlder.set(page.length === PAGE_SIZE);
      void this.loadReactions(page.map((m) => m.id));
      // Keep the view where it was after prepending.
      afterNextRender(
        () => {
          if (el) el.scrollTop = el.scrollHeight - fromBottom;
        },
        { injector: this.injector },
      );
    } catch (e) {
      this.notify.error(e, 'Could not load older messages.');
    } finally {
      this.loadingOlder.set(false);
    }
  }

  private async backfill(channelId: string): Promise<void> {
    if (!this.lastSeen) return;
    try {
      const changed = await this.data.changedSince(channelId, this.lastSeen);
      for (const m of changed) this.upsert(m);
      if (this.lastReactionSeen)
        this.applyReactions(
          await this.data.reactionsChangedSince(channelId, this.lastReactionSeen),
        );
    } catch (e) {
      console.warn('Backfill failed', e);
    }
  }

  private trackSeen(list: Message[]): void {
    for (const m of list)
      if (!this.lastSeen || m.updated_at > this.lastSeen) this.lastSeen = m.updated_at;
  }

  /** Inserts or replaces a message (from realtime, backfill or a send result). */
  private upsert(m: Message): void {
    if (m.channel_id !== this.channel()?.id) return;
    this.trackSeen([m]);
    const isNew = !this.messages().some(
      (x) => x.id === m.id || (m.client_id && x.client_id === m.client_id),
    );
    this.messages.update((list) => {
      const i = list.findIndex(
        (x) => x.id === m.id || (!!m.client_id && x.client_id === m.client_id),
      );
      if (i >= 0) {
        const copy = list.slice();
        copy[i] = m;
        return copy;
      }
      const copy = [...list, m];
      copy.sort((a, b) => a.created_at.localeCompare(b.created_at) || a.id.localeCompare(b.id));
      return copy;
    });
    if (isNew) {
      if (this.stickToBottom || m.sender_id === this.myId()) this.scrollToBottom(true);
      else this.newBelow.set(true);
      if (document.visibilityState === 'visible') this.readRequests.next();
    }
  }

  private async markRead(): Promise<void> {
    const channel = this.channel();
    if (!channel || document.visibilityState !== 'visible') return;
    this.chat.clearUnread(channel.id);
    try {
      await this.data.markRead(channel.id);
    } catch (e) {
      console.warn('markRead failed', e);
    }
  }

  protected onScroll(): void {
    const el = this.scroller()?.nativeElement;
    if (!el) return;
    this.stickToBottom = el.scrollHeight - el.scrollTop - el.clientHeight < 80;
    if (this.stickToBottom) this.newBelow.set(false);
    if (el.scrollTop < 40 && this.hasOlder() && !this.loadingOlder()) void this.loadOlder();
  }

  scrollToBottom(smooth: boolean): void {
    this.newBelow.set(false);
    afterNextRender(
      () => {
        const el = this.scroller()?.nativeElement;
        if (el) el.scrollTo({ top: el.scrollHeight, behavior: smooth ? 'smooth' : 'auto' });
      },
      { injector: this.injector },
    );
  }

  // ------------------------------------------------------------- composing

  protected onEnter(e: Event): void {
    const ke = e as KeyboardEvent;
    if (ke.shiftKey || ke.isComposing) return;
    e.preventDefault();
    void this.submit();
  }

  protected autosize(): void {
    const el = this.box()?.nativeElement;
    if (!el) return;
    el.style.height = 'auto';
    el.style.height = `${Math.min(el.scrollHeight, 160)}px`;
  }

  async submit(): Promise<void> {
    const body = this.form.controls.body.value.trim();
    const channel = this.channel();
    if (!body || !channel) return;
    const editing = this.editing();
    this.form.reset();
    afterNextRender(() => this.autosize(), { injector: this.injector });

    if (editing) {
      this.editing.set(null);
      try {
        this.upsert(await this.data.edit(editing.id, body));
      } catch (e) {
        this.notify.error(e, 'Could not edit the message.');
      }
      return;
    }

    const clientId = crypto.randomUUID();
    const now = new Date().toISOString();
    const draft: Row = {
      id: clientId,
      client_id: clientId,
      channel_id: channel.id,
      club_id: channel.club_id,
      sender_id: this.myId(),
      kind: 'user',
      body,
      payload: {},
      edited_at: null,
      deleted_at: null,
      created_at: now,
      updated_at: now,
      pending: true,
    };
    this.messages.update((list) => [...list, draft]);
    this.scrollToBottom(true);
    await this.deliver(draft);
  }

  private async deliver(draft: Row): Promise<void> {
    try {
      // Same client id on retry: the server returns the existing message, no duplicate.
      const saved = await this.data.send(draft.channel_id, draft.body, draft.client_id!);
      this.upsert(saved);
    } catch (e) {
      console.error(e);
      this.messages.update((list) =>
        list.map((x) =>
          x.client_id === draft.client_id && x.pending ? { ...x, pending: false, failed: true } : x,
        ),
      );
    }
  }

  protected retry(m: Row): void {
    this.messages.update((list) =>
      list.map((x) => (x.client_id === m.client_id ? { ...x, pending: true, failed: false } : x)),
    );
    void this.deliver({ ...m, pending: true, failed: false });
  }

  private async loadReactions(ids: string[]): Promise<void> {
    try {
      this.applyReactions(await this.data.reactions(ids));
    } catch (e) {
      console.warn('Could not load reactions', e);
    }
  }

  private applyReactions(list: Reaction[]): void {
    if (!list.length) return;
    this.reactions.update((prev) => {
      const next = new Map(prev);
      for (const r of list) {
        if (!this.lastReactionSeen || r.updated_at > this.lastReactionSeen)
          this.lastReactionSeen = r.updated_at;
        const byUser = new Map(next.get(r.message_id) ?? []);
        if (r.emoji) byUser.set(r.user_id, r.emoji);
        else byUser.delete(r.user_id);
        if (byUser.size) next.set(r.message_id, byUser);
        else next.delete(r.message_id);
      }
      return next;
    });
    // Chips make the last messages taller; stay pinned to the bottom if we were there.
    if (this.stickToBottom) this.scrollToBottom(false);
  }

  private nameOf(userId: string): string {
    const m = this.members().get(userId);
    return m ? displayName(m.profile) : 'Former member';
  }

  private myReaction(m: Row): string | null {
    const me = this.myId();
    return (me && this.reactions().get(m.id)?.get(me)) || null;
  }

  /** Tapping a chip: same emoji as mine removes it, another one switches to it. */
  protected toggleReaction(m: Row, emoji: string): void {
    if (this.channel()?.is_archived) return;
    void this.react(m, this.myReaction(m) === emoji ? null : emoji);
  }

  private async react(m: Row, emoji: string | null): Promise<void> {
    const me = this.myId();
    if (!me) return;
    const before = this.myReaction(m);
    const stamp = new Date().toISOString();
    // Optimistic; realtime confirms (or the catch rolls back).
    this.applyReactions([{ message_id: m.id, user_id: me, emoji, updated_at: stamp }]);
    try {
      await this.data.setReaction(m.id, emoji);
    } catch (e) {
      this.applyReactions([{ message_id: m.id, user_id: me, emoji: before, updated_at: stamp }]);
      this.notify.error(e, 'Could not save the reaction.');
    }
  }

  protected openActions(m: Row): void {
    if (m.pending || m.failed || m.deleted_at) return;
    const mine = m.sender_id === this.myId();
    const user = m.kind === 'user';
    const byUser = this.reactions().get(m.id);
    const data: MessageActionsData = {
      mine: this.myReaction(m),
      canReact: !this.channel()?.is_archived,
      canCopy: !!m.body,
      canEdit: user && mine,
      canDelete: user && (mine || this.club.isAdmin()),
      reactors: byUser
        ? [...byUser.entries()].map(([uid, emoji]) => ({
            name: uid === this.myId() ? 'You' : this.nameOf(uid),
            emoji,
          }))
        : [],
    };
    this.sheet
      .open<MessageActionsSheet, MessageActionsData, MessageAction>(MessageActionsSheet, {
        data,
        ariaLabel: 'Message actions',
      })
      .afterDismissed()
      .subscribe((a) => {
        if (!a) return;
        if (a.type === 'react') void this.react(m, a.emoji);
        else if (a.type === 'copy') {
          if (this.clipboard.copy(m.body)) this.notify.success('Copied');
        } else if (a.type === 'edit') this.startEdit(m);
        else if (a.type === 'delete') void this.remove(m);
      });
  }

  /** Right-click, or long-press on Android (which fires contextmenu). */
  protected onContextMenu(e: Event, m: Row): void {
    e.preventDefault();
    if (this.pressFired) return;
    this.cancelPress();
    this.openActions(m);
  }

  /** Long-press for touch screens that don't fire contextmenu (iOS). */
  protected pressStart(e: PointerEvent, m: Row): void {
    if (e.pointerType !== 'touch') return;
    this.cancelPress();
    this.pressFired = false;
    this.pressAt = { x: e.clientX, y: e.clientY };
    this.pressTimer = setTimeout(() => {
      this.pressFired = true;
      this.openActions(m);
      setTimeout(() => (this.pressFired = false), 800);
    }, 500);
  }

  protected pressMove(e: PointerEvent): void {
    if (this.pressAt && Math.hypot(e.clientX - this.pressAt.x, e.clientY - this.pressAt.y) > 10)
      this.cancelPress();
  }

  protected pressEnd(): void {
    this.cancelPress();
  }

  private cancelPress(): void {
    if (this.pressTimer) clearTimeout(this.pressTimer);
    this.pressTimer = null;
    this.pressAt = null;
  }

  protected startEdit(m: Row): void {
    this.editing.set(m);
    this.form.setValue({ body: m.body });
    afterNextRender(
      () => {
        this.autosize();
        this.box()?.nativeElement.focus();
      },
      { injector: this.injector },
    );
  }

  protected cancelEdit(): void {
    this.editing.set(null);
    this.form.reset();
  }

  async remove(m: Row): Promise<void> {
    const ok = await confirmAction(this.dialog, {
      title: 'Delete message?',
      message: 'The message will be replaced with "Message deleted" for everyone.',
      confirmLabel: 'Delete',
      destructive: true,
    });
    if (!ok) return;
    try {
      await this.data.remove(m.id);
      this.messages.update((list) =>
        list.map((x) =>
          x.id === m.id ? { ...x, body: '', deleted_at: new Date().toISOString() } : x,
        ),
      );
    } catch (e) {
      this.notify.error(e, 'Could not delete the message.');
    }
  }

  // ------------------------------------------------------------- channel actions

  async toggleMute(): Promise<void> {
    const channel = this.channel();
    if (!channel) return;
    const muted = !this.muted();
    this.chat.setMutedLocally(channel.id, muted);
    try {
      await this.data.setMuted(channel.id, muted);
      this.notify.success(muted ? 'Channel muted: no push notifications' : 'Channel unmuted');
    } catch (e) {
      this.chat.setMutedLocally(channel.id, !muted);
      this.notify.error(e);
    }
  }

  async toggleArchive(): Promise<void> {
    const c = this.channel();
    if (!c) return;
    try {
      this.channel.set(await this.data.updateChannel(c.id, c.name, c.description, !c.is_archived));
      await this.chat.refresh();
    } catch (e) {
      this.notify.error(e);
    }
  }

  // ------------------------------------------------------------- display helpers

  protected sender(m: Row): MemberRow | undefined {
    return m.sender_id ? this.members().get(m.sender_id) : undefined;
  }

  protected senderName(m: Row): string {
    const s = this.sender(m);
    return s ? displayName(s.profile) : 'Former member';
  }

  async loadPolls(): Promise<void> {
    const id = this.channel()?.id;
    if (!id) return;
    try {
      const polls = await this.pollsData.openForChannel(id);
      if (id === this.channel()?.id) this.polls.set(polls);
    } catch (e) {
      console.error(e);
    }
  }

  protected async newPoll(): Promise<void> {
    const c = this.channel();
    const clubId = this.club.clubId();
    if (!c || !clubId) return;
    const id = await openPollCreate(this.dialog, {
      clubId,
      channelId: c.id,
      where: `In ${c.name}`,
    });
    if (id) {
      this.pollsExpanded.set(true);
      await this.loadPolls();
    }
  }

  protected pollOf(m: Row): string | null {
    const id = (m.payload as { poll_id?: unknown } | null)?.poll_id;
    return typeof id === 'string' ? id : null;
  }

  protected viewPoll(pollId: string): void {
    openPollView(this.dialog, { pollId, members: this.members() });
  }

  protected linkOf(m: Row): string | null {
    const url = (m.payload as { url?: unknown } | null)?.url;
    return typeof url === 'string' && url.startsWith('/') ? url : null;
  }

  protected time(iso: string): string {
    return formatClubInstant(iso, { hour: '2-digit', minute: '2-digit' });
  }

  private dayLabel(date: string): string {
    const today = localDate();
    if (date === today) return 'Today';
    const yesterday = localDate(new Date(Date.now() - 86_400_000));
    if (date === yesterday) return 'Yesterday';
    return formatDate(date, { weekday: 'long', day: 'numeric', month: 'long' });
  }
}
