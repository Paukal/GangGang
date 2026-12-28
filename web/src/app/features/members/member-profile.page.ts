import { containsChatKey, isEncryptedText } from '../chat/encrypted-text';
import {
  ChangeDetectionStrategy,
  Component,
  computed,
  effect,
  inject,
  input,
  signal,
  untracked,
} from '@angular/core';
import { FormsModule } from '@angular/forms';
import { Router, RouterLink } from '@angular/router';
import { MatButtonModule } from '@angular/material/button';
import { MatCardModule } from '@angular/material/card';
import { MatFormFieldModule } from '@angular/material/form-field';
import { MatIconModule } from '@angular/material/icon';
import { MatInputModule } from '@angular/material/input';
import { AuthService } from '../../core/auth.service';
import { ClubService, displayName, realName } from '../../core/club.service';
import { CallService } from '../calls/call.service';
import { ScoreCard } from '../scores/score-card';
import { ChatService } from '../chat/chat.service';
import { NotifyService } from '../../core/notify.service';
import { PresenceService, activeLabel } from '../../core/presence.service';
import { formatDate } from '../../shared/time/club-time';
import { Avatar, AvatarUrlService } from '../../shared/ui/avatar';
import { hasAvatarPhoto } from '../../shared/ui/photo-viewer';
import { PhotoStats } from './photo-stats';
import { openProfilePhoto } from './profile-photo.dialog';
import { MatDialog } from '@angular/material/dialog';
import { PageState } from '../../shared/ui/page-state';
import { ChatData } from '../chat/chat.data';
import { MembersData, type GiftPhotoRule, type MemberDetail } from './members.data';

/** A fellow member's profile: names, nickname (editable by anyone), contact, dates. */
import { OutService } from '../out/out.service';
import { openOutViewer } from '../out/out-viewer.dialog';
import { MatMenuModule } from '@angular/material/menu';
import { MatSlideToggleModule } from '@angular/material/slide-toggle';
import { MatCheckboxModule } from '@angular/material/checkbox';
import { EmojiText } from '../emoji/emoji-text';
import { MemberTitles } from '../scores/member-titles';
@Component({
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [
    MatMenuModule,
    MatSlideToggleModule,
    MatCheckboxModule,
    EmojiText,
    MemberTitles,
    PhotoStats,
    FormsModule,
    RouterLink,
    MatButtonModule,
    MatCardModule,
    MatFormFieldModule,
    MatIconModule,
    MatInputModule,
    Avatar,
    PageState,
    ScoreCard,
  ],
  template: `
    <a mat-button routerLink="/members" class="back">
      <mat-icon>arrow_back</mat-icon>
      Members
    </a>

    @if (error()) {
      <app-page-state kind="error" title="Couldn't load this member" (retry)="load()" />
    } @else if (notFound()) {
      <app-page-state kind="empty" icon="person_off" title="Member not found">
        They may have left the club.
      </app-page-state>
    } @else if (member(); as m) {
      <mat-card appearance="outlined">
        <mat-card-content class="identity">
          <button
            type="button"
            class="photo-btn"
            [disabled]="!hasPhoto() && !outs.byUser().has(m.user_id)"
            [attr.aria-label]="
              outs.byUser().has(m.user_id) ? 'Story or profile photo' : 'Open profile photo'
            "
            [matMenuTriggerFor]="outs.byUser().has(m.user_id) ? photoMenu : null"
            (click)="outs.byUser().has(m.user_id) || openPhoto()"
          >
            <app-avatar
              [path]="m.profile.avatar_path"
              [url]="m.profile.avatar_url"
              [name]="name()"
              [size]="88"
              [presenceOf]="m.user_id"
              [agoLabel]="false"
            />
          </button>
          <mat-menu #photoMenu="matMenu">
            <button mat-menu-item type="button" (click)="openStory()">
              <mat-icon>
                {{ outs.byUser().get(m.user_id)?.mode === 'free' ? 'waving_hand' : 'local_bar' }}
              </mat-icon>
              View story
            </button>
            <button mat-menu-item type="button" [disabled]="!hasPhoto()" (click)="openPhoto()">
              <mat-icon>account_circle</mat-icon>
              View profile photo
            </button>
          </mat-menu>
          <div class="names">
            <h1>{{ name() }}</h1>
            @if (m.profile.nickname) {
              <p class="muted">{{ real() }}</p>
            }
            @if (active(); as a) {
              <p class="active" [class.now]="online()">{{ a }}</p>
            }
            <app-member-titles [userId]="m.user_id" />
            <app-photo-stats
              [ownerId]="m.user_id"
              [path]="m.profile.avatar_path"
              [url]="m.profile.avatar_url"
              [version]="photoVersion()"
              (opened)="openPhoto(true)"
            />
            @if (topEmojis().length) {
              <p class="top-emojis" aria-label="Most used emojis">
                <span class="muted">Most used</span>
                @for (e of topEmojis(); track e.emoji) {
                  <span class="top-emoji">
                    <app-emoji-text [value]="e.emoji" />
                    <span class="muted">{{ e.uses }}</span>
                  </span>
                }
              </p>
            }
            <p class="badges">
              @if (m.role === 'admin') {
                <span class="badge">Administrator</span>
              }
              @if (m.status !== 'active') {
                <span class="badge warn">{{ m.status }}</span>
              }
            </p>
          </div>
        </mat-card-content>
        @if (canMessage()) {
          <mat-card-actions class="dm">
            <button mat-flat-button type="button" (click)="message()" [disabled]="opening()">
              <mat-icon>chat</mat-icon>
              Message
            </button>
            <button
              mat-stroked-button
              type="button"
              [matMenuTriggerFor]="callMenu"
              [disabled]="opening() || !!calls.call()"
            >
              <mat-icon>call</mat-icon>
              Call
            </button>
            <mat-menu #callMenu="matMenu">
              <button mat-menu-item type="button" (click)="call(false)">
                <mat-icon>call</mat-icon>
                Voice call
              </button>
              <button mat-menu-item type="button" (click)="call(true)">
                <mat-icon>videocam</mat-icon>
                Video call
              </button>
            </mat-menu>
            <span class="muted dm-hint">Messages disappear after 24 h</span>
          </mat-card-actions>
        }
      </mat-card>

      <app-score-card [userId]="m.user_id" [name]="name()" />

      @if (club.isAdmin() && !isMe() && giftPhotos() !== null) {
        <mat-card appearance="outlined">
          <mat-card-content class="gift-admin">
            <mat-slide-toggle [checked]="giftPhotos()" (change)="setGiftPhotos($event.checked)">
              🎁 Photos as surprises
            </mat-slide-toggle>
            <p class="muted">
              Their new photos in channels arrive wrapped (not in private chats). Only admins see
              this.
            </p>
            @if (giftPhotos()) {
              <mat-checkbox [checked]="gambleOn()" (change)="toggleGamble($event.checked)">
                🎲 Gamble surprises
              </mat-checkbox>
              @if (gambleOn()) {
                <div class="gamble-rule">
                  <p>
                    GangGang reads the question and answers to score bets. Keep private details out
                    of them.
                  </p>
                  @if (gambleContainsKey()) {
                    <p role="alert">Keep recovery codes and keys out of the game.</p>
                  }
                  <label class="every">
                    Every
                    <select [ngModel]="gambleEvery()" (ngModelChange)="gambleEvery.set(+$event)">
                      @for (n of [1, 2, 3, 4, 5]; track n) {
                        <option [ngValue]="n">{{ n }}</option>
                      }
                    </select>
                    {{ gambleEvery() === 1 ? 'photo' : 'photos' }}
                  </label>
                  <mat-form-field subscriptSizing="dynamic">
                    <mat-label>Question</mat-label>
                    <input
                      matInput
                      maxlength="200"
                      [ngModel]="gambleQuestion()"
                      (ngModelChange)="gambleQuestion.set($event)"
                    />
                  </mat-form-field>
                  <div class="opts">
                    <mat-form-field subscriptSizing="dynamic">
                      <mat-label>🔴 Red</mat-label>
                      <input
                        matInput
                        maxlength="40"
                        [ngModel]="gambleA()"
                        (ngModelChange)="gambleA.set($event)"
                      />
                    </mat-form-field>
                    <mat-form-field subscriptSizing="dynamic">
                      <mat-label>⚫ Black</mat-label>
                      <input
                        matInput
                        maxlength="40"
                        [ngModel]="gambleB()"
                        (ngModelChange)="gambleB.set($event)"
                      />
                    </mat-form-field>
                  </div>
                  <p class="muted">
                    When that photo comes up, they pick the right answer before sending. You won't
                    see it.
                  </p>
                  <button
                    mat-flat-button
                    type="button"
                    [disabled]="!gambleValid() || savingGamble()"
                    (click)="saveGamble()"
                  >
                    Save
                  </button>
                </div>
              }
            }
          </mat-card-content>
        </mat-card>
      }

      <mat-card appearance="outlined">
        <mat-card-header><mat-card-title>Details</mat-card-title></mat-card-header>
        <mat-card-content>
          <dl class="facts">
            <div>
              <dt>Nickname</dt>
              <dd>
                @if (editing()) {
                  <form class="nick-form" (ngSubmit)="saveNickname()">
                    <mat-form-field subscriptSizing="dynamic">
                      <mat-label>Nickname</mat-label>
                      <input
                        matInput
                        name="nickname"
                        [(ngModel)]="draft"
                        maxlength="40"
                        cdkFocusInitial
                      />
                      <mat-hint>Cost: 2pts · leave empty to use their name</mat-hint>
                    </mat-form-field>
                    <div class="nick-actions">
                      <button mat-button type="button" (click)="editing.set(false)">Cancel</button>
                      <button mat-flat-button type="submit" [disabled]="saving()">Save</button>
                    </div>
                  </form>
                } @else {
                  <span class="value">
                    {{ m.profile.nickname || 'None' }}
                    <button mat-button type="button" (click)="startEdit()">
                      <mat-icon>edit</mat-icon>
                      {{ m.profile.nickname ? 'Change' : 'Add' }}
                    </button>
                  </span>
                }
              </dd>
            </div>
            <div>
              <dt>First name</dt>
              <dd>{{ m.profile.first_name || '—' }}</dd>
            </div>
            <div>
              <dt>Last name</dt>
              <dd>{{ m.profile.last_name || '—' }}</dd>
            </div>
            <div>
              <dt>Email</dt>
              <dd>
                <a [href]="'mailto:' + m.profile.email">{{ m.profile.email }}</a>
              </dd>
            </div>
            <div>
              <dt>Birthday</dt>
              <dd>{{ birthday() || 'Not shared' }}</dd>
            </div>
            <div>
              <dt>Member since</dt>
              <dd>{{ since() }}</dd>
            </div>
          </dl>
        </mat-card-content>
        @if (isMe()) {
          <mat-card-actions>
            <a mat-button routerLink="/profile">Edit your profile</a>
          </mat-card-actions>
        }
      </mat-card>
    } @else {
      <app-page-state kind="loading" />
    }
  `,
  styles: `
    :host {
      display: flex;
      flex-direction: column;
      gap: 16px;
    }
    .gift-admin p {
      margin: 4px 0 0;
    }
    .gamble-rule {
      display: flex;
      flex-direction: column;
      gap: 12px;
      margin-top: 8px;
    }
    .gamble-rule .every select {
      margin-inline: 6px;
      font: inherit;
    }
    .gamble-rule .opts {
      display: grid;
      grid-template-columns: minmax(0, 1fr) minmax(0, 1fr);
      gap: 8px;
    }
    .gamble-rule button {
      align-self: flex-start;
    }
    .top-emojis {
      display: flex;
      flex-wrap: wrap;
      align-items: center;
      gap: 10px;
      margin: 4px 0 0;
    }
    .top-emoji {
      display: inline-flex;
      align-items: center;
      gap: 3px;
      font-size: 1.25rem;
    }
    .top-emoji .muted {
      font: var(--mat-sys-label-medium);
    }
    .back {
      align-self: flex-start;
      margin-inline-start: -12px;
    }
    .identity {
      display: flex;
      align-items: center;
      gap: 16px;
      padding-block-start: 16px;
    }
    .names {
      min-inline-size: 0;
    }
    .active {
      margin: 4px 0 0;
      font: var(--mat-sys-body-small);
      color: var(--mat-sys-on-surface-variant);
    }
    .active.now {
      color: var(--mat-sys-primary);
    }
    .names h1 {
      margin: 0;
      font: var(--mat-sys-headline-small);
      overflow-wrap: anywhere;
    }
    .names p {
      margin: 4px 0 0;
    }
    /* Compact, and lined up with the picture above (the card's 16 px inset). */
    .dm {
      flex-wrap: wrap;
      padding: 12px 16px 16px;
      gap: 8px 12px;
    }
    .dm button {
      --mat-button-filled-container-height: 32px;
      --mat-button-filled-horizontal-padding: 14px;
      --mat-button-filled-icon-spacing: 6px;
      --mat-button-outlined-container-height: 32px;
      --mat-button-outlined-horizontal-padding: 14px;
      --mat-button-outlined-icon-spacing: 6px;
      font: var(--mat-sys-label-medium);
    }
    .dm button mat-icon {
      font-size: 18px;
      inline-size: 18px;
      block-size: 18px;
    }
    .dm-hint {
      font: var(--mat-sys-body-small);
    }
    .badges {
      display: flex;
      flex-wrap: wrap;
      gap: 6px;
    }
    .badge {
      padding: 1px 8px;
      border-radius: 8px;
      font: var(--mat-sys-label-small);
      text-transform: capitalize;
      background: var(--mat-sys-secondary-container);
      color: var(--mat-sys-on-secondary-container);
    }
    .badge.warn {
      background: var(--mat-sys-tertiary-container);
      color: var(--mat-sys-on-tertiary-container);
    }
    .facts {
      display: grid;
      gap: 16px;
      margin: 0;
    }
    .facts dt {
      font: var(--mat-sys-label-medium);
      color: var(--mat-sys-on-surface-variant);
    }
    .facts dd {
      margin: 2px 0 0;
      overflow-wrap: anywhere;
    }
    .facts a {
      color: var(--mat-sys-primary);
    }
    .value {
      display: flex;
      align-items: center;
      flex-wrap: wrap;
      gap: 4px 8px;
    }
    .nick-form {
      display: grid;
      gap: 8px;
      margin-block-start: 8px;
      max-inline-size: 360px;
    }
    .nick-actions {
      display: flex;
      justify-content: flex-end;
      gap: 8px;
    }
  `,
})
export class MemberProfilePage {
  private readonly data = inject(MembersData);
  protected readonly club = inject(ClubService);
  /** Admins: their channel photos arrive as presents (null = not loaded / not admin). */
  protected readonly giftPhotos = signal<boolean | null>(null);
  protected readonly gambleOn = signal(false);
  protected readonly gambleEvery = signal(3);
  protected readonly gambleQuestion = signal('');
  protected readonly gambleA = signal('');
  protected readonly gambleB = signal('');
  protected readonly savingGamble = signal(false);
  protected readonly gambleContainsKey = computed(() =>
    [this.gambleQuestion(), this.gambleA(), this.gambleB()].some(
      (value) => containsChatKey(value) || isEncryptedText(value),
    ),
  );
  protected readonly gambleValid = computed(
    () =>
      !this.gambleContainsKey() &&
      !!this.gambleQuestion().trim() &&
      !!this.gambleA().trim() &&
      !!this.gambleB().trim(),
  );
  protected readonly topEmojis = signal<{ emoji: string; uses: number }[]>([]);
  private readonly auth = inject(AuthService);
  private readonly notify = inject(NotifyService);

  /** Route param. */
  readonly userId = input.required<string>();
  /** ?photo=open|comments from Latest activity: open the profile photo once loaded. */
  readonly photo = input<string>();

  protected readonly member = signal<MemberDetail | null>(null);
  protected readonly error = signal(false);
  protected readonly notFound = signal(false);
  protected readonly editing = signal(false);
  protected readonly saving = signal(false);
  protected draft = '';

  protected readonly name = computed(() => displayName(this.member()?.profile));
  private readonly presence = inject(PresenceService);
  protected readonly online = computed(() => this.presence.isOnline(this.member()?.user_id));
  protected readonly active = computed(() => {
    const id = this.member()?.user_id;
    const text =
      this.presence.activeText(id) ??
      activeLabel(this.online(), this.member()?.profile.last_seen_at, this.presence.now());
    const phone = this.presence.reachableText(id);
    return text && phone ? `${text} · ${phone.toLowerCase()}` : (text ?? phone);
  });
  protected readonly real = computed(() => realName(this.member()?.profile));
  protected readonly isMe = computed(() => this.member()?.user_id === this.auth.user()?.id);
  /** Private chat: you're active, they're still in the club, and it isn't you. */
  protected readonly canMessage = computed(() => {
    const m = this.member();
    return (
      !!m &&
      !this.isMe() &&
      (m.status === 'active' || m.status === 'paused') &&
      this.club.membership()?.status === 'active'
    );
  });
  protected readonly opening = signal(false);
  private readonly dialog = inject(MatDialog);
  private readonly avatarUrls = inject(AvatarUrlService);
  protected readonly hasPhoto = computed(() =>
    hasAvatarPhoto(this.member()?.profile.avatar_path, this.member()?.profile.avatar_url),
  );
  /** Bumped when the photo dialog closes, so the like/comment counts refresh. */
  protected readonly photoVersion = signal(0);
  protected readonly outs = inject(OutService);
  protected openStory(): void {
    const m = this.member();
    const s = m ? this.outs.byUser().get(m.user_id) : undefined;
    if (m && s)
      openOutViewer(this.dialog, { statuses: [s], index: 0, members: new Map([[m.user_id, m]]) });
  }

  protected async openPhoto(comments = false): Promise<void> {
    const m = this.member();
    if (!m) return;
    if (!this.hasPhoto()) return;
    const p = m.profile;
    await openProfilePhoto(
      this.dialog,
      this.avatarUrls,
      m.user_id,
      p.avatar_path,
      p.avatar_url,
      comments,
    );
    this.photoVersion.update((v) => v + 1);
  }
  private readonly chat = inject(ChatData);
  private readonly router = inject(Router);

  protected readonly calls = inject(CallService);
  private readonly chatService = inject(ChatService);

  /** Call them in your private chat with them (it's created if it doesn't exist yet). */
  async call(video: boolean): Promise<void> {
    const clubId = this.club.clubId();
    const m = this.member();
    if (!clubId || !m) return;
    this.opening.set(true);
    try {
      const channel = await this.chat.openDirect(clubId, m.user_id);
      // A brand-new private chat isn't in the chat list yet; the call needs it to ring.
      if (!this.chatService.channels()?.some((c) => c.id === channel.id)) {
        await this.chatService.refresh();
      }
      await this.router.navigate(['/chat', channel.slug]);
      void this.calls.start(channel.id, video, this.name());
    } catch (e) {
      this.notify.error(e, 'Could not start the call.');
    } finally {
      this.opening.set(false);
    }
  }

  async message(): Promise<void> {
    const clubId = this.club.clubId();
    const m = this.member();
    if (!clubId || !m) return;
    this.opening.set(true);
    try {
      const channel = await this.chat.openDirect(clubId, m.user_id);
      await this.router.navigate(['/chat', channel.slug]);
    } catch (e) {
      this.notify.error(e, 'Could not open the chat.');
    } finally {
      this.opening.set(false);
    }
  }
  protected readonly birthday = computed(() => {
    const b = this.member()?.profile.birthday;
    return b ? formatDate(b, { day: 'numeric', month: 'long', year: 'numeric' }) : '';
  });
  protected readonly since = computed(() => {
    const d = this.member()?.member_since;
    return d ? formatDate(d, { day: 'numeric', month: 'long', year: 'numeric' }) : '—';
  });

  constructor() {
    effect(() => {
      this.userId();
      untracked(() => {
        this.member.set(null);
        this.editing.set(false);
        void this.load();
      });
    });
  }

  private applyRule(rule: GiftPhotoRule | null): void {
    this.giftPhotos.set(!!rule);
    this.gambleOn.set(!!rule?.gamble_every);
    this.gambleEvery.set(rule?.gamble_every ?? 3);
    this.gambleQuestion.set(rule?.gamble_question ?? '');
    this.gambleA.set(rule?.gamble_option_a ?? '');
    this.gambleB.set(rule?.gamble_option_b ?? '');
  }

  protected async toggleGamble(on: boolean): Promise<void> {
    this.gambleOn.set(on);
    if (on) return;
    const clubId = this.club.clubId();
    const m = this.member();
    if (!clubId || !m) return;
    try {
      await this.data.setGambleRule(clubId, m.user_id, null);
      this.notify.success('Gamble surprises off');
    } catch (e) {
      this.gambleOn.set(true);
      this.notify.error(e, 'Could not change it.');
    }
  }

  protected async saveGamble(): Promise<void> {
    const clubId = this.club.clubId();
    const m = this.member();
    if (!clubId || !m || !this.gambleValid()) return;
    this.savingGamble.set(true);
    try {
      await this.data.setGambleRule(
        clubId,
        m.user_id,
        this.gambleEvery(),
        this.gambleQuestion().trim(),
        this.gambleA().trim(),
        this.gambleB().trim(),
      );
      this.notify.success('Saved: every ' + this.gambleEvery() + ' photos is a gamble');
    } catch (e) {
      this.notify.error(e, 'Could not save it.');
    } finally {
      this.savingGamble.set(false);
    }
  }

  protected async setGiftPhotos(on: boolean): Promise<void> {
    const clubId = this.club.clubId();
    const m = this.member();
    if (!clubId || !m) return;
    this.giftPhotos.set(on);
    try {
      await this.data.setGiftPhotos(clubId, m.user_id, on);
      this.notify.success(on ? 'Their photos will arrive as surprises' : 'Surprises off');
      if (!on) this.gambleOn.set(false);
    } catch (e) {
      this.giftPhotos.set(!on);
      this.notify.error(e, 'Could not change it.');
    }
  }

  async load(): Promise<void> {
    const clubId = this.club.clubId();
    if (!clubId) return;
    this.error.set(false);
    this.notFound.set(false);
    try {
      const m = await this.data.get(clubId, this.userId());
      this.member.set(m);
      this.giftPhotos.set(null);
      if (m && this.club.isAdmin() && !this.isMe())
        void this.data.giftPhotos(clubId, m.user_id).then(
          (rule) => this.applyRule(rule),
          (e) => console.warn('Could not load the surprises setting', e),
        );
      this.topEmojis.set([]);
      if (m)
        void this.data.topEmojis(clubId, m.user_id).then(
          (list) => this.topEmojis.set(list),
          (e) => console.warn('Could not load top emojis', e),
        );
      this.notFound.set(!m);
      const photo = untracked(() => this.photo());
      if (m && photo) {
        void this.router.navigate([], { queryParams: { photo: null }, replaceUrl: true });
        void this.openPhoto(photo === 'comments');
      }
    } catch (e) {
      console.error(e);
      this.error.set(true);
    }
  }

  protected startEdit(): void {
    this.draft = this.member()?.profile.nickname ?? '';
    this.editing.set(true);
  }

  async saveNickname(): Promise<void> {
    const m = this.member();
    if (!m) return;
    this.saving.set(true);
    try {
      await this.data.setNickname(m.user_id, this.draft);
      this.editing.set(false);
      this.notify.success(this.draft.trim() ? 'Nickname saved' : 'Nickname removed');
      await this.load();
      if (this.isMe()) await this.club.reloadProfile();
    } catch (e) {
      this.notify.error(e, 'Could not save the nickname.');
    } finally {
      this.saving.set(false);
    }
  }
}
