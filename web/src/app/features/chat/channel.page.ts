import { chatNow, messageDeadline } from './chat-clock';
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
  linkedSignal,
  signal,
  untracked,
  viewChild,
  output,
  viewChildren,
} from '@angular/core';
import { NgTemplateOutlet } from '@angular/common';
import { NonNullableFormBuilder, ReactiveFormsModule } from '@angular/forms';
import { Router, RouterLink } from '@angular/router';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { type Observable, Subject, debounceTime, firstValueFrom } from 'rxjs';
import { Clipboard } from '@angular/cdk/clipboard';
import { MatBottomSheet } from '@angular/material/bottom-sheet';
import { MatButtonModule } from '@angular/material/button';
import { MatDialog, MatDialogState } from '@angular/material/dialog';
import { MatIconModule } from '@angular/material/icon';
import { MatMenuModule } from '@angular/material/menu';
import { MatProgressSpinnerModule } from '@angular/material/progress-spinner';
import { MatTooltipModule } from '@angular/material/tooltip';
import { AuthService } from '../../core/auth.service';
import { ClubService, displayName, shortName } from '../../core/club.service';
import { NotifyService, errorMessage } from '../../core/notify.service';
import { confirmAction } from '../../shared/ui/confirm-dialog';
import { ShareService, type Shared } from '../../core/share.service';
import { formatClubInstant, formatDate, localDate } from '../../shared/time/club-time';
import { Avatar, AvatarUrlService } from '../../shared/ui/avatar';
import { PageState } from '../../shared/ui/page-state';
import { MembersData, type MemberRow } from '../members/members.data';
import { PollCard } from '../polls/poll-card';
import { openPollCreate } from '../polls/poll-create.dialog';
import { openPollView } from '../polls/poll-view.dialog';
import { PollsData, isPollOpen, type Poll } from '../polls/polls.data';
import {
  ChatData,
  ChatSessionChanged,
  ChatRetryExpired,
  PAGE_SIZE,
  expiryLabel,
  isProtectedChannel,
  photosOf,
  type Channel,
  type ChannelOverview,
  type Message,
  type Reaction,
  type ReadState,
  type TypingLink,
  type Gamble,
  type GambleBet,
  type GambleQuestion,
} from './chat.data';
import {
  GambleBetDialog,
  GambleBetsDialog,
  GambleSetupDialog,
  type GambleBetData,
  type GambleBetsData,
  type GambleSetup,
  type GambleSetupData,
} from './gamble.dialog';
import { ScoresData } from '../scores/scores.data';
import { ChatPhotos } from './chat-photos';
import { MentionPicker } from './mention-picker';
import { LongPress } from '../../shared/ui/long-press';
import { openPhotoViewer } from '../../shared/ui/photo-viewer';
import { HIDDEN_SECONDS, openHiddenPhoto } from './hidden-photo.dialog';
import { ReactionsSheet, type ReactionEntry } from './reactions.sheet';
import { StoryTap } from '../out/story-tap';
import { PeopleRow, type Person } from './people';
import { CallService } from '../calls/call.service';
import { noteReaction } from './reaction-favorites';
import { ThemeService } from '../../core/theme.service';
import { PresenceService } from '../../core/presence.service';
import { ChannelSettingsDialog, type ChannelSettingsData } from './channel-settings.dialog';
import { TypingIndicator, type Typer } from './typing-indicator';
import { shrinkPhoto, type ShrunkPhoto } from './shrink-image';
import { shrinkVideo, type ShrunkVideo } from './shrink-video';
import { canRecordVoice, MAX_VOICE_SECONDS, VoiceRecorder, type VoiceClip } from './voice-recorder';
import { VoiceNote } from './voice-note';
import { LocationCard } from './location-card';
import { Emoji } from '../emoji/emoji';
import { ClubEmojiService, EMOJI_CODE } from '../emoji/club-emoji.service';
import type { ClubEmojiSheet, ClubEmojiSheetData } from '../emoji/club-emoji.sheet';
import type { ForwardData, ForwardDialog, ForwardTarget } from './forward.dialog';
import type { EditData, EditMessageDialog } from './edit-message.dialog';
import { currentPosition, locationError, LiveLocationService } from './live-location.service';
import { RotationData } from '../rotation/rotation.data';
import { linkParts } from './chat-text';
export { linkParts } from './chat-text';
import { SealedMessage } from './sealed-message';
import {
  SealedChatService,
  canReceive,
  isSealed,
  type KeyStatus,
  type DraftReaders,
  type Opened,
  type SealedPayload,
  type MediaInput,
} from './sealed-chat.service';
import type { ChatKeysData } from './chat-keys.dialog';
import type { LocalMedia } from './chat-photos';
import {
  MessageActionsSheet,
  type MessageAction,
  type MessageActionsData,
} from './message-actions.sheet';
import { ChatService } from './chat.service';
import {
  outboxAdd,
  outboxRemove,
  outboxFor,
  restoreQueued,
  type OutboxMessage,
} from './chat-storage';
import { containsChatKey, isEncryptedText } from './encrypted-text';
import type { EncryptedTextData, EncryptedTextDialog } from './encrypted-text.dialog';

/** A message plus local send state (optimistic sends). */
const HEART = '❤️';
const QUICK_EMOJI_KEY = 'gg-quick-emoji';
const LAUGH = '😆';
/** ":D" typed and then followed by a space or punctuation. */
const SMILEY_TYPED = /(^|\s):D([\s.,!?])/g;
/** ":D" at the very end of a message being sent. */
const SMILEY_END = /(^|\s):D$/;

/** Taps on links, buttons and photos keep their own meaning (no double-tap ❤️). */
function isControl(target: EventTarget | null): boolean {
  return target instanceof Element && !!target.closest('a, button, app-chat-photos, app-poll-card');
}

type Row = OutboxMessage & {
  pending?: boolean;
  failed?: boolean;
  memoryOnly?: boolean;
  /** No connection: sends itself when it's back. */
  waiting?: boolean;
  /** Previews while the photos/videos upload. */
  localPhotos?: LocalMedia[];
};

/** A photo or video chosen for the next message (url: object URL, or the video's frame). */
interface Picked {
  url: string;
  photo?: ShrunkPhoto;
  video?: ShrunkVideo;
  audio?: VoiceClip;
}

interface Chip {
  emoji: string;
  count: number;
  mine: boolean;
  names: string;
}

interface Item {
  type: 'day' | 'message' | 'unread';
  key: string;
  label?: string;
  msg?: Row;
  /** Same sender as the previous message within 5 minutes: compact layout. */
  grouped?: boolean;
  encryptionBoundary?: boolean;
}

interface BodyPart {
  text: string;
  mention: boolean;
  /** Club emoji picture. */
  url: string | null;
  /** Web link. */
  href?: string;
  userId?: string;
}

@Component({
  selector: 'app-channel-page',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [
    NgTemplateOutlet,
    LongPress,
    StoryTap,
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
    ChatPhotos,
    SealedMessage,
    VoiceNote,
    LocationCard,
    Emoji,
    TypingIndicator,
    PeopleRow,
    MentionPicker,
  ],
  template: `
    @if (notFound()) {
      <app-page-state kind="empty" icon="forum" title="Channel not found">
        @if (overlay()) {
          <button mat-button type="button" (click)="closed.emit()">Close</button>
        } @else {
          <a mat-button routerLink="/chat">All channels</a>
        }
      </app-page-state>
    } @else if (loadError()) {
      <app-page-state kind="error" title="Couldn't load messages" (retry)="reload()" />
    } @else if (channel(); as c) {
      <header class="head">
        @if (overlay()) {
          <button mat-icon-button type="button" aria-label="Close chat" (click)="closed.emit()">
            <mat-icon>arrow_back</mat-icon>
          </button>
        } @else {
          <a mat-icon-button routerLink="/chat" aria-label="All channels">
            <mat-icon>arrow_back</mat-icon>
          </a>
        }
        @if (peer(); as p) {
          <a
            class="chat-peer-avatar"
            [routerLink]="['/members', p.id]"
            [attr.aria-label]="'Profile of ' + p.name"
          >
            <app-avatar
              [appStoryTap]="p.id"
              [path]="p.avatarPath"
              [url]="p.avatarUrl"
              [name]="p.name"
              [size]="48"
              [presenceOf]="p.id"
              [agoLabel]="false"
            />
          </a>
        }
        @if (!peer() && c.photo_path) {
          <button
            type="button"
            class="chat-channel-photo"
            aria-label="Channel photo, full screen"
            (click)="viewChannelPhoto()"
            (appLongPress)="viewChannelPhoto()"
          >
            <app-avatar [path]="c.photo_path" [name]="c.name" [size]="40" />
          </button>
        }
        <div class="title" [class.chat-peer-title]="!!peer()">
          <h1>
            @if (peer(); as p) {
              <span class="name">{{ p.name }}</span>
            }
            @if (!peer() && !c.photo_path) {
              <mat-icon
                [attr.aria-label]="c.visibility === 'members' ? 'Private channel' : 'Club channel'"
              >
                {{
                  c.kind === 'announcements'
                    ? 'campaign'
                    : c.visibility === 'members'
                      ? 'lock'
                      : 'tag'
                }}
              </mat-icon>
            }
            @if (!peer()) {
              <span class="name">{{ c.name }}</span>
            }
            @if (muted()) {
              <button
                type="button"
                class="muted-badge"
                (click)="toggleMute()"
                aria-label="Muted. Tap to unmute notifications"
                title="Tap to unmute"
              >
                <mat-icon aria-hidden="true">notifications_off</mat-icon>
                Muted
              </button>
            }
          </h1>
          @if (c.kind === 'direct') {
            <p class="muted">{{ peerActive() ?? 'Disappears after 24 h' }}</p>
          } @else if (c.description || expiry() || c.clears_each_turn) {
            <p class="muted">
              @if (c.clears_each_turn) {
                <span class="expiry" title="Messages are deleted when a new organizer turn starts">
                  <mat-icon aria-hidden="true">auto_delete</mat-icon>
                  Clears each turn
                </span>
                @if (c.description || expiry()) {
                  ·
                }
              }
              @if (expiry(); as e) {
                <span class="expiry">
                  <mat-icon aria-hidden="true">timer</mat-icon>
                  {{ e }}
                </span>
                @if (c.description) {
                  ·
                }
              }
              {{ c.description }}
            </p>
          }
        </div>
        @if (onlinePeople().length && c.kind !== 'direct') {
          <app-people-row
            [people]="onlinePeople()"
            title="Online now"
            [max]="3"
            [size]="24"
            [dots]="true"
          />
        }
        @if (!connected()) {
          <mat-icon class="offline" aria-label="Reconnecting" title="Reconnecting…">
            cloud_off
          </mat-icon>
        }
        @if (!c.is_archived && recipient()) {
          <button
            mat-icon-button
            type="button"
            class="call-btn"
            (click)="call(false)"
            [disabled]="!!calls.call()"
            aria-label="Voice call"
          >
            <mat-icon>call</mat-icon>
          </button>
          <button
            mat-icon-button
            type="button"
            class="call-btn"
            (click)="call(true)"
            [disabled]="!!calls.call()"
            aria-label="Video call"
          >
            <mat-icon>videocam</mat-icon>
          </button>
        }
        <button
          mat-icon-button
          type="button"
          [matMenuTriggerFor]="channelMenu"
          aria-label="Channel options"
        >
          <mat-icon>more_vert</mat-icon>
        </button>
        <!-- Tapping an @mention: who it is. -->
        <mat-menu #mentionMenu="matMenu" class="chat-mention-menu">
          <ng-template matMenuContent let-id="id">
            @if (person(id); as p) {
              <div class="chat-mention-card">
                <app-avatar
                  [path]="p.avatarPath"
                  [url]="p.avatarUrl"
                  [name]="p.name"
                  [size]="40"
                  [presenceOf]="id"
                />
                <span>
                  <strong>{{ p.name }}</strong>
                  <span class="muted">{{ presence.activeText(id) || 'Member' }}</span>
                </span>
              </div>
              <a mat-menu-item [routerLink]="['/members', id]">
                <mat-icon>person</mat-icon>
                View profile
              </a>
            }
          </ng-template>
        </mat-menu>
        <mat-menu #channelMenu="matMenu" xPosition="before">
          @if (recipient()) {
            <button
              mat-menu-item
              type="button"
              (click)="chatKeys()"
              [disabled]="sealing() || startingKeys()"
            >
              <mat-icon>key</mat-icon>
              Chat backup and verification
            </button>
          }
          <button mat-menu-item type="button" (click)="toggleMute()">
            <mat-icon>{{ muted() ? 'notifications_active' : 'notifications_off' }}</mat-icon>
            {{ muted() ? 'Unmute notifications' : 'Mute notifications' }}
          </button>
          <button mat-menu-item type="button" (click)="pickQuick()">
            <span class="chat-menu-emoji" matMenuItemIcon aria-hidden="true">
              <app-emoji [value]="quickEmoji()" />
            </span>
            Quick emoji
          </button>
          @if (!keysReady() && canPost() && !c.is_archived && c.kind !== 'direct') {
            <button mat-menu-item type="button" (click)="newPoll()">
              <mat-icon>ballot</mat-icon>
              Poll (unencrypted)
            </button>
          }
          <button mat-menu-item type="button" (click)="openMedia()">
            <mat-icon>photo_library</mat-icon>
            Media
          </button>
          <button mat-menu-item type="button" (click)="openSearch()">
            <mat-icon>search</mat-icon>
            Search
          </button>
          <button mat-menu-item type="button" (click)="markUnread()">
            <mat-icon>mark_chat_unread</mat-icon>
            Mark as unread
          </button>
          @if (canManage()) {
            <button mat-menu-item type="button" (click)="openSettings(false)">
              <mat-icon>tune</mat-icon>
              Channel settings
            </button>
          } @else if (c.visibility === 'members' && c.kind !== 'direct') {
            <button mat-menu-item type="button" (click)="openSettings(true)">
              <mat-icon>group</mat-icon>
              Channel members
            </button>
          }
          @if (canSetPhoto()) {
            <button mat-menu-item type="button" (click)="channelPhotoInput.click()">
              <mat-icon>add_photo_alternate</mat-icon>
              {{ c.photo_path ? 'Change channel photo' : 'Add channel photo' }}
            </button>
            @if (c.photo_path) {
              <button mat-menu-item type="button" (click)="changeChannelPhoto(null)">
                <mat-icon>hide_image</mat-icon>
                Remove channel photo
              </button>
            }
          }
          @if (canSetWall()) {
            <button mat-menu-item type="button" (click)="wallInput.click()">
              <mat-icon>wallpaper</mat-icon>
              {{ c.wallpaper_path ? 'Change wallpaper' : 'Wallpaper photo' }}
            </button>
            @if (c.wallpaper_path) {
              <button mat-menu-item type="button" (click)="changeWallpaper(null)">
                <mat-icon>hide_image</mat-icon>
                Remove wallpaper
              </button>
            }
          }
          @if (canManage()) {
            <button mat-menu-item type="button" (click)="toggleArchive()">
              <mat-icon>{{ c.is_archived ? 'unarchive' : 'archive' }}</mat-icon>
              {{ c.is_archived ? 'Unarchive channel' : 'Archive channel' }}
            </button>
          }
        </mat-menu>
        <input
          #channelPhotoInput
          type="file"
          accept="image/*"
          hidden
          (change)="pickedChannelPhoto($event)"
        />
        <input #wallInput type="file" accept="image/*" hidden (change)="pickedWallpaper($event)" />
      </header>

      @if (c.kind === 'announcements' && club.isAdmin()) {
        <div class="chat-clear-bar">
          <button mat-button type="button" (click)="clearChat()">
            <mat-icon>delete_sweep</mat-icon>
            Clear chat
          </button>
        </div>
      }

      @if (pinShown(); as pin) {
        <button
          type="button"
          class="chat-pin-bar"
          (click)="nextPin()"
          [attr.aria-label]="'Pinned message: ' + pinText(pin) + '. Tap to see it'"
        >
          <mat-icon aria-hidden="true">push_pin</mat-icon>
          <span class="chat-pin-text">
            <span class="chat-pin-label">
              Pinned
              @if (pins().length > 1) {
                · {{ (pinIndex() % pins().length) + 1 }} of {{ pins().length }}
              }
            </span>
            <span class="chat-pin-body">{{ pinText(pin) }}</span>
          </span>
        </button>
      }

      @if (activeCall(); as ac) {
        @if (calls.call()?.id !== ac.id) {
          <div class="chat-call-bar" role="status">
            <mat-icon aria-hidden="true">{{ ac.video ? 'videocam' : 'call' }}</mat-icon>
            <span>{{ ac.video ? 'Video call' : 'Call' }} in progress</span>
            <button mat-flat-button type="button" (click)="calls.accept(ac)">Join</button>
          </div>
        }
      }

      <div
        class="chat-wall-box chat-wall"
        [attr.data-wall]="wallUrl() ? 'photo' : theme.wallpaper()"
        [style.background-image]="wallUrl() ? wallImage() : null"
      >
        <div class="scroller" #scroller (scroll)="onScroll()">
          @if (hasOlder()) {
            <div class="older">
              <button mat-button type="button" (click)="loadOlder()" [disabled]="loadingOlder()">
                {{ loadingOlder() ? 'Loading…' : 'Load older messages' }}
              </button>
            </div>
          }
          @if (c.kind === 'direct') {
            <p class="chat-dm-note">Messages disappear 24 hours after they're sent.</p>
          }
          @if (!items().length && loaded() && canPost() && !c.is_archived && !soloChat()) {
            <p class="empty muted">No messages yet. Say hello!</p>
          }
          @for (it of items(); track it.key) {
            @if (it.type === 'day') {
              <div class="day" role="separator">
                <span>{{ it.label }}</span>
              </div>
            } @else if (it.type === 'unread') {
              <div class="chat-unread-line" role="separator"><span>New messages</span></div>
            } @else {
              @let m = it.msg!;
              @if (it.encryptionBoundary) {
                <div class="day" role="separator"><span>End-to-end encrypted</span></div>
              }
              @if (m.kind === 'system') {
                <div
                  class="system chat-message-body"
                  (contextmenu)="onContextMenu($event, m)"
                  (pointerdown)="pressStart($event, m)"
                  (pointerup)="pressEnd($event, m)"
                  (dblclick)="onDoubleClick($event, m)"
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
                      <button type="button" class="link" (click)="viewPoll(pollId)">
                        View poll
                      </button>
                    }
                    @if (volunteerOf(m); as v) {
                      @if (v.status === 'pending' && m.sender_id !== myId()) {
                        <span class="chat-volunteer-acts">
                          <button
                            mat-stroked-button
                            type="button"
                            [disabled]="answering()"
                            (click)="answerVolunteer(v.id, false)"
                          >
                            Decline
                          </button>
                          <button
                            mat-flat-button
                            type="button"
                            [disabled]="answering()"
                            (click)="answerVolunteer(v.id, true)"
                          >
                            Approve
                          </button>
                        </span>
                      } @else {
                        <strong class="chat-volunteer-status">
                          {{ volunteerLabel(v.status) }}
                        </strong>
                      }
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
                <div
                  class="msg"
                  [attr.data-mid]="m.id"
                  [class.flash]="flashId() === m.id"
                  [class.mine]="m.sender_id === myId()"
                  [class.grouped]="it.grouped"
                  [class.chat-in]="isFresh(m)"
                >
                  <span class="avatar">
                    @if (!it.grouped && m.sender_id !== myId()) {
                      <a
                        class="who"
                        [routerLink]="['/members', m.sender_id]"
                        [attr.aria-label]="'Profile of ' + senderName(m)"
                      >
                        <app-avatar
                          [appStoryTap]="m.sender_id"
                          [path]="sender(m)?.profile?.avatar_path ?? null"
                          [url]="sender(m)?.profile?.avatar_url ?? null"
                          [name]="senderName(m)"
                          [size]="32"
                          [presenceOf]="m.sender_id"
                        />
                      </a>
                    }
                  </span>
                  <div class="body">
                    <div
                      class="bubble chat-message-body"
                      [class.chat-bubble-big]="m.emoji_size && !m.deleted_at"
                      [class.deleted]="m.deleted_at"
                      [class.failed]="m.failed"
                      (contextmenu)="onContextMenu($event, m)"
                      (pointerdown)="pressStart($event, m)"
                      (pointerup)="pressEnd($event, m)"
                      (pointercancel)="pressEnd()"
                      (pointermove)="pressMove($event)"
                      (dblclick)="onDoubleClick($event, m)"
                    >
                      @if (burst() === m.id) {
                        <span class="chat-heart" aria-hidden="true">❤️</span>
                      }
                      @if (!it.grouped && m.sender_id !== myId()) {
                        <a class="sender" [routerLink]="['/members', m.sender_id]">
                          {{ senderName(m) }}
                        </a>
                      }
                      @if (m.deleted_at) {
                        <span class="muted"><em>Message deleted</em></span>
                      } @else {
                        @if (m.reply_to) {
                          @let q = quoted().get(m.reply_to);
                          <button
                            type="button"
                            class="chat-quote"
                            [disabled]="!q"
                            (click)="jumpTo(m.reply_to)"
                            (pointerdown)="$event.stopPropagation()"
                          >
                            <span class="chat-quote-who">{{ q ? quoteName(q) : '' }}</span>
                            <span class="chat-quote-text">
                              <app-emoji [value]="q ? quoteText(q) : 'Loading…'" />
                            </span>
                          </button>
                        }
                        @if (m.view_once && hiddenDone(m)) {
                          <!-- Sent by me, or already opened: the surprise is over. -->
                          <div class="chat-hidden done">
                            <span class="chat-hidden-eyes" aria-hidden="true">👀</span>
                            <span class="chat-hidden-text">
                              <strong>Disappearing surprise</strong>
                              <span>{{ hiddenLabel(m) }}</span>
                            </span>
                          </div>
                        } @else if (m.view_once || (m.gift && !giftOpened(m))) {
                          <!-- Disappearing photos look just like surprises until opened. -->
                          <button
                            type="button"
                            class="chat-gift"
                            [disabled]="m.pending || m.failed || !!openingGift()"
                            (click)="m.view_once ? openHidden(m) : unwrap(m)"
                            (pointerdown)="$event.stopPropagation()"
                            aria-label="Open the surprise"
                          >
                            <span class="chat-gift-box" aria-hidden="true">🎁</span>
                            <span>{{ openingGift() === m.id ? 'Opening…' : 'Tap to open' }}</span>
                          </button>
                        } @else if (isSealed(m)) {
                          <ng-template #richMessage let-item>
                            <!-- prettier-ignore -->
                            <span class="text" >@for (part of bodyParts({body:item.text, mentions:item.mentions}); track $index) {@if (part.mention) {<button type="button" class="chat-mention" [matMenuTriggerFor]="mentionMenu" [matMenuTriggerData]="{ id: part.userId }" (pointerdown)="$event.stopPropagation()" (click)="$event.stopPropagation()">{{ part.text }}</button>} @else if (part.url) {<img class="chat-cemoji" [src]="part.url" [alt]="part.text" [title]="part.text" draggable="false" />} @else if (part.href) {<a class="chat-link" [href]="part.href" target="_blank" rel="noopener noreferrer" (click)="$event.stopPropagation()" (dblclick)="$event.stopPropagation()">{{ part.text }}</a>} @else {{{ part.text }}}}</span>
                          </ng-template>
                          <app-sealed-message
                            [row]="m"
                            [openingChat]="!status() && !checkFailed()"
                            [needsRestore]="!!status() && !status()?.unlocked"
                            [class.chat-unwrapped]="m.gift"
                            (keys)="chatKeys()"
                            [rich]="richMessage"
                            [unplayed]="voiceUnplayed(m)"
                            [playedLabel]="voicePlayedLabel(m)"
                            (played)="voicePlayed(m)"
                            (stop)="stopLive(m)"
                          />
                        } @else {
                          @if (!isEncryptedText(m.body) && !it.grouped) {
                            <small class="chat-forwarded">Earlier · Unencrypted</small>
                          }
                          @if (m.forwarded) {
                            <span class="chat-forwarded">
                              <mat-icon aria-hidden="true">forward</mat-icon>
                              Forwarded
                            </span>
                          }
                          @if (locationOf(m); as loc) {
                            <app-location-card
                              [lat]="loc.lat"
                              [lng]="loc.lng"
                              [at]="loc.at"
                              [liveUntil]="m.live_until"
                              [mine]="m.sender_id === myId()"
                              (stop)="stopLive(m)"
                            />
                          }
                          @if (m.localPhotos?.length || photosOf(m).length) {
                            @if (voiceOf(m); as v) {
                              <app-voice-note
                                [path]="v.path"
                                [localUrl]="v.localUrl"
                                [duration]="v.duration"
                                [peaks]="v.peaks"
                                [unplayed]="voiceUnplayed(m)"
                                [playedLabel]="voicePlayedLabel(m)"
                                (played)="voicePlayed(m)"
                              />
                            } @else {
                              <app-chat-photos
                                [class.chat-unwrapped]="m.gift"
                                [photos]="photosOf(m)"
                                [local]="m.localPhotos ?? null"
                              />
                            }
                          }
                          @if (isEncryptedText(m.body)) {
                            <button
                              type="button"
                              class="chat-mention"
                              (pointerdown)="$event.stopPropagation()"
                              (click)="encryptedText(m)"
                              (dblclick)="$event.stopPropagation()"
                            >
                              <mat-icon inline>lock</mat-icon>
                              Open encrypted text
                            </button>
                          } @else if (m.emoji_size) {
                            <span class="chat-big" [attr.data-size]="m.emoji_size">
                              <app-emoji [value]="m.body" />
                            </span>
                          } @else if (m.body) {
                            <!-- prettier-ignore -->
                            <span class="text" [class.chat-cemoji-only]="onlyClubEmoji(m)">@for (part of bodyParts(m); track $index) {@if (part.mention) {<button type="button" class="chat-mention" [matMenuTriggerFor]="mentionMenu" [matMenuTriggerData]="{ id: part.userId }" (pointerdown)="$event.stopPropagation()" (click)="$event.stopPropagation()">{{ part.text }}</button>} @else if (part.url) {<img class="chat-cemoji" [src]="part.url" [alt]="part.text" [title]="part.text" draggable="false" />} @else if (part.href) {<a class="chat-link" [href]="part.href" target="_blank" rel="noopener noreferrer" (click)="$event.stopPropagation()" (dblclick)="$event.stopPropagation()">{{ part.text }}</a>} @else {{{ part.text }}}}</span>
                          }
                        }
                      }
                      @if (m.gift && !m.deleted_at && giftOpened(m)) {
                        @if (gambles().get(m.id); as g) {
                          @if (myBets().get(m.id); as b) {
                            <span class="chat-gamble-result" [class.won]="b.won">
                              🎲 {{ b.won ? 'You won +' + b.stake : 'You lost ' + b.stake }}
                            </span>
                          } @else if (g.created_by === myId()) {
                            <button
                              type="button"
                              class="chat-gamble-result"
                              (pointerdown)="$event.stopPropagation()"
                              (click)="showBets(g)"
                            >
                              🎲 Gamble · see bets
                            </button>
                          }
                        }
                      }
                      <span class="meta">
                        @if (m.expires_at && !m.deleted_at && !m.view_once) {
                          <span
                            class="chat-countdown"
                            [attr.aria-label]="'Disappears in ' + timeLeft(m)"
                            title="Self-destructing message"
                          >
                            <mat-icon inline aria-hidden="true">timer</mat-icon>
                            {{ timeLeft(m) }} ·
                          </span>
                        }
                        @let byOther = othersEdits().get(m.id);
                        @if ((m.edited_at || byOther) && !m.deleted_at) {
                          <button type="button" class="chat-edited" (click)="showEdits($event, m)">
                            @if (byOther) {
                              edited by {{ nameOf(byOther.editor) }}
                            } @else {
                              edited
                            }
                          </button>
                          ·
                        }
                        @if (m.waiting) {
                          <span class="chat-waiting">
                            <mat-icon inline aria-hidden="true">cloud_off</mat-icon>
                            Waiting for connection
                          </span>
                        } @else if (m.pending) {
                          <mat-icon inline aria-label="Sending">schedule</mat-icon>
                        } @else if (m.failed) {
                          <span class="failed-label">
                            {{
                              m.recipientsChanged
                                ? 'Not sent · Recipients changed'
                                : m.deliveryUnknown
                                  ? 'Delivery unconfirmed'
                                  : 'Not sent'
                            }}
                          </span>
                          @if (
                            !reviewed() && keysReady() && !isEncryptedText(m.body) && !c.is_archived
                          ) {
                            <button
                              type="button"
                              class="retry"
                              [disabled]="sealing()"
                              (click)="recoverFailed(m)"
                            >
                              Review
                            </button>
                          }
                          <button
                            type="button"
                            class="retry"
                            [disabled]="sealing()"
                            (click)="discardFailed(m)"
                          >
                            Discard
                          </button>
                        } @else {
                          <time>{{ time(m.created_at) }}</time>
                        }
                      </span>
                    </div>
                    @if (chips().get(m.id); as list) {
                      <ng-container
                        *ngTemplateOutlet="chipRow; context: { $implicit: list, m: m }"
                      />
                    }
                  </div>
                  @if (!m.deleted_at && !m.pending && !m.failed) {
                    <button
                      mat-icon-button
                      type="button"
                      class="more"
                      [class.hint]="m.id === reactHintId() || isEncryptedText(m.body)"
                      aria-label="React or more actions"
                      (click)="openActions(m)"
                    >
                      <mat-icon>add_reaction</mat-icon>
                    </button>
                  }
                </div>
              }
              @if (seenBy().get(m.id); as seen) {
                <button
                  type="button"
                  class="chat-seen"
                  aria-label="Who has seen this"
                  (click)="showSeen(m)"
                >
                  <app-people-row
                    [people]="seen"
                    title="Seen by"
                    [max]="5"
                    [size]="16"
                    [static]="true"
                  />
                </button>
              }
            }
          }
        </div>
      </div>

      @if (typers().length) {
        <app-typing-indicator [typers]="typers()" />
      }

      <ng-template #chipRow let-list let-m="m" let-system="system">
        <div
          class="reactions"
          [class.mine]="m.sender_id === myId() && !system"
          [class.system-r]="system"
        >
          <!-- One pill with the emojis together (like Messenger); tap it to see who reacted. -->
          <button
            type="button"
            class="chip gg-pop"
            [class.on]="chipMine(list)"
            [attr.aria-label]="chipLabel(list)"
            [matTooltip]="chipNames(list)"
            (click)="openReactions(m)"
          >
            @for (c of list.slice(0, 3); track c.emoji) {
              <app-emoji class="e" [value]="c.emoji" />
            }
            @if (chipTotal(list) > 1) {
              <span class="n">{{ chipTotal(list) }}</span>
            }
          </button>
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

      @if (recipient() && !status() && !checkFailed()) {
        <div class="opening muted" role="status">
          @if (slowCheck()) {
            Opening chat…
          }
        </div>
      } @else if (showKeyWarning()) {
        <button
          mat-button
          class="chat-notice"
          type="button"
          (click)="resolveNotice()"
          [disabled]="sealing() || startingKeys()"
        >
          {{ keyLabel() }}
        </button>
      }
      @if (scheduledCount(); as n) {
        <button type="button" class="chat-scheduled" (click)="openScheduled()">
          <mat-icon inline aria-hidden="true">schedule_send</mat-icon>
          {{ n }} scheduled {{ n === 1 ? 'message' : 'messages' }} · Review
        </button>
      }
      @if (!accessible()) {
        <p class="note muted">You no longer have access to this chat.</p>
      } @else if (!recipient()) {
        <p class="note muted">Only selected members can send messages in this chat.</p>
      } @else if (c.is_archived) {
        <p class="note muted">This channel is archived.</p>
      } @else if (canPost() && keysReady()) {
        @if (soloChat()) {
          <small class="empty muted" role="status">Only you are in this chat</small>
        }
        @if (showLegacyDraftRestore()) {
          <button
            mat-button
            type="button"
            [disabled]="restoringLegacyDraft()"
            (click)="restoreLegacyDraft()"
          >
            {{ restoringLegacyDraft() ? 'Restoring draft…' : 'Restore earlier draft' }}
          </button>
        }
        <form
          class="composer chat-composer"
          [class.chat-recording]="voice.active()"
          [formGroup]="form"
          (ngSubmit)="submit()"
        >
          @if (reviewed()) {
            <div class="chat-replying">
              <span class="chat-replying-text">Review before sending</span>
              <button mat-button type="button" [disabled]="sealing()" (click)="cancelReview()">
                Cancel
              </button>
            </div>
          }
          @if (voice.active()) {
            <!-- Recording a voice message: discard, timer + level, send. -->
            <div class="chat-voice-bar" role="group" aria-label="Recording a voice message">
              <button
                mat-icon-button
                type="button"
                (click)="cancelVoice()"
                aria-label="Discard voice message"
              >
                <mat-icon>delete</mat-icon>
              </button>
              <span class="chat-voice-dot" aria-hidden="true"></span>
              <span class="chat-voice-time" aria-live="off">
                {{ clock(voice.seconds()) }} / {{ clock(maxVoice) }}
              </span>
              <span class="chat-voice-level" aria-hidden="true">
                <span [style.inline-size.%]="voice.level() * 100"></span>
              </span>
              <button
                mat-icon-button
                type="button"
                class="chat-voice-send"
                (mousedown)="$event.preventDefault()"
                (click)="sendVoice()"
                aria-label="Send voice message"
              >
                <mat-icon>send</mat-icon>
              </button>
            </div>
          }
          @if (mentionOptions().length) {
            <app-mention-picker [people]="mentionOptions()" (pick)="pickMention($event)" />
          }
          @if (replyingTo(); as r) {
            <div class="chat-replying">
              <mat-icon aria-hidden="true">reply</mat-icon>
              <span class="chat-replying-text">
                <span class="chat-replying-who">Replying to {{ quoteName(r, true) }}</span>
                <span class="chat-replying-quote"><app-emoji [value]="quoteText(r)" /></span>
              </span>
              <button
                mat-icon-button
                type="button"
                aria-label="Cancel reply"
                [disabled]="sealing()"
                (click)="cancelReply()"
              >
                <mat-icon>close</mat-icon>
              </button>
            </div>
          }
          @if (timerLabel(); as t) {
            <div class="chat-replying chat-timer-on" role="status">
              <mat-icon aria-hidden="true">timer</mat-icon>
              <span class="chat-replying-text">
                <span class="chat-replying-who">Self-destructing messages</span>
                <span class="chat-replying-quote">Gone for everyone {{ t }} after sending</span>
              </span>
              <button
                mat-icon-button
                type="button"
                aria-label="Turn off self-destructing messages"
                [disabled]="sealing()"
                (click)="setTimer(null)"
              >
                <mat-icon>close</mat-icon>
              </button>
            </div>
          }
          @if (picked().length) {
            <div class="picked">
              @for (p of picked(); track p.url; let i = $index) {
                <span class="thumb">
                  @if (p.audio) {
                    <mat-icon aria-label="Voice note">mic</mat-icon>
                  } @else {
                    <img [src]="p.url" alt="" />
                  }
                  @if (p.video) {
                    <mat-icon class="chat-thumb-play" aria-hidden="true">play_circle</mat-icon>
                  }
                  <button
                    type="button"
                    class="unpick"
                    [disabled]="sealing()"
                    (click)="unpick(i)"
                    [attr.aria-label]="
                      p.audio
                        ? 'Remove voice note'
                        : (p.video ? 'Remove video ' : 'Remove photo ') + (i + 1)
                    "
                  >
                    <mat-icon>close</mat-icon>
                  </button>
                </span>
              }
              @if (!pickedAudio()) {
                <div class="wrap-chips" role="group" aria-label="How to send">
                  @if (!pickedVideo()) {
                    <button
                      type="button"
                      class="wrap-chip"
                      [class.on]="wrapMode() === 'hidden'"
                      [attr.aria-pressed]="wrapMode() === 'hidden'"
                      (click)="toggleWrap('hidden')"
                    >
                      👀 Disappearing surprise ({{ hiddenSeconds }}s)
                    </button>
                  }
                  <button
                    type="button"
                    class="wrap-chip"
                    [class.on]="wrapMode() === 'gift'"
                    [attr.aria-pressed]="wrapMode() === 'gift'"
                    (click)="toggleWrap('gift')"
                  >
                    🎁 Surprise
                  </button>
                  <button
                    type="button"
                    class="wrap-chip"
                    [class.on]="wrapMode() === 'gamble'"
                    [attr.aria-pressed]="wrapMode() === 'gamble'"
                    (click)="toggleWrap('gamble')"
                  >
                    🎲 Gamble
                  </button>
                </div>
              }
            </div>
          }
          @if (wrapMode() === 'gamble' && timer()) {
            <p class="chat-preparing" role="status">
              Turn off the self-destruct timer to send a gamble.
            </p>
          }
          @if (wrapMode() === 'hidden' && timer()) {
            <p class="chat-preparing" role="status">
              Turn off the self-destruct timer to send a disappearing photo.
            </p>
          }
          @if (videoProgress() !== null) {
            <p class="chat-preparing" aria-live="polite">
              Preparing video… {{ round((videoProgress() ?? 0) * 100) }}%
            </p>
          }
          <input
            #photoInput
            type="file"
            accept="image/*,video/*"
            multiple
            hidden
            (change)="onPhotosPicked($event)"
          />
          <!-- While typing, the photo/poll buttons fold into one ">" that opens them again. -->
          @if (toolsFolded()) {
            <button
              mat-icon-button
              type="button"
              class="tools-btn"
              (mousedown)="$event.preventDefault()"
              (click)="toolsOpen.set(true)"
              aria-label="More: polls, camera, photos and voice"
            >
              <mat-icon>chevron_right</mat-icon>
            </button>
          } @else {
            <!-- Chat options, camera, gallery and voice. -->
            <button
              mat-icon-button
              type="button"
              class="plus-btn"
              [matMenuTriggerFor]="plusMenu"
              [disabled]="sealing() || sharingLocation()"
              aria-label="More chat options"
            >
              <mat-icon>add_circle</mat-icon>
            </button>
            <mat-menu #plusMenu="matMenu" yPosition="above">
              @if (c.kind !== 'direct') {
                <button mat-menu-item type="button" (click)="newPoll()">
                  <mat-icon>ballot</mat-icon>
                  <span>Poll (unencrypted)</span>
                </button>
              }
              <button mat-menu-item type="button" (click)="openClubEmoji()">
                <mat-icon>add_reaction</mat-icon>
                <span>Club emoji</span>
              </button>
              <button mat-menu-item type="button" (click)="shareLocation(null)">
                <mat-icon>location_on</mat-icon>
                <span>Send my location</span>
              </button>
              <button mat-menu-item type="button" (click)="shareLocation(15)">
                <mat-icon>share_location</mat-icon>
                <span>Share live location · 15 min</span>
              </button>
              <button mat-menu-item type="button" (click)="shareLocation(60)">
                <mat-icon>share_location</mat-icon>
                <span>Share live location · 1 hour</span>
              </button>
              <button mat-menu-item type="button" (click)="openScheduled(false)">
                <mat-icon>schedule_send</mat-icon>
                <span>Schedule message</span>
              </button>
              <button mat-menu-item type="button" [matMenuTriggerFor]="timerMenu">
                <mat-icon>timer</mat-icon>
                <span>Self-destructing message</span>
              </button>
            </mat-menu>
            <mat-menu #timerMenu="matMenu">
              @for (t of timers; track t.secs) {
                <button mat-menu-item type="button" (click)="setTimer(t.secs)">
                  <mat-icon>
                    {{ timer() === t.secs ? 'radio_button_checked' : 'radio_button_unchecked' }}
                  </mat-icon>
                  <span>Gone after {{ t.label }}</span>
                </button>
              }
              @if (timer()) {
                <button mat-menu-item type="button" (click)="setTimer(null)">
                  <mat-icon>timer_off</mat-icon>
                  <span>Turn off</span>
                </button>
              }
            </mat-menu>
            <button
              mat-icon-button
              type="button"
              class="camera-btn"
              (click)="openCameraPicker()"
              [disabled]="sealing() || picked().length >= 2 || preparing()"
              aria-label="Camera: take a photo or a video"
            >
              <mat-icon>photo_camera</mat-icon>
            </button>
            <button
              mat-icon-button
              type="button"
              class="photo-btn"
              (click)="photoInput.click()"
              [disabled]="sealing() || picked().length >= 2 || preparing()"
              aria-label="Photos and videos from the gallery"
            >
              <mat-icon>photo_library</mat-icon>
            </button>
            @if (canVoice) {
              <button
                mat-icon-button
                type="button"
                class="mic-btn"
                (click)="startVoice()"
                [disabled]="
                  sealing() || !!reviewed() || !!bodyValue() || picked().length > 0 || preparing()
                "
                aria-label="Record a voice message"
              >
                <mat-icon>mic</mat-icon>
              </button>
            }
          }
          <textarea
            #box
            formControlName="body"
            rows="1"
            maxlength="4000"
            [attr.aria-label]="'Encrypted message to ' + c.name"
            placeholder="Message"
            [readonly]="sealing() || restoringLegacyDraft()"
            autocomplete="off"
            spellcheck="false"
            [attr.enterkeyhint]="touchKeyboard ? 'enter' : 'send'"
            (keydown.enter)="onEnter($event)"
            (keydown.escape)="mentionQuery.set(null)"
            (input)="
              replaceSmileys();
              autosize();
              onMentionInput();
              onTyping();
              saveDraft();
              toolsOpen.set(false)
            "
            (click)="onMentionInput()"
          ></textarea>
          <!-- mousedown: keep the focus (and the phone keyboard) in the message box -->
          @if (canSubmit() || sealing()) {
            <button
              mat-icon-button
              type="submit"
              (mousedown)="$event.preventDefault()"
              [disabled]="!canSubmit()"
              [attr.aria-label]="sealing() ? 'Encrypting' : 'Send'"
            >
              <mat-icon>{{ sealing() ? 'schedule' : 'send' }}</mat-icon>
            </button>
          } @else {
            <!-- Nothing typed: one tap sends your quick emoji; long-press picks another. -->
            <!-- Tap: send it. Hold: it inflates; let go to send it big (change it in ⋮). -->
            @if (inflate(); as s) {
              <span class="chat-inflate" [style.--s]="s" aria-hidden="true">
                <app-emoji [value]="quickEmoji()" />
              </span>
            }
            <button
              mat-icon-button
              type="button"
              class="quick-emoji"
              [class.custom]="quickIsClub()"
              (mousedown)="$event.preventDefault()"
              (pointerdown)="holdStart($event)"
              (pointerup)="holdEnd()"
              (pointerleave)="holdCancel()"
              (pointercancel)="holdCancel()"
              (contextmenu)="$event.preventDefault()"
              (click)="quickClick()"
              [attr.aria-label]="'Send ' + quickEmoji() + '. Hold to send it bigger'"
            >
              <app-emoji aria-hidden="true" [value]="quickEmoji()" />
            </button>
          }
        </form>
      } @else if (!canPost()) {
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
      /* Reaches 10px into the page's 16px bottom padding: the message bar keeps a small,
         even 6px gap above and below the message box. */
      block-size: calc(100dvh - var(--app-chrome-block-size, 160px) + 10px);
      margin-block-end: -10px;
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
    @media (max-width: 540px) {
      .head {
        gap: 0;
      }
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
    .title h1 > mat-icon {
      flex: 0 0 24px;
    }
    .title h1 .name,
    .title p,
    .polls-head .grow {
      min-inline-size: 0;
      overflow: hidden;
      text-overflow: ellipsis;
      white-space: nowrap;
    }
    .muted-badge {
      display: inline-flex;
      flex: none;
      align-items: center;
      gap: 2px;
      padding: 2px 8px 2px 6px;
      border: none;
      border-radius: 10px;
      background: var(--mat-sys-tertiary-container);
      color: var(--mat-sys-on-tertiary-container);
      font: var(--mat-sys-label-medium);
      cursor: pointer;
    }
    .unpick mat-icon,
    .muted-badge mat-icon {
      font-size: 16px;
      inline-size: 16px;
      block-size: 16px;
    }
    .expiry mat-icon {
      font-size: 14px;
      inline-size: 14px;
      block-size: 14px;
      vertical-align: -2px;
    }
    .title p {
      margin: 0;
      font: var(--mat-sys-body-small);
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
    /* A few messages sit at the bottom, just above the message box (in view with the keyboard
       open), not at the top. */
    .scroller::before {
      content: '';
      margin-block-start: auto;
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
      -webkit-touch-callout: none;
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
      flex-wrap: wrap;
      justify-self: end;
      display: flex;
      align-items: center;
      gap: 4px;
      font: var(--mat-sys-label-small);
      opacity: 0.7;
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
    }
    .mine .bubble,
    .chip.on {
      background: var(--mat-sys-primary-container);
      color: var(--mat-sys-on-primary-container);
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
      display: flex;
      flex-wrap: wrap;
      align-items: flex-end;
      gap: 4px;
      padding-block-start: 6px;
      border-block-start: 1px solid var(--mat-sys-outline-variant);
    }
    .picked {
      flex-basis: 100%;
      display: flex;
      flex-wrap: wrap;
      align-items: center;
      gap: 8px;
      padding-block-end: 4px;
    }
    .thumb {
      position: relative;
      inline-size: 64px;
      block-size: 64px;
      border-radius: 10px;
      overflow: hidden;
      background: var(--mat-sys-surface-container-highest);
    }
    .thumb img {
      inline-size: 100%;
      block-size: 100%;
      object-fit: cover;
    }
    .unpick {
      position: absolute;
      inset-block-start: 2px;
      inset-inline-end: 2px;
      display: grid;
      place-items: center;
      inline-size: 22px;
      block-size: 22px;
      padding: 0;
      border: none;
      border-radius: 50%;
      background: var(--mat-sys-inverse-surface);
      color: var(--mat-sys-inverse-on-surface);
      cursor: pointer;
    }
    textarea {
      flex: 1;
      min-inline-size: 0;
      box-sizing: border-box;
      block-size: 40px;
      resize: none;
      max-block-size: 160px;
      padding: 7px 14px;
      line-height: 24px;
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
    .opening {
      min-block-size: 52px;
      display: grid;
      place-items: center;
    }
    .chat-notice {
      block-size: auto;
      min-block-size: 44px;
      overflow-wrap: anywhere;
      padding-block: 8px;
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
  private readonly scores = inject(ScoresData);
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
  /** Opened from the chat bubble, on top of another page: back closes it instead. */
  readonly overlay = input(false);
  readonly closed = output<void>();
  /** ?m=<message id>: open the chat at that message (from search). */
  readonly m = input<string | undefined>();
  /** From a notification's Reply button: reply to this message. */
  readonly reply = input<string | undefined>();

  private readonly scroller = viewChild<ElementRef<HTMLElement>>('scroller');
  private readonly box = viewChild<ElementRef<HTMLTextAreaElement>>('box');

  protected readonly channel = signal<Channel | null>(null);
  protected readonly messages = signal<Row[]>([]);

  /** Admins: empty the Announcements chat (messages and their files). */
  protected async clearChat(): Promise<void> {
    const c = this.channel();
    const me = this.composerOwner();
    if (!me || c?.kind !== 'announcements') return;
    const session = this.chatSession();
    const active = () => this.chatSession() === session && this.composerOwner() === me;
    const ok = await confirmAction(this.dialog, {
      title: 'Clear Announcements?',
      message:
        'All posted messages and files will be deleted for everyone. Drafts and queued messages will stay on this device.',
      confirmLabel: 'Clear chat',
      destructive: true,
    });
    if (!ok || !active()) return;
    try {
      const posted = new Set(this.loadedPosts().map((row) => row.id));
      await this.data.clearChannel(c.id, me);
      if (!active()) return;
      // The clear succeeded even if we lost connectivity before rechecking later arrivals.
      this.pruneClearedPosts(posted);
      this.notify.success('Announcements cleared');
      void this.checkForClearedMessages(c.id, true);
    } catch (e) {
      if (active()) this.notify.error(e, 'Could not clear the chat.');
    }
  }
  /** Pinned messages (newest pin first), also ones older than what's loaded. */
  protected readonly pins = signal<Message[]>([]);
  protected readonly pinIndex = signal(0);
  protected readonly pinShown = computed(() => {
    const list = this.pins();
    return list.length ? list[this.pinIndex() % list.length] : null;
  });
  protected readonly members = signal<Map<string, MemberRow>>(new Map());
  protected readonly notFound = signal(false);
  protected readonly loadError = signal(false);
  protected readonly loaded = signal(false);
  protected readonly hasOlder = signal(false);
  protected readonly loadingOlder = signal(false);
  protected readonly connected = signal(true);
  protected readonly newBelow = signal(false);
  private readonly secure = inject(SealedChatService);
  protected readonly isSealed = isSealed;
  protected readonly sealing = signal(false);
  protected readonly status = signal<KeyStatus | null>(null);
  protected readonly keysReady = computed(() => {
    const keys = this.status();
    return (
      this.recipient() &&
      !!keys?.unlocked &&
      !keys.peers.some((p) => p.changed) &&
      (this.channel()?.kind !== 'direct' || (keys.peers.length === 1 && canReceive(keys.peers[0])))
    );
  });
  protected readonly startingKeys = signal(false);
  protected readonly slowCheck = signal(false);
  protected readonly checkFailed = signal(false);
  protected readonly soloChat = computed(() => {
    const room = this.room();
    return (
      !!room &&
      room.kind !== 'direct' &&
      !room.is_archived &&
      this.canPost() &&
      this.keysReady() &&
      this.status()?.peers.length === 0
    );
  });
  protected readonly showKeyWarning = computed(() => {
    const status = this.status();
    return (
      this.recipient() &&
      (status ? !this.keysReady() || status.peers.some((p) => !canReceive(p)) : this.checkFailed())
    );
  });
  protected readonly keyLabel = computed(() => {
    const status = this.status();
    if (!status) return 'Couldn’t open chat · Retry';
    if (status.setupPending || !status.registered) return 'Couldn’t finish chat setup · Retry';
    if (!status.unlocked) return 'Restore chats on this device';
    if (status.peers.some((p) => p.changed)) return 'Security key changed · Verify before sending';
    if (this.channel()?.kind === 'direct' && !this.keysReady())
      return 'Ask ' + (this.peer()?.name ?? 'the other person') + ' to open GangGang · Retry';
    const missing = status.peers.filter((p) => !canReceive(p));
    if (missing.length && missing.length === status.peers.length)
      return 'Only you can read new messages';
    if (missing.length) {
      const first = this.person(missing[0].user);
      return (
        (missing.length === 1 && first
          ? first.name
          : missing.length + (missing.length === 1 ? ' member' : ' members')) +
        ' can’t read new messages'
      );
    }
    return '';
  });

  private readonly waitingForContact = computed(() => {
    const status = this.status();
    return (
      this.channel()?.kind === 'direct' &&
      !!status?.unlocked &&
      this.recipient() &&
      !this.keysReady() &&
      !status.peers.some((p) => p.changed)
    );
  });

  protected async resolveNotice() {
    const status = this.status();
    if (!status?.registered || status.setupPending || this.waitingForContact())
      await this.refreshKeys();
    else await this.chatKeys();
  }

  /** The message the next one replies to. */
  protected readonly replyingTo = signal<Row | null>(null);
  /** Replied-to messages that aren't loaded (fetched once). */
  private readonly extraQuoted = signal(new Map<string, Row>());
  private readonly excerpts = signal(
    new Map<string, { row: Message; text: string; user: string; revision: number }>(),
  );
  private readonly fetchingQuoted = new Set<string>();
  private readonly clearedMessages = new Set<string>();
  private historyRevision = 0;
  private rejoining: 'pending' | 'loading' | null = null;
  private clearCheck?: { session: ReturnType<ChannelPage['chatSession']> };
  private readonly host = inject<ElementRef<HTMLElement>>(ElementRef);
  /** Briefly highlights a message after jumping to it from a quote. */
  protected readonly flashId = signal<string | null>(null);
  protected readonly quoted = computed(() => {
    const map = new Map(this.extraQuoted());
    for (const m of this.messages()) map.set(m.id, m);
    return map;
  });
  protected readonly photosOf = photosOf;
  /** Photos chosen for the next message (max 2). */
  protected readonly picked = signal<Picked[]>([]);
  /** How picked photos go: as they are, hidden (seen once for 3 s) or wrapped as a present. */
  protected readonly wrapMode = signal<'none' | 'hidden' | 'gift' | 'gamble'>('none');
  protected readonly gambles = signal<ReadonlyMap<string, Gamble>>(new Map());
  protected readonly myBets = signal<ReadonlyMap<string, GambleBet>>(new Map());
  private readonly freeOpened = signal<ReadonlySet<string>>(new Set());
  protected readonly openingGift = signal<string | null>(null);
  private readonly checkedGifts = new Set<string>();
  protected readonly hiddenSeconds = HIDDEN_SECONDS;
  protected readonly pickedAudio = computed(() => this.picked().some((p) => !!p.audio));
  protected readonly pickedVideo = computed(() => this.picked().some((p) => !!p.video));
  /** Messages edited by someone other than their author: who and when (never your own). */
  protected readonly othersEdits = signal<ReadonlyMap<string, { editor: string; at: string }>>(
    new Map(),
  );
  /** Surprises opened while in this chat (wrapped again when you come back). */
  protected readonly unwrapped = signal<ReadonlySet<string>>(new Set());
  protected readonly preparing = signal(false);
  protected readonly live = inject(LiveLocationService);
  private readonly clubEmoji = inject(ClubEmojiService);

  /** Voice message recorder (one at a time). */
  protected readonly voice = new VoiceRecorder();
  protected readonly canVoice = canRecordVoice();
  protected readonly maxVoice = MAX_VOICE_SECONDS;
  /** 0–1 while a picked video is being shrunk. */
  protected readonly videoProgress = signal<number | null>(null);
  protected readonly round = Math.round;
  protected readonly bodyValue = signal('');
  /** Photo/poll buttons shown again while typing (the ">" button). */
  protected readonly toolsOpen = signal(false);
  protected readonly toolsFolded = computed(() => !!this.bodyValue().trim() && !this.toolsOpen());
  /** Your one-tap emoji (saved on this device). */
  protected readonly quickEmoji = signal(localStorage.getItem(QUICK_EMOJI_KEY) || '👍');
  /** The quick emoji is a club emoji picture (:name:) rather than an emoji character. */
  protected readonly quickIsClub = computed(() => /^:[\w-]+:$/.test(this.quickEmoji()));
  protected readonly canSubmit = computed(
    () =>
      this.canPost() &&
      this.keysReady() &&
      !this.sealing() &&
      !this.preparing() &&
      (!!this.bodyValue().trim() || this.picked().length > 0),
  );
  /** Others typing right now, in the order they started. */
  protected readonly typingIds = signal<string[]>([]);
  protected readonly typers = computed<Typer[]>(() =>
    this.typingIds().map((id) => {
      const m = this.members().get(id);
      return {
        id,
        name: this.nameOf(id),
        avatarPath: m?.profile.avatar_path ?? null,
        avatarUrl: m?.profile.avatar_url ?? null,
      };
    }),
  );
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

  protected readonly isEncryptedText = isEncryptedText;
  // A new account or route invalidates pending work.
  private readonly channelId = computed(() => this.channel()?.id);
  private readonly chatSession = computed(() => ({
    user: this.myId(),
    channel: this.channelId(),
    slug: this.slug(),
    club: this.club.clubId(),
  }));

  // Auth and route signals change before the effect that clears the old form runs.
  private openedSession: ReturnType<typeof this.chatSession> | null = null;

  private composerOwner(): string | null {
    if (this.destroyRef.destroyed || this.openedSession !== this.chatSession()) return null;
    return this.openedSession.user;
  }

  private pendingShare: Shared | null = null;
  protected readonly reviewed = signal<Row | null>(null);
  private previousTimer: number | null = null;
  private keyRequest = 0;
  protected readonly restoringLegacyDraft = signal(false);
  private canRestoreDraft() {
    return (
      !this.form.controls.body.value &&
      !this.sealing() &&
      !this.reviewed() &&
      !this.voice.active() &&
      !this.preparing() &&
      !this.picked().length
    );
  }

  protected showLegacyDraftRestore(): boolean {
    const user = this.composerOwner(),
      channel = this.channelId();
    return (
      !!user &&
      !!channel &&
      !this.replyingTo() &&
      this.canRestoreDraft() &&
      this.secure.hasLegacyDraft(user, channel)
    );
  }

  protected async restoreLegacyDraft() {
    const user = this.composerOwner(),
      channel = this.channelId();
    if (!user || !channel || this.restoringLegacyDraft() || !this.showLegacyDraftRestore()) return;
    const session = this.chatSession();
    const current = () => !this.destroyRef.destroyed && session === this.chatSession();
    const active = () =>
      current() &&
      this.keysReady() &&
      this.canPost() &&
      this.canRestoreDraft() &&
      !this.replyingTo();
    if (!active()) return;
    this.restoringLegacyDraft.set(true);
    let reread = false;
    try {
      const readers = this.readersForDraft(this.status());
      const text = await this.secure.restoreLegacyDraft(user, channel, active, readers);
      if (!active()) return;
      if (text) {
        this.draftAudience = readers;
        this.form.controls.body.setValue(text);
        afterNextRender(() => this.autosize(), { injector: this.injector });
      } else {
        reread = true;
      }
    } catch (e) {
      if (current()) this.notify.error(e, 'Could not restore the earlier draft.');
    } finally {
      this.restoringLegacyDraft.set(false);
    }
    if (reread && active()) await this.refreshKeys();
  }

  private async invalidateComposer(user: string, revision: number) {
    // Close the editor immediately, even when the roster RPC is offline.
    const session = this.chatSession();
    this.rememberDraftAudience();
    this.status.set(null);
    this.acknowledged = null;
    this.checkFailed.set(false);
    ++this.keyRequest;
    const present = await this.secure.hasLocalKeys(user).catch(() => false);
    if (
      this.destroyRef.destroyed ||
      revision !== this.secure.revision() ||
      session !== this.chatSession()
    )
      return;
    if (!present) {
      this.form.reset();
      this.clearPicked();
      this.replyingTo.set(null);
      this.mentionIds.clear();
      this.mentionQuery.set(null);
      this.timer.set(null);
      this.pendingShare = null;
    }
    await this.refreshKeys();
  }

  private async refreshKeys(background = false) {
    if (!this.recipient()) return;
    const request = ++this.keyRequest;
    this.checkFailed.set(false);
    const user = this.composerOwner(),
      channel = this.channelId();
    if (!user || !channel) return;
    const session = this.chatSession();
    try {
      if (
        (!this.status()?.registered || this.status()?.setupPending) &&
        this.club.membership()?.user_id === user &&
        this.club.hasAccess()
      ) {
        this.startingKeys.set(true);
        // Share the shell's in-flight setup. If setup failed we can still
        // display existing history and offer manual recovery in Chat keys.
        await this.secure.ensureChatKey(user).catch(() => {});
        if (
          this.destroyRef.destroyed ||
          request !== this.keyRequest ||
          session !== this.chatSession()
        )
          return;
      }
      const keys = await this.secure.inspect(user, channel);
      if (
        !this.destroyRef.destroyed &&
        request === this.keyRequest &&
        session === this.chatSession()
      ) {
        // A shared link must wait for the encrypted draft, even when key
        // setup or recovery happens after the channel first opens.
        if (
          keys.unlocked &&
          !background &&
          this.canRestoreDraft() &&
          !this.restoringLegacyDraft()
        ) {
          const draft = await this.secure.readComposerDraft(user, channel).catch(() => null);
          if (
            request !== this.keyRequest ||
            session !== this.chatSession() ||
            this.destroyRef.destroyed
          )
            return;
          if (draft === null) {
            this.notify.error(
              null,
              'Could not open your saved draft. Check your chat keys before typing a new one.',
            );
          } else if (this.canRestoreDraft()) {
            const shared = this.pendingShare;
            this.pendingShare = null;
            const combined = [draft.text, shared?.text].filter(Boolean).join(' ');
            if (combined) {
              this.draftAudience = draft.readers ?? this.readersForDraft(keys);
              this.form.controls.body.setValue(combined);
              if (shared?.text && !containsChatKey(combined)) this.saveDraft();
              afterNextRender(() => this.autosize(), { injector: this.injector });
            }
            if (shared?.files.length) void this.addFiles(shared.files);
          }
        }
        this.applyStatus(keys);
      }
    } catch {
      // Polling for a new group member must not erase a usable offline
      // composer. The server still checks the exact roster before delivery.
      if (
        !background &&
        !this.destroyRef.destroyed &&
        request === this.keyRequest &&
        session === this.chatSession()
      ) {
        this.checkFailed.set(true);
        this.rememberDraftAudience();
        this.acknowledged = null;
        this.status.set(null);
      }
    } finally {
      if (request === this.keyRequest && session === this.chatSession())
        this.startingKeys.set(false);
    }
  }

  private refreshMissingKeys() {
    const keys = this.status();
    if (this.startingKeys() || this.sealing() || navigator.onLine === false) return;
    if (!keys?.registered || keys.setupPending) {
      void this.refreshKeys();
    } else if (
      this.waitingForContact() ||
      (keys.unlocked && keys.peers.some((peer) => !canReceive(peer)))
    ) {
      // A member's first sign-in publishes their identity and then the device keys.
      // Refresh both steps in open groups as well as waiting direct chats.
      void this.refreshKeys(this.keysReady());
    }
  }

  protected async chatKeys() {
    if (this.sealing() || !this.recipient()) return;
    if (this.status()?.setupPending) {
      await this.refreshKeys();
      if (this.status()?.unlocked || this.destroyRef.destroyed) return;
    }
    const user = this.composerOwner(),
      channel = this.channelId();
    if (!user || !channel) return;
    const session = this.chatSession();
    const active = () => !this.destroyRef.destroyed && this.chatSession() === session;
    const { ChatKeysDialog } = await import('./chat-keys.dialog');
    if (!active()) return;
    const data: ChatKeysData = {
      user,
      channel,
      active,
      nameOf: (id) => this.nameOf(id),
    };
    const ref = this.dialog.open(ChatKeysDialog, {
      data,
      autoFocus: 'dialog',
      width: '460px',
      maxWidth: '95vw',
    });
    const unregister = this.destroyRef.onDestroy(() => ref.close());
    await firstValueFrom(ref.afterClosed());
    unregister();
    if (active()) await this.refreshKeys();
    if (active()) this.retryHistory();
  }

  private retryHistory() {
    for (const bubble of this.sealedMessages()) bubble.retryHistory();
  }

  protected async encryptedText(message: Message): Promise<void> {
    const channel = this.channel();
    const userId = this.composerOwner();
    if (!channel || !userId) return;
    const session = this.chatSession();
    const active = () =>
      !this.destroyRef.destroyed &&
      session === this.chatSession() &&
      this.items().some(
        ({ msg }) =>
          msg &&
          msg.id === message.id &&
          !msg.deleted_at &&
          msg.body === message.body &&
          msg.sender_id === message.sender_id &&
          msg.client_id === message.client_id &&
          msg.channel_id === channel.id,
      );
    const { EncryptedTextDialog } = await import('./encrypted-text.dialog');
    if (!active()) return;
    const ref = this.dialog.open<EncryptedTextDialog, EncryptedTextData>(EncryptedTextDialog, {
      width: '460px',
      maxWidth: '95vw',
      data: {
        name: this.peer()?.name ?? channel.name,
        message,
        active,
      },
    });
    const guard = effect(
      () => {
        if (!active()) ref.close();
      },
      { injector: this.injector },
    );
    const unregister = this.destroyRef.onDestroy(() => ref.close());
    await firstValueFrom(ref.afterClosed());
    guard.destroy();
    unregister();
  }

  protected readonly myId = computed(() => this.auth.user()?.id ?? null);
  protected readonly muted = computed(
    () => this.chat.channels()?.find((c) => c.id === this.channel()?.id)?.muted ?? false,
  );
  /** Admins and the creator can change a channel, except the club's own four. */
  protected readonly canManage = computed(() => {
    const c = this.channel();
    if (!c || isProtectedChannel(c) || this.club.membership()?.status !== 'active') return false;
    return this.club.isAdmin() || c.created_by === this.myId();
  });
  /** Channel photo: anyone in the club (not on private 1-to-1 chats). */
  protected readonly canSetPhoto = computed(() => {
    const c = this.channel();
    return !!c && c.kind !== 'direct' && this.club.membership()?.status === 'active';
  });
  private readonly avatarUrls = inject(AvatarUrlService);

  protected async viewChannelPhoto(): Promise<void> {
    const path = this.channel()?.photo_path;
    const url = path ? await this.avatarUrls.url(path) : null;
    if (url) openPhotoViewer(this.dialog, [url]);
  }

  protected pickedChannelPhoto(e: Event): void {
    const input = e.target as HTMLInputElement;
    const file = input.files?.[0] ?? null;
    input.value = '';
    if (file) void this.changeChannelPhoto(file);
  }

  protected async changeChannelPhoto(file: File | null): Promise<void> {
    const c = this.channel();
    const me = this.myId();
    if (!c || !me) return;
    try {
      const path = await this.data.setChannelPhoto(c, me, file);
      this.channel.set({ ...c, photo_path: path });
      this.notify.success(path ? 'Channel photo updated' : 'Channel photo removed');
    } catch (err) {
      this.notify.error(err, 'Could not change the channel photo.');
    }
  }

  // ------------------------------------------------------------- wallpaper photo
  /** Anyone in the chat can set its wallpaper photo (everyone sees it). */
  protected readonly canSetWall = computed(
    () => !!this.channel() && this.club.membership()?.status === 'active',
  );
  protected readonly wallUrl = signal<string | null>(null);
  /** A light scrim over the photo keeps messages readable in both themes. */
  protected readonly wallImage = computed(
    () =>
      `linear-gradient(color-mix(in srgb, var(--mat-sys-surface) 45%, transparent), color-mix(in srgb, var(--mat-sys-surface) 45%, transparent)), url("${this.wallUrl()}")`,
  );
  private readonly wallPath = computed(() => this.channel()?.wallpaper_path ?? null);
  private readonly wallEffect = effect(() => {
    const path = this.wallPath();
    if (!path) {
      this.wallUrl.set(null);
      return;
    }
    void this.avatarUrls.url(path).then((u) => {
      if (this.wallPath() === path) this.wallUrl.set(u);
    });
  });

  protected pickedWallpaper(e: Event): void {
    const input = e.target as HTMLInputElement;
    const file = input.files?.[0] ?? null;
    input.value = '';
    if (file) void this.changeWallpaper(file);
  }

  protected async changeWallpaper(file: File | null): Promise<void> {
    const c = this.channel();
    const me = this.composerOwner();
    if (!c || !me) return;
    const session = this.chatSession();
    const active = () => this.chatSession() === session && this.composerOwner() === me;
    if (file) {
      const ok = await confirmAction(this.dialog, {
        title: 'Share this wallpaper?',
        message:
          'Wallpapers are stored without chat encryption. Other club members can access this photo, even if this chat is private.',
        confirmLabel: 'Share wallpaper',
      });
      if (!ok || !active()) return;
    }
    try {
      const path = await this.data.setChannelWallpaper(c, me, file);
      if (!active()) return;
      this.channel.update((current) => current && { ...current, wallpaper_path: path });
      this.notify.success(path ? 'Wallpaper updated for everyone' : 'Wallpaper removed');
    } catch (err) {
      if (active()) this.notify.error(err, 'Could not change the wallpaper.');
    }
  }

  protected readonly presence = inject(PresenceService);
  private readonly router = inject(Router);
  private readonly share = inject(ShareService);
  protected readonly theme = inject(ThemeService);
  protected readonly calls = inject(CallService);
  /** A call running in this chat right now. */
  protected readonly activeCall = computed(() => {
    const id = this.channel()?.id;
    return id ? (this.calls.active().get(id) ?? null) : null;
  });

  protected call(video: boolean): void {
    const c = this.channel();
    if (!c) return;
    void this.calls.start(c.id, video, this.peer()?.name ?? c.name);
  }
  /** When each person last read this channel. */
  private readonly readStates = signal<ReadonlyMap<string, number>>(new Map());
  /** Picked members of a private channel (null for channels open to everyone). */
  private readonly pickedIds = signal<ReadonlySet<string> | null>(null);

  /** Can this member see the channel (everyone, or picked for a private one)? */
  private inChannel(userId: string): boolean {
    const picked = this.pickedIds();
    return this.members().has(userId) && (!picked || picked.has(userId));
  }

  protected person(userId: string): Person | null {
    const m = this.members().get(userId);
    return m
      ? {
          id: userId,
          name: displayName(m.profile),
          avatarPath: m.profile.avatar_path,
          avatarUrl: m.profile.avatar_url,
        }
      : null;
  }

  /** The other person in a private chat. */
  /** "Active 5 minutes ago" for the other person in a private chat. */
  protected readonly peerActive = computed(() => {
    const text = this.presence.activeText(this.peer()?.id);
    const phone = this.presence.reachableText(this.peer()?.id);
    return text && phone ? `${text} · ${phone.toLowerCase()}` : (text ?? phone);
  });

  // ------------------------------------------------------------- @mentions

  /** Text typed after "@" (null when not mentioning). */
  protected readonly mentionQuery = signal<string | null>(null);
  /** People picked from the list for the message being written. */
  private readonly mentionIds = new Set<string>();

  protected readonly mentionOptions = computed(() => {
    const q = this.mentionQuery();
    const c = this.channel();
    if (q === null || !c || c.kind === 'direct') return [];
    const me = this.myId();
    const needle = q.toLowerCase();
    return [...this.members().values()]
      .filter((m) => m.status === 'active' && m.user_id !== me && this.inChannel(m.user_id))
      .filter(
        (m) =>
          !needle ||
          displayName(m.profile)
            .toLowerCase()
            .split(/\s+/)
            .some((w) => w.startsWith(needle)) ||
          displayName(m.profile).toLowerCase().startsWith(needle),
      )
      .map((m) => this.person(m.user_id))
      .filter((p): p is Person => !!p)
      .sort((a, b) => a.name.localeCompare(b.name))
      .slice(0, 6);
  });

  /** Opens the list when the word at the caret starts with "@". */
  protected onMentionInput(): void {
    const el = this.box()?.nativeElement;
    if (!el) return;
    const before = el.value.slice(0, el.selectionStart ?? el.value.length);
    const match = /(?:^|\s)@([^\s@]{0,30})$/.exec(before);
    this.mentionQuery.set(match ? match[1]! : null);
  }

  protected pickMention(p: Person): void {
    const el = this.box()?.nativeElement;
    if (!el) return;
    const caret = el.selectionStart ?? el.value.length;
    const before = el.value.slice(0, caret).replace(/@([^\s@]{0,30})$/, '');
    const tag = `@${this.mentionName(p.id)} `;
    const value = before + tag + el.value.slice(caret);
    this.form.controls.body.setValue(value);
    this.mentionIds.add(p.id);
    this.saveDraft();
    this.mentionQuery.set(null);
    afterNextRender(
      () => {
        el.focus();
        const at = before.length + tag.length;
        el.setSelectionRange(at, at);
        this.autosize();
      },
      { injector: this.injector },
    );
  }

  /** The name inserted after "@": nickname or first name. */
  private mentionName(userId: string): string {
    const m = this.members().get(userId);
    return (m && shortName(m.profile)) || 'Member';
  }

  /** Message text split into plain text, @mentions, links and club emoji pictures. */
  protected bodyParts(m: Pick<Row, 'body' | 'mentions'>): BodyPart[] {
    return this.mentionParts(m).flatMap((p): BodyPart[] =>
      p.mention
        ? [{ ...p, url: null }]
        : linkParts(p.text).flatMap((l): BodyPart[] =>
            l.href
              ? [{ text: l.text, mention: false, url: null, href: l.href }]
              : this.clubEmoji
                  .parts(l.text)
                  .map((e) => ({ text: e.text, mention: false, url: e.url })),
          ),
    );
  }

  /** Only club emoji (1–3), no other text: shown bigger, like ordinary emoji-only messages. */
  protected onlyClubEmoji(m: Row): boolean {
    const codes = m.body.match(EMOJI_CODE) ?? [];
    if (!codes.length || codes.length > 3 || m.body.replace(EMOJI_CODE, '').trim()) return false;
    return codes.every((c) => !!this.clubEmoji.urlOf(c));
  }

  private mentionParts(
    m: Pick<Row, 'body' | 'mentions'>,
  ): { text: string; mention: boolean; userId?: string }[] {
    const ids = m.mentions ?? [];
    if (!ids.length || !m.body.includes('@')) return [{ text: m.body, mention: false }];
    const names = new Map<string, string>(); // name → member id
    for (const id of ids) {
      const member = this.members().get(id);
      if (!member) continue;
      names.set(shortName(member.profile), id);
      names.set(displayName(member.profile), id);
    }
    const list = [...names.keys()].filter(Boolean).sort((a, b) => b.length - a.length);
    if (!list.length) return [{ text: m.body, mention: false }];
    const escaped = list.map((n) => n.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'));
    const re = new RegExp(`(@(?:${escaped.join('|')}))`, 'g');
    return m.body
      .split(re)
      .filter((t) => t !== '')
      .map((text) => {
        const id = text.startsWith('@') ? names.get(text.slice(1)) : undefined;
        return { text, mention: !!id, userId: id };
      });
  }

  protected readonly peer = computed(() => {
    if (this.channel()?.kind !== 'direct') return null;
    const me = this.myId();
    const id = [...(this.pickedIds() ?? [])].find((u) => u !== me);
    return id ? this.person(id) : null;
  });

  /** Others online who can see this channel. */
  protected readonly onlinePeople = computed(() => {
    const me = this.myId();
    const out: Person[] = [];
    for (const id of this.presence.online()) {
      if (id === me || !this.inChannel(id)) continue;
      const p = this.person(id);
      if (p) out.push(p);
    }
    return out.sort((a, b) => a.name.localeCompare(b.name, 'lt'));
  });

  /** Message id → people whose latest seen message it is (not you, not its author). */
  protected readonly seenBy = computed(() => {
    const out = new Map<string, Person[]>();
    const msgs = this.items()
      .map((it) => it.msg)
      .filter((m): m is Row => !!m && !m.pending && !m.failed);
    if (!msgs.length) return out;
    const me = this.myId();
    for (const [uid, at] of this.readStates()) {
      if (uid === me || !this.inChannel(uid)) continue;
      let target: Row | undefined;
      for (let i = msgs.length - 1; i >= 0; i--) {
        if (Date.parse(msgs[i]!.created_at) <= at) {
          target = msgs[i];
          break;
        }
      }
      if (!target || target.sender_id === uid) continue;
      const p = this.person(uid);
      if (!p) continue;
      const list = out.get(target.id) ?? [];
      list.push(p);
      out.set(target.id, list);
    }
    return out;
  });

  private applyReadStates(rows: ReadState[]): void {
    const next = new Map(this.readStates());
    for (const r of rows) {
      const at = Date.parse(r.last_read_at);
      if (!(next.get(r.user_id)! >= at)) next.set(r.user_id, at);
    }
    this.readStates.set(next);
    // "Seen by" pictures add height under the last message: stay at the bottom.
    if (this.stickToBottom) this.scrollToBottom(false);
  }

  private async loadReaders(channel: Channel): Promise<void> {
    try {
      const [states, picked] = await Promise.all([
        this.data.readStates(channel.id),
        channel.visibility === 'members'
          ? this.data.channelMemberIds(channel.id)
          : Promise.resolve(null),
      ]);
      if (this.channel()?.id !== channel.id) return;
      this.pickedIds.set(picked ? new Set(picked) : null);
      this.applyReadStates(states);
    } catch (e) {
      console.warn('Could not load read states', e);
    }
  }

  // A deep link may precede the overview, or open a room that was just created.
  // Once listed, its disappearance from a successful refresh is authoritative.
  private readonly listing = linkedSignal({
    source: this.chatSession,
    computation: (session, previous): ChannelOverview | null | undefined => {
      const prior = previous?.source === session ? previous.value : undefined;
      const channels = this.chat.channels();
      if (!channels) return prior;
      return (
        channels.find((c) => c.id === session.channel) ?? (prior === undefined ? undefined : null)
      );
    },
  });
  private readonly room = computed(() =>
    this.listing() === undefined ? this.channel() : this.listing(),
  );
  protected readonly accessible = computed(() => {
    const room = this.room();
    return (
      !!room && (!room.expires_at || Date.parse(room.expires_at) > Math.max(chatNow(), this.tick()))
    );
  });
  private readonly membersOnly = computed(() => this.room()?.visibility === 'members');

  protected readonly expiry = computed(() =>
    expiryLabel(this.room()?.expires_at ?? null, this.now()),
  );
  private readonly pollsData = inject(PollsData);
  protected readonly polls = signal<Poll[]>([]);
  /** Ticks so deadlines take polls out of the pinned bar without a reload. */
  protected readonly now = signal(Date.now());
  /** Ticks every second while a self-destructing message is on screen (its countdown). */
  protected readonly tick = signal(chatNow());
  private readonly hasTimed = computed(
    () =>
      this.channel()?.kind === 'direct' ||
      !!this.room()?.expires_at ||
      this.messages().some((m) => !!m.expires_at && !m.deleted_at),
  );

  // A private-channel administrator can still see the room after removal.
  // Never treat that metadata as permission to keep rendering its ciphertext.
  protected readonly recipient = computed(() => {
    if (!this.accessible()) return false;
    if (!this.membersOnly()) return true;
    return (
      this.listing()?.is_member !== false && this.pickedIds()?.has(this.myId() ?? '') !== false
    );
  });

  // Quotes and pins can outlive the page containing their original message.
  // Apply the same deadlines before opening, caching and showing any excerpt.
  private retained(row: Row) {
    const channel = this.room();
    if (!channel || row.channel_id !== channel.id) return false;
    const now = Math.max(chatNow(), this.tick());
    if (row.pending || row.failed)
      return messageDeadline(row, { expires_at: channel.expires_at }) > now;
    if (!(messageDeadline(row, channel) > now)) return false;
    if (isSealed(row) && !this.recipient()) return false;
    return !this.clearedMessages.has(row.id);
  }

  // ------------------------------------------------------------- self-destructing messages
  protected readonly timers = [
    { secs: 60, label: '1 minute' },
    { secs: 300, label: '5 minutes' },
    { secs: 3600, label: '1 hour' },
    { secs: 86400, label: '24 hours' },
  ];
  /** On: every message sent from here disappears this many seconds after sending. */
  protected readonly timer = signal<number | null>(null);
  protected readonly timerLabel = computed(
    () => this.timers.find((t) => t.secs === this.timer())?.label ?? null,
  );

  protected setTimer(secs: number | null): void {
    this.timer.set(secs);
    if (secs) this.box()?.nativeElement.focus();
  }

  /** "0:42", "4:05", "37m", "23h". */
  protected timeLeft(m: Row): string {
    const s = Math.max(0, Math.ceil((Date.parse(m.expires_at!) - this.tick()) / 1000));
    if (s < 600) return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
    if (s < 3600) return `${Math.floor(s / 60)}m`;
    return `${Math.floor(s / 3600)}h`;
  }
  protected readonly openPolls = computed(() =>
    this.polls().filter((p) => isPollOpen(p, this.now())),
  );
  /** null = default: one poll is shown open, several start collapsed. */
  protected readonly pollsExpanded = signal<boolean | null>(null);
  protected readonly showPolls = computed(
    () => this.pollsExpanded() ?? this.openPolls().length === 1,
  );
  protected readonly canPost = computed(
    () => this.recipient() && (this.room()?.kind !== 'announcements' || this.club.isAdmin()),
  );
  /** Latest message from someone else with no reactions yet: its react button stays faintly visible. */
  protected readonly reactHintId = computed(() => {
    const me = this.myId();
    const list = this.messages();
    const last = list[list.length - 1];
    if (!last || last.sender_id === me || !last.sender_id || last.deleted_at || last.pending)
      return null;
    return this.chips().get(last.id)?.length ? null : last.id;
  });

  protected readonly items = computed<Item[]>(() => {
    const out: Item[] = [];
    let day = '';
    let prev: Row | null = null;
    let previousPlain = false;
    for (const m of this.messages()) {
      if (!this.retained(m)) continue;
      const d = localDate(new Date(m.created_at));
      if (d !== day) {
        day = d;
        prev = null;
        out.push({ type: 'day', key: 'd' + d, label: this.dayLabel(d) });
      }
      const plain = m.kind === 'user' && !m.deleted_at && !isSealed(m) && !isEncryptedText(m.body);
      const grouped =
        !!prev &&
        prev.kind === 'user' &&
        m.kind === 'user' &&
        prev.sender_id === m.sender_id &&
        previousPlain === plain &&
        !prev.deleted_at &&
        !prev.gift &&
        !prev.view_once &&
        Date.parse(m.created_at) - Date.parse(prev.created_at) < 5 * 60_000;
      if (m.id === this.unreadFrom()) {
        out.push({ type: 'unread', key: 'unread' });
        prev = null;
      }
      out.push({
        type: 'message',
        key: m.client_id ?? m.id,
        msg: m,
        grouped: grouped && m.id !== this.unreadFrom(),
        encryptionBoundary: previousPlain && !m.deleted_at && isSealed(m),
      });
      if (m.kind === 'user' && !m.deleted_at) previousPlain = plain;
      prev = m;
    }
    return out;
  });

  protected readonly form = inject(NonNullableFormBuilder).group({ body: [''] });
  private readonly bodySync = this.form.controls.body.valueChanges
    .pipe(takeUntilDestroyed())
    .subscribe((v) => {
      this.bodyValue.set(v ?? '');
      if (!v?.trim() && !this.picked().length) this.draftAudience = undefined;
    });

  private readonly readRequests = new Subject<void>();
  /** Newest updated_at seen, for backfill after reconnecting. */
  private lastSeen: string | null = null;
  /** Newest reaction updated_at seen, for backfill. */
  private lastReactionSeen: string | null = null;
  private pressTimer: ReturnType<typeof setTimeout> | null = null;
  private pressAt: { x: number; y: number } | null = null;
  private pressFired = false;
  private typingLink: TypingLink | null = null;
  private readonly typingTimers = new Map<string, ReturnType<typeof setTimeout>>();
  private lastTypingSent = 0;
  private stickToBottom = true;

  private photoRule?: { picked: Picked[]; question: GambleQuestion };
  private ruleRequest = 0;

  // Prepare the question while picking a photo. A slow or offline lookup must
  // not delay ordinary uploads. The RPC independently enforces the current rule.
  private async checkPhotoRule() {
    const request = ++this.ruleRequest;
    this.photoRule = undefined;
    const picked = this.picked();
    const me = this.composerOwner();
    const channel = this.channel();
    if (
      !me ||
      !channel ||
      channel.kind === 'direct' ||
      !picked.length ||
      !picked.every((p) => p.photo)
    )
      return;
    const question = await this.data.myGambleTurn(channel.id, me).catch(() => null);
    if (
      question &&
      request === this.ruleRequest &&
      this.composerOwner() === me &&
      this.picked() === picked
    )
      this.photoRule = { picked, question };
  }

  constructor() {
    effect(() => {
      this.picked();
      untracked(() => void this.checkPhotoRule());
    });
    effect((onCleanup) => {
      this.slowCheck.set(false);
      if (!this.recipient() || this.status() || this.checkFailed()) return;
      const timer = setTimeout(() => this.slowCheck.set(true), 600);
      onCleanup(() => clearTimeout(timer));
    });
    // Give a newly opened DM a few quick chances to notice the other person's
    // first sign-in. Then fall back to the existing visible-room heartbeat.
    effect((onCleanup) => {
      if (!this.waitingForContact() || !this.pageVisible()) return;
      const delays = [2000, 4000, 7000];
      let timer: ReturnType<typeof setTimeout>;
      let active = true;
      const next = () => {
        const delay = delays.shift();
        if (!delay || !active) return;
        timer = setTimeout(async () => {
          if (!active || !this.waitingForContact() || !this.pageVisible()) return;
          if (!this.startingKeys() && navigator.onLine !== false) await this.refreshKeys(true);
          next();
        }, delay);
      };
      next();
      onCleanup(() => {
        active = false;
        clearTimeout(timer);
      });
    });
    this.chat.settingsChanges.pipe(takeUntilDestroyed()).subscribe((id) => {
      if (id === this.channelId() && this.status()?.unlocked && this.recipient())
        void this.refreshKeys(true);
    });
    // Pins and replies can refer to rows outside the visible message page.
    effect((onCleanup) => {
      const session = this.chatSession();
      const user = session.user;
      const revision = this.secure.revision();
      const ready = this.status()?.unlocked;
      const rows = new Map<string, Message>();
      for (const row of [...this.pins(), ...this.extraQuoted().values(), this.replyingTo()]) {
        if (
          row &&
          !row.deleted_at &&
          row.channel_id === session.channel &&
          !row.gift &&
          !row.view_once &&
          isSealed(row) &&
          this.retained(row)
        )
          rows.set(row.id, row);
      }
      let cancelled = false;
      onCleanup(() => {
        cancelled = true;
      });
      const previous = untracked(this.excerpts);
      const next = new Map<
        string,
        { row: Message; text: string; user: string; revision: number }
      >();
      if (user && ready)
        for (const row of rows.values()) {
          const cached = previous.get(row.id);
          if (
            cached &&
            cached.user === user &&
            cached.revision === revision &&
            this.sameEnvelope(cached.row, row)
          ) {
            next.set(row.id, cached);
            continue;
          }
          void this.secure
            .open(user, row)
            .then((item) => {
              if (
                cancelled ||
                session !== this.chatSession() ||
                revision !== this.secure.revision() ||
                !this.retained(row) ||
                !this.status()?.unlocked
              )
                return;
              this.excerpts.update((map) =>
                new Map(map).set(row.id, { row, text: this.excerpt(item), user, revision }),
              );
            })
            .catch(() => {
              /* Locked or unreadable messages keep their generic label. */
            });
        }
      this.excerpts.set(next);
    });
    effect(() => {
      const revision = this.secure.revision();
      untracked(() => {
        this.voice.cancel();
        this.cancelReview();
        const user = this.composerOwner();
        if (user) void this.invalidateComposer(user, revision);
      });
    });
    effect(() => {
      const verified = this.secure.verificationRevision();
      const saved = this.secure.recoveryRevision();
      if (verified || saved) untracked(() => void this.refreshKeys());
    });
    // A selected admin can lose posting rights but retain legacy moderation.
    // Invalidate history and the roster, keeping drafts and queued work intact.
    let removed: ReturnType<typeof this.chatSession> | undefined;
    effect(() => {
      const session = this.chatSession();
      if (!session.channel) return;
      if (!this.recipient()) {
        // A subsequent overview can confirm rejoining before the cached member
        // list catches up. Recheck that list before restoring the composer.
        const listed = this.listing();
        if (removed === session && listed?.is_member && listed.visibility === 'members')
          untracked(() => void this.loadReaders(this.channel()!));
        if (removed !== session)
          untracked(() => {
            this.invalidateHistory();
            const hidden = this.loadedPosts().filter((row) => !this.accessible() || isSealed(row));
            this.pruneClearedPosts(new Set(hidden.map((row) => row.id)));
          });
        removed = session;
        ++this.keyRequest;
        this.startingKeys.set(false);
        untracked(() => this.rememberDraftAudience());
        this.status.set(null);
        this.acknowledged = null;
      } else if (removed === session) {
        removed = undefined;
        untracked(() => {
          this.invalidateHistory();
          // Missing rows while outside the audience may be visible again.
          // Only new reads can restore them, never a cached or late response.
          this.clearedMessages.clear();
          this.rejoining = 'pending';
          void this.refreshAfterRejoin();
          void this.refreshKeys();
        });
      }
    });
    effect(() => {
      if (!this.keysReady()) this.voice.cancel();
    });
    effect(() => {
      const active = this.reviewed();
      if (active?.expires_at && Date.parse(active.expires_at) <= this.tick()) {
        untracked(() => {
          this.cancelReview();
          this.removeLocal(active, true);
          this.notify.error(null, 'The unsent message expired.');
        });
      }
    });
    // Replied-to messages older than the loaded page: fetch them once.
    effect(() => {
      const channelId = this.channel()?.id;
      const have = this.quoted();
      const missing = [
        ...new Set(
          this.messages()
            .map((m) => m.reply_to)
            .filter(
              (id): id is string =>
                !!id &&
                !have.has(id) &&
                !this.fetchingQuoted.has(id) &&
                !this.clearedMessages.has(id),
            ),
        ),
      ];
      if (channelId && missing.length) void untracked(() => this.fetchQuoted(channelId, missing));
    });
    effect((onCleanup) => {
      const slug = this.slug();
      const clubId = this.club.clubId();
      const account = this.myId();
      if (!clubId || !account) {
        untracked(() => this.reset());
        return;
      }
      let sub: { unsubscribe(): void } | null = null;
      let pollSub: { unsubscribe(): void } | null = null;
      let reactSub: { unsubscribe(): void } | null = null;
      let readSub: { unsubscribe(): void } | null = null;
      let alive = true;
      untracked(() => {
        this.reset();
        void this.open(clubId, slug, () => alive).then((channel) => {
          if (!alive || !channel || !this.composerOwner()) return;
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
          readSub = this.data
            .readStateChanges(channel.id)
            .subscribe((r) => this.applyReadStates([r]));
          void this.loadReaders(channel);
          const me = this.myId();
          if (me) {
            this.typingLink = this.data.typing(channel.id, me);
            this.typingLink.typing$.subscribe((uid) => this.markTyping(uid));
          }
          void this.loadPolls();
          void this.loadPins(channel.id);
          const target = untracked(() => this.m());
          if (target) {
            void this.router.navigate([], { queryParams: { m: null }, replaceUrl: true });
            void this.jumpToMessage(target);
          }
          const replyTo = untracked(() => this.reply());
          if (replyTo) {
            void this.router.navigate([], { queryParams: { reply: null }, replaceUrl: true });
            void this.jumpToMessage(replyTo).then(() => {
              if (!alive || !this.composerOwner()) return;
              const row = this.messages().find((x) => x.id === replyTo);
              if (row && !row.deleted_at) this.startReply(row);
            });
          }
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
        readSub?.unsubscribe();
        this.readStates.set(new Map());
        this.pickedIds.set(null);
        this.typingLink?.close();
        this.typingLink = null;
        this.clearTyping();
        this.chat.openChannelId.set(null);
      });
    });

    this.readRequests.pipe(debounceTime(800)).subscribe(() => void this.markRead());
    const onVisible = () => {
      this.pageVisible.set(document.visibilityState === 'visible');
      if (document.visibilityState === 'visible') {
        const id = this.channel()?.id;
        if (id) {
          // Some mobile browsers pause the monotonic clock while asleep.
          void this.data.refreshClock().then(() => this.tick.set(chatNow()));
          void this.backfill(id);
          this.refreshMissingKeys();
          this.retryHistory();
        }
        this.readRequests.next();
        this.resendWaiting();
      }
    };
    document.addEventListener('visibilitychange', onVisible);
    // "I'm looking at this chat": no reaction, reply or message notifications about it meanwhile.
    effect((onCleanup) => {
      const id = this.channel()?.id;
      if (!id || !this.pageVisible()) return;
      const touch = () => {
        void this.data.touchChatView(id, true);
        if (this.rejoining) void this.refreshAfterRejoin();
        else void this.checkForClearedMessages(id);
      };
      untracked(touch);
      const t = setInterval(() => {
        touch();
        // Another member might have just opened the app for the first time.
        this.refreshMissingKeys();
      }, 20_000);
      onCleanup(() => {
        clearInterval(t);
        void this.data.touchChatView(id, false);
      });
    });
    const tick = setInterval(() => this.now.set(Date.now()), 30_000);
    effect((onCleanup) => {
      if (!this.hasTimed()) return;
      this.tick.set(chatNow());
      const t = setInterval(() => this.tick.set(chatNow()), 1000);
      onCleanup(() => clearInterval(t));
    });
    const onOnline = () => {
      this.refreshMissingKeys();
      this.retryHistory();
      this.scheduleResend(1500);
    };
    window.addEventListener('online', onOnline);
    this.destroyRef.onDestroy(() => {
      clearInterval(tick);
      this.cancelPress();
      clearTimeout(this.resendTimer);
      window.removeEventListener('online', onOnline);
      this.voice.cancel();
      this.clearPicked();
      document.removeEventListener('visibilitychange', onVisible);
      this.readRequests.complete();
    });
  }

  private reset(): void {
    this.openedSession = null;
    this.acknowledged = null;
    this.draftAudience = undefined;
    this.checkFailed.set(false);
    this.startingKeys.set(false);
    this.pendingShare = null;
    this.reviewed.set(null);
    this.lastTypingSent = 0;
    this.cancelPress();
    this.swipe = null;
    this.lastTap = null;
    this.timer.set(null);
    this.replyingTo.set(null);
    this.pins.set([]);
    this.extraQuoted.set(new Map());
    this.invalidateHistory();
    this.clearedMessages.clear();
    this.voice.cancel();
    this.clearPicked();
    this.channel.set(null);
    this.messages.set([]);
    this.unwrapped.set(new Set());
    this.gambles.set(new Map());
    this.myBets.set(new Map());
    this.freeOpened.set(new Set());
    this.checkedGifts.clear();
    this.openingGift.set(null);
    this.othersEdits.set(new Map());
    this.wrapMode.set('none');
    this.polls.set([]);
    this.reactions.set(new Map());
    this.lastReactionSeen = null;
    this.pollsExpanded.set(null);
    this.notFound.set(false);
    this.loadError.set(false);
    this.loaded.set(false);
    this.status.set(null);
    this.sealing.set(false);
    this.form.reset();
    this.lastSeen = null;
    this.stickToBottom = true;
    this.unreadFrom.set(null);
    this.scheduledCount.set(0);
  }

  protected reload(): void {
    const clubId = this.club.clubId();
    if (clubId) void this.open(clubId, this.slug());
  }

  /** When this channel was opened: messages after it slide in, older ones don't. */
  private openedAt = Date.now();
  protected isFresh(m: Row): boolean {
    return Date.parse(m.created_at) > this.openedAt;
  }

  private async open(
    clubId: string,
    slug: string,
    alive = () => !this.destroyRef.destroyed,
  ): Promise<Channel | null> {
    const account = this.myId();
    const current = () =>
      alive() && account === this.myId() && slug === this.slug() && clubId === this.club.clubId();
    this.openedAt = Date.now();
    try {
      const [channel, members] = await Promise.all([
        this.data.channelBySlug(clubId, slug),
        this.members().size
          ? Promise.resolve([...this.members().values()])
          : this.membersData.list(clubId, ['active', 'paused', 'former', 'invited']),
      ]);
      if (!current()) return null;
      this.members.set(new Map(members.map((m) => [m.user_id, m])));
      if (!channel) {
        this.notFound.set(true);
        return null;
      }
      const me = this.myId();
      const [page, readAt, plays] = await Promise.all([
        this.data.messages(channel.id),
        me ? this.data.myReadAt(channel.id, me) : Promise.resolve(null),
        this.data.voicePlays(channel.id).catch(() => new Map<string, Set<string>>()),
      ]);
      if (!current()) return null;
      this.voicePlays.set(plays);
      // "New messages" line above the first message from others I haven't read.
      const firstNew = readAt
        ? [...page]
            .reverse()
            .find((x) => x.kind === 'user' && x.sender_id !== me && x.created_at > readAt)
        : undefined;
      this.unreadFrom.set(firstNew?.id ?? null);
      this.channel.set(channel);
      this.openedSession = this.chatSession();
      this.pendingShare = untracked(() => this.overlay()) ? null : this.share.take();
      this.messages.set(page.reverse());
      await this.restoreOutbox(channel);
      if (!current()) return null;
      void this.refreshKeys();
      this.hasOlder.set(page.length === PAGE_SIZE);
      void this.loadReactions(page.map((m) => m.id));
      void this.loadOthersEdits(page.map((m) => m.id));
      void this.loadGambles(page.filter((m) => m.gift).map((m) => m.id));
      this.trackSeen(page);
      this.loaded.set(true);
      this.scrollToBottom(false);
      if (firstNew) this.scrollToUnread();
      this.readRequests.next();
      void this.loadScheduled(channel.id);
      return channel;
    } catch (e) {
      if (!current()) return null;
      console.error(e);
      this.loadError.set(true);
      return null;
    }
  }

  private invalidateHistory() {
    this.historyRevision++;
    this.clearCheck = undefined;
    this.rejoining = null;
    this.loadingOlder.set(false);
    this.fetchingQuoted.clear();
  }

  /** Restart pagination from a current, authorized page without resetting the composer. */
  private async refreshAfterRejoin() {
    const session = this.chatSession();
    const id = session.channel;
    if (!id || !this.recipient() || this.rejoining !== 'pending') return;
    this.rejoining = 'loading';
    const revision = this.historyRevision;
    const active = () =>
      !this.destroyRef.destroyed &&
      session === this.chatSession() &&
      revision === this.historyRevision &&
      this.recipient();
    const before = new Set(this.loadedPosts());
    try {
      const [page, pins] = await Promise.all([this.data.messages(id), this.data.pinned(id)]);
      if (!active()) return;
      // Preserve local work and changes received while the reads were pending.
      this.messages.update((rows) => rows.filter((row) => !before.has(row)));
      this.pins.update((rows) => rows.filter((row) => !before.has(row)));
      this.extraQuoted.set(new Map());
      this.hasOlder.set(false);
      const current = page.filter((row) => !row.deleted_at && this.retained(row));
      for (const row of current.reverse()) this.upsert(row, true);
      for (const row of pins) {
        if (row.deleted_at || !this.retained(row)) continue;
        const newer = this.messages().find(
          (m) => m.id === row.id && (m.deleted_at || m.updated_at > row.updated_at),
        );
        if (!newer) this.syncPin(row);
      }
      this.hasOlder.set(page.length === PAGE_SIZE);
      this.rejoining = null;
      const ids = current.map((row) => row.id);
      void this.loadReactions(ids);
      void this.loadOthersEdits(ids);
      void this.loadGambles(current.filter((m) => m.gift).map((m) => m.id));
      if (this.stickToBottom) this.scrollToBottom(false);
    } catch {
      // Retry on the visible heartbeat. Never replace a failed read with old ciphertext.
      if (active()) this.rejoining = 'pending';
    }
  }

  async loadOlder(): Promise<void> {
    const oldest = this.messages().find((m) => !m.pending && !m.failed);
    const channel = this.channel();
    if (!oldest || !channel || this.loadingOlder() || this.rejoining) return;
    const revision = this.historyRevision;
    const session = this.chatSession();
    this.loadingOlder.set(true);
    const el = this.scroller()?.nativeElement;
    const fromBottom = el ? el.scrollHeight - el.scrollTop : 0;
    try {
      const result = await this.data.messages(channel.id, oldest);
      if (
        this.destroyRef.destroyed ||
        session !== this.chatSession() ||
        revision !== this.historyRevision
      )
        return;
      const page = result.filter((row) => this.retained(row));
      const saved = new Set(
        page
          .filter((row) => row.sender_id === this.composerOwner() && row.client_id)
          .map((row) => row.client_id),
      );
      for (const local of this.messages()) {
        if (
          (local.pending || local.failed) &&
          local.sender_id === this.composerOwner() &&
          saved.has(local.client_id)
        ) {
          if (local === this.reviewed()) this.cancelReview();
          this.removeLocal(local, true);
        }
      }
      this.messages.update((list) => [...page.reverse(), ...list]);
      this.hasOlder.set(result.length === PAGE_SIZE && page.length > 0);
      void this.loadReactions(page.map((m) => m.id));
      void this.loadOthersEdits(page.map((m) => m.id));
      void this.loadGambles(page.filter((m) => m.gift).map((m) => m.id));
      // Keep the view where it was after prepending.
      afterNextRender(
        () => {
          if (el) el.scrollTop = el.scrollHeight - fromBottom;
        },
        { injector: this.injector },
      );
    } catch (e) {
      if (session === this.chatSession()) this.notify.error(e, 'Could not load older messages.');
    } finally {
      if (session === this.chatSession() && revision === this.historyRevision)
        this.loadingOlder.set(false);
    }
  }

  private async backfill(channelId: string): Promise<void> {
    if (this.rejoining) return this.refreshAfterRejoin();
    const session = this.chatSession();
    const revision = this.historyRevision;
    const active = () =>
      !this.destroyRef.destroyed &&
      session === this.chatSession() &&
      revision === this.historyRevision;
    try {
      if (!this.lastSeen) return;
      const changed = await this.data.changedSince(channelId, this.lastSeen);
      if (!active()) return;
      for (const m of changed) this.upsert(m);
      if (this.lastReactionSeen) {
        const reactions = await this.data.reactionsChangedSince(channelId, this.lastReactionSeen);
        if (active()) this.applyReactions(reactions);
      }
    } catch (e) {
      console.warn('Backfill failed', e);
    } finally {
      if (active()) await this.checkForClearedMessages(channelId);
    }
  }

  private loadedPosts() {
    const reply = this.replyingTo();
    return [
      ...this.messages().filter((row) => !row.pending && !row.failed),
      ...this.pins(),
      ...this.extraQuoted().values(),
      ...(reply && !reply.pending && !reply.failed ? [reply] : []),
    ];
  }

  private pruneClearedPosts(missing: Set<string>) {
    if (!missing.size) return;
    for (const id of missing) this.clearedMessages.add(id);
    this.messages.update((list) =>
      list.filter((row) => row.pending || row.failed || !missing.has(row.id)),
    );
    this.pins.update((list) => list.filter((row) => !missing.has(row.id)));
    this.extraQuoted.update((map) => new Map([...map].filter(([id]) => !missing.has(id))));
    this.replyingTo.update((row) => (row && missing.has(row.id) ? null : row));
    this.unreadFrom.update((id) => (id && missing.has(id) ? null : id));
    if (!this.messages().some((row) => !row.pending && !row.failed)) this.hasOlder.set(false);
  }

  private async checkForClearedMessages(channelId: string, afterClear = false): Promise<void> {
    const channel = this.room();
    const user = this.composerOwner();
    if (
      !user ||
      channel?.id !== channelId ||
      !(
        channel.clears_each_turn ||
        channel.kind === 'announcements' ||
        channel.visibility === 'members'
      )
    )
      return;
    const session = this.chatSession();
    if (!afterClear && this.clearCheck?.session === session) return;
    const checkMembershipOnly =
      channel.visibility === 'members' &&
      !channel.clears_each_turn &&
      channel.kind !== 'announcements';
    const persisted = this.loadedPosts().filter((row) => !checkMembershipOnly || isSealed(row));
    if (!persisted.length) return;
    const ids = Array.from(new Set(persisted.map((row) => row.id)));

    const check = (this.clearCheck = { session });
    const active = () =>
      this.clearCheck === check && !this.destroyRef.destroyed && session === this.chatSession();
    try {
      // An administrator may retain access to channel metadata after losing
      // membership. Probe one current sealed row through recipient-aware RLS.
      if (checkMembershipOnly && ids.length > 1) {
        const newest = persisted.reduce((a, b) => (a.created_at > b.created_at ? a : b));
        const probe = await this.data.messageLifetimes(channelId, user, [newest.id]);
        if (!active() || probe.length) return;
      } else if (!afterClear && ids.length > PAGE_SIZE) {
        // The bulk delete removes everything before a cutoff. Avoid checking
        // every loaded page while the oldest known row still exists.
        const oldest = persisted.reduce((a, b) => (a.created_at < b.created_at ? a : b));
        const probes = [oldest.id];
        const encrypted = channel.visibility === 'members' && persisted.find(isSealed);
        if (encrypted && encrypted.id !== oldest.id) probes.push(encrypted.id);
        const probe = await this.data.messageLifetimes(channelId, user, probes);
        if (
          !active() ||
          probes.every((id) => probe.some((row) => row.id === id && !row.deleted_at))
        )
          return;
      }
      const rows = await this.data.messageLifetimes(channelId, user, ids);
      if (!active()) return;
      const present = new Set(rows.map((row) => row.id));
      const missing = new Set(ids.filter((id) => !present.has(id)));
      this.pruneClearedPosts(missing);
    } catch {
      // Only a successful read establishes that a message is gone. Check again on the next heartbeat.
    } finally {
      if (this.clearCheck === check) this.clearCheck = undefined;
    }
  }

  private trackSeen(list: Message[]): void {
    for (const m of list)
      if (!this.lastSeen || m.updated_at > this.lastSeen) this.lastSeen = m.updated_at;
  }

  private incomingKeysPending = false;
  /** Inserts or replaces a message (from realtime, backfill or a send result). */
  private upsert(m: Message, restoring = false): void {
    if (m.channel_id !== this.channel()?.id || this.clearedMessages.has(m.id)) return;
    // Realtime or backfill can acknowledge a send before its HTTP response,
    // even for a delivered message outside the currently loaded page.
    const pending =
      m.client_id && m.sender_id === this.composerOwner()
        ? this.messages().find(
            (x) =>
              (x.pending || x.failed) && x.sender_id === m.sender_id && x.client_id === m.client_id,
          )
        : undefined;
    if (pending) {
      this.removeLocal(pending, false);
      if (this.reviewed() === pending) this.cancelReview();
    }
    // A delayed acknowledgement can settle the outbox after removal, but
    // must not repopulate history while the recipient is outside the room.
    if (!this.accessible() || (isSealed(m) && !this.recipient())) {
      if (pending) this.messages.update((rows) => rows.filter((row) => row !== pending));
      return;
    }
    const previous = this.messages().find((x) => x.id === m.id && !x.pending && !x.failed);
    if (previous && (previous.updated_at > m.updated_at || (previous.deleted_at && !m.deleted_at)))
      return;
    const status = this.status();
    if (
      !restoring &&
      !previous &&
      !this.incomingKeysPending &&
      status?.unlocked &&
      isSealed(m) &&
      m.sender_id &&
      m.sender_id !== this.myId() &&
      !status.peers.some((p) => p.user === m.sender_id && canReceive(p))
    ) {
      this.incomingKeysPending = true;
      void this.refreshKeys().finally(() => (this.incomingKeysPending = false));
    }
    this.syncPin(m);
    const detached = this.extraQuoted().get(m.id);
    if (detached && detached.updated_at <= m.updated_at && (!detached.deleted_at || m.deleted_at))
      this.extraQuoted.update((map) => new Map(map).set(m.id, m));
    const reply = this.replyingTo();
    if (reply?.id === m.id && reply.updated_at <= m.updated_at)
      this.replyingTo.set(m.deleted_at ? null : m);
    // One of my scheduled messages went out: update "N scheduled".
    if (
      this.scheduledCount() &&
      m.sender_id === this.myId() &&
      !this.messages().some((x) => x.id === m.id)
    )
      void this.loadScheduled(m.channel_id);
    // A change to an old message that isn't loaded (e.g. someone pinned it): nothing to show.
    const oldest = this.messages().find((x) => !x.pending && !x.failed);
    if (
      this.hasOlder() &&
      oldest &&
      m.created_at < oldest.created_at &&
      !this.messages().some((x) => x.id === m.id)
    ) {
      if (pending) this.messages.update((list) => list.filter((x) => x !== pending));
      return;
    }
    // The text changed: someone else may have edited it (shown as "edited by", not to its author).
    const before = this.messages().find((x) => x.id === m.id);
    if (before && before.body !== m.body) void this.loadOthersEdits([m.id]);
    if (m.gift && !m.deleted_at && !restoring && !this.gambles().has(m.id)) {
      this.checkedGifts.delete(m.id);
      void this.loadGambles([m.id]);
    }
    // Their message arrived: they're done typing.
    if (m.sender_id) this.stopTyping(m.sender_id);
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
    if (isNew && !restoring) {
      if (this.stickToBottom || m.sender_id === this.myId()) this.scrollToBottom(true);
      else this.newBelow.set(true);
      if (document.visibilityState === 'visible') this.readRequests.next();
    }
  }

  /** Set when leaving via "Mark as unread", so nothing marks it read on the way out. */
  private leaving = false;
  private readonly pageVisible = signal(document.visibilityState === 'visible');

  private async markRead(): Promise<void> {
    const channel = this.channel();
    if (!channel || this.leaving || document.visibilityState !== 'visible') return;
    this.chat.clearUnread(channel.id);
    try {
      await this.data.markRead(channel.id);
    } catch (e) {
      console.warn('markRead failed', e);
    }
  }

  /** Show this channel as unread for me, and go back to the channel list. */
  /** ⋮ → Media: all photos of this chat. Code loads only when opened. */
  protected async openMedia(): Promise<void> {
    const ch = this.room();
    if (!ch || !this.composerOwner()) return;
    const session = this.chatSession();
    const { ChannelMediaDialog } = await import('./channel-media.dialog');
    if (!this.composerOwner() || session !== this.chatSession() || !this.accessible()) return;
    const ref = this.dialog.open(ChannelMediaDialog, {
      data: {
        channelId: ch.id,
        title: this.peer()?.name ?? ch.name,
        direct: ch.kind === 'direct',
        membersOnly: this.membersOnly,
        accessible: this.accessible,
        recipient: this.recipient,
        expiresAt: ch.expires_at,
        clearsMessages: ch.clears_each_turn || ch.kind === 'announcements',
      },
      width: '560px',
      maxWidth: '95vw',
    });
    const guard = effect(
      () => {
        if (session !== this.chatSession()) ref.close();
      },
      { injector: this.injector },
    );
    const unregister = this.destroyRef.onDestroy(() => ref.close());
    await firstValueFrom(ref.afterClosed());
    guard.destroy();
    unregister();
  }

  protected async markUnread(): Promise<void> {
    const channel = this.channel();
    if (!channel) return;
    this.leaving = true;
    try {
      await this.data.markUnread(channel.id);
      if (this.overlay()) this.closed.emit();
      else await this.router.navigate(['/chat']);
      void this.chat.refresh();
    } catch (e) {
      this.leaving = false;
      this.notify.error(e, 'Could not mark it as unread.');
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

  /** Phones and tablets: the keyboard's Enter adds a new line; the send button sends. */
  protected readonly touchKeyboard =
    typeof matchMedia === 'function' && matchMedia('(hover: none) and (pointer: coarse)').matches;

  protected onEnter(e: Event): void {
    const ke = e as KeyboardEvent;
    if (ke.shiftKey || ke.isComposing) return;
    const first = this.mentionOptions()[0];
    if (first) {
      e.preventDefault();
      this.pickMention(first);
      return;
    }
    if (this.touchKeyboard) return;
    e.preventDefault();
    void this.submit();
  }

  protected autosize(): void {
    const el = this.box()?.nativeElement;
    if (!el) return;
    // border-box: the height includes the 1px borders that scrollHeight leaves out.
    el.style.height = 'auto';
    el.style.height = `${Math.min(el.scrollHeight + 2, 160)}px`;
  }

  /** ":D" → 😆 as soon as it's followed by a space or punctuation. */
  protected replaceSmileys(): void {
    const el = this.box()?.nativeElement;
    if (!el || !el.value.includes(':D')) return;
    const caret = el.selectionStart ?? el.value.length;
    const before = el.value.slice(0, caret);
    const replaced = before.replace(SMILEY_TYPED, `$1${LAUGH}$2`);
    if (replaced === before) return;
    this.form.controls.body.setValue(replaced + el.value.slice(caret));
    el.setSelectionRange(replaced.length, replaced.length);
  }

  /** One tap: send your quick emoji as a message. */
  protected sendQuick(size: number | null = null): void {
    if (this.sealing() || !this.keysReady()) return;
    if (this.preparing() || this.form.controls.body.value.trim() || this.picked().length) return;
    this.form.controls.body.setValue(this.quickEmoji());
    this.nextEmojiSize = size;
    void this.submit();
  }

  // Hold to inflate: after a short press the emoji grows (1× → 6.4×) over ~1.6 s, with a
  // buzz at each size step; letting go sends it at that size (1–3).
  protected readonly inflate = signal<number | null>(null);
  private nextEmojiSize: number | null = null;
  private holdTimer?: ReturnType<typeof setTimeout>;
  private holdTick?: ReturnType<typeof setInterval>;
  private holdStartAt = 0;
  private holdLevel = 0;
  private swallowClick = false;

  protected holdStart(e: PointerEvent): void {
    if (e.button > 0 || this.sealing()) return;
    this.holdCancel();
    this.holdTimer = setTimeout(() => {
      this.holdStartAt = performance.now();
      this.holdLevel = 1;
      this.inflate.set(1);
      navigator.vibrate?.(10);
      this.holdTick = setInterval(() => {
        const p = Math.min(1, (performance.now() - this.holdStartAt) / 1600);
        this.inflate.set(1 + p * 5.4);
        const level = p < 0.34 ? 1 : p < 0.67 ? 2 : 3;
        if (level !== this.holdLevel) {
          this.holdLevel = level;
          navigator.vibrate?.(level === 3 ? 25 : 12);
        }
      }, 40);
    }, 220);
  }

  protected holdEnd(): void {
    const level = this.inflate() !== null ? this.holdLevel : 0;
    this.stopHold();
    if (!level) return; // a plain tap: the click sends it
    this.swallowClick = true;
    setTimeout(() => (this.swallowClick = false), 400);
    this.sendQuick(level);
  }

  /** Finger slid off or the press was interrupted: nothing is sent. */
  protected holdCancel(): void {
    if (this.inflate() !== null) {
      this.swallowClick = true;
      setTimeout(() => (this.swallowClick = false), 400);
    }
    this.stopHold();
  }

  protected quickClick(): void {
    if (this.swallowClick) return;
    this.sendQuick();
  }

  private stopHold(): void {
    clearTimeout(this.holdTimer);
    clearInterval(this.holdTick);
    this.inflate.set(null);
  }

  /** The ⋮ menu's "Quick emoji": pick another from the reaction row or the full picker. */
  protected pickQuick(): void {
    const data: MessageActionsData = {
      mine: this.quickEmoji(),
      canReact: true,
      canCopy: false,
      canForward: false,
      canEdit: false,
      canDelete: false,
      reactors: [],
    };
    this.sheet
      .open<MessageActionsSheet, MessageActionsData, MessageAction>(MessageActionsSheet, {
        data,
        ariaLabel: 'Choose your quick emoji',
      })
      .afterDismissed()
      .subscribe((a) => {
        if (a?.type !== 'react' || !a.emoji) return;
        this.quickEmoji.set(a.emoji);
        localStorage.setItem(QUICK_EMOJI_KEY, a.emoji);
        this.notify.success(`Quick emoji: ${a.emoji}`);
      });
  }

  private selectedMentions(body: string, status: KeyStatus) {
    return status.peers
      .filter(
        (p) =>
          canReceive(p) &&
          this.mentionIds.has(p.user) &&
          body.includes('@' + this.mentionName(p.user)),
      )
      .slice(0, 20)
      .map((p) => p.user);
  }

  // The acknowledgment belongs only to this open conversation and exact audience.
  // Never reuse it for another device state, action, or queued resend.
  private acknowledged: KeyStatus | null = null;
  private draftAudience: DraftReaders | undefined;

  private readersForDraft(status: KeyStatus | null): DraftReaders | undefined {
    if (!status?.unlocked || this.channel()?.kind === 'direct') return;
    return Object.fromEntries(
      status.peers.filter(canReceive).map((peer) => [peer.user, peer.fingerprint!]),
    );
  }

  private sameAudience(previous: KeyStatus | null, current: KeyStatus | null): boolean {
    return (
      !!previous &&
      !!current &&
      current.expected === previous.expected &&
      current.fingerprint === previous.fingerprint &&
      current.unlocked === previous.unlocked &&
      current.registered === previous.registered &&
      current.setupPending === previous.setupPending &&
      current.peers.length === previous.peers.length &&
      previous.peers.every((peer, i) => {
        const next = current.peers[i];
        return (
          next.user === peer.user &&
          next.fingerprint === peer.fingerprint &&
          next.verified === peer.verified &&
          next.changed === peer.changed &&
          next.needsDevice === peer.needsDevice
        );
      })
    );
  }

  private rememberDraftAudience() {
    const previous = this.status();
    if (
      previous?.unlocked &&
      this.channel()?.kind !== 'direct' &&
      (this.bodyValue().trim() || this.picked().length || this.voice.active() || this.preparing())
    )
      this.draftAudience ??= this.readersForDraft(previous);
  }

  private applyStatus(next: KeyStatus) {
    if (!this.sameAudience(this.status(), next)) {
      this.acknowledged = null;
      this.rememberDraftAudience();
    }
    this.status.set(next);
  }

  private additionalReaders(status: KeyStatus): string | null {
    const previous = this.draftAudience;
    const added = previous
      ? status.peers.filter((peer) => canReceive(peer) && previous[peer.user] !== peer.fingerprint)
      : [];
    if (!added.length) return null;
    const joined = added.map((p) => this.person(p.user)?.name);
    return joined.length && joined.length <= 3 && joined.every(Boolean)
      ? joined.join(', ')
      : added.length + (added.length === 1 ? ' more person' : ' more people');
  }

  async submit(): Promise<void> {
    const status = this.status();
    if (!status || !this.canSubmit()) return;
    const session = this.chatSession();
    const revision = this.secure.revision();
    const reviewed = this.reviewed();
    const simpleText = !reviewed && !this.timer() && !this.replyingTo() && !this.picked().length;
    const missing = status.peers.filter((p) => !canReceive(p)).length;
    const onlyMe = missing > 0 && missing === status.peers.length;
    const warn = onlyMe || status.peers.some((p) => p.needsDevice);
    const gained = this.additionalReaders(status);
    const ask = warn && (!simpleText || !this.sameAudience(this.acknowledged, status));
    if (ask || gained) {
      const confirmed = await confirmAction(this.dialog, {
        title: gained ? 'More people can read this draft' : 'Post to the group?',
        message: [
          gained ? gained + ' will also receive this message.' : '',
          onlyMe
            ? 'Only you can read this message. Other members can see that you posted and may get an alert. They won’t be able to read it later.'
            : missing
              ? missing +
                (missing === 1 ? ' member won’t' : ' members won’t') +
                ' be able to read this message, even later.'
              : '',
          ask && simpleText ? 'We’ll ask again if the readers change or you reopen this chat.' : '',
        ]
          .filter(Boolean)
          .join(' '),
        confirmLabel: 'Post to group',
      });
      if (
        !confirmed ||
        session !== this.chatSession() ||
        revision !== this.secure.revision() ||
        !this.composerOwner() ||
        this.reviewed() !== reviewed
      )
        return;
    }
    if (!reviewed) return this.submitCurrent(null, status, ask && simpleText);
    if (this.sealing()) return;
    await this.withReviewLock(reviewed, () => this.submitCurrent(reviewed, status));
  }

  /** Serialize decisions about the same failed send across browser tabs. */
  private async withReviewLock(row: Row, action: () => Promise<void>): Promise<void> {
    const run = async () => {
      if (await this.reviewAvailable(row)) await action();
    };
    if (!navigator.locks || row.memoryOnly) return run();
    await navigator.locks.request(
      `gg-review:${row.client_id}`,
      { ifAvailable: true },
      async (lock) => {
        if (lock) await run();
        else this.notify.error(null, 'This message is being handled in another tab.');
      },
    );
  }

  private async reviewAvailable(row: Row): Promise<boolean> {
    const user = this.composerOwner();
    if (!user || row.sender_id !== user || !row.failed || !this.messages().includes(row))
      return false;
    if (row.memoryOnly) return true;
    const rows = await outboxFor(user, row.channel_id).catch(() => null);
    if (user !== this.composerOwner() || !this.messages().includes(row)) return false;
    if (!rows) {
      this.notify.error(null, 'Could not check this message. Check browser storage and try again.');
      return false;
    }
    const current = rows.find((item) => item.client_id === row.client_id);
    if (current && (current.blocked || !isSealed(current))) return true;
    this.messages.update((list) => list.filter((item) => item !== row));
    if (this.reviewed() === row) this.cancelReview();
    this.notify.error(null, 'This message is no longer waiting for review.');
    return false;
  }

  private async submitCurrent(
    reviewed: Row | null,
    status: KeyStatus,
    remember = false,
  ): Promise<void> {
    const revision = this.secure.revision();
    // Closing backup settings can refresh the very same roster during confirmation.
    // Send only to the exact audience the author reviewed.
    if (!this.sameAudience(status, this.status())) {
      this.notify.error(null, 'Who can read this message changed. Review it and tap Send again.');
      return;
    }
    const picked = this.picked();
    const wrap = picked.length && !this.pickedAudio() ? this.wrapMode() : 'none';
    const viewOnce = wrap === 'hidden';
    // Never silently turn a disappearing photo into a regular attachment.
    if (viewOnce && this.timer()) {
      this.notify.error(null, 'Turn off the self-destruct timer to send a disappearing photo.');
      return;
    }
    if (viewOnce && this.pickedVideo()) {
      this.notify.error(null, 'Remove the video to send a disappearing photo.');
      return;
    }
    let body =
      viewOnce || wrap === 'gamble'
        ? ''
        : this.form.controls.body.value.trim().replace(SMILEY_END, `$1${LAUGH}`);
    const channel = this.channel();
    const me = this.composerOwner();
    if (!channel || !me || !this.canSubmit() || !this.canPost() || channel.is_archived) return;
    if (containsChatKey(body) || isEncryptedText(body)) {
      this.notify.error(null, 'Keep recovery codes and keys outside chat.');
      return;
    }
    const session = this.chatSession();
    const clientId = crypto.randomUUID();
    const timer = this.timer();
    const replyTo = this.replyingTo()?.id ?? null;
    if (this.reviewed() !== reviewed) return;
    if (reviewed?.expires_at && Date.parse(reviewed.expires_at) <= chatNow()) {
      this.cancelReview();
      this.notify.error(null, 'The unsent message expired.');
      return;
    }
    this.sealing.set(true);
    const active = () => !this.destroyRef.destroyed && session === this.chatSession();
    const unchanged = () =>
      active() &&
      this.composerOwner() === me &&
      this.canPost() &&
      this.secure.revision() === revision &&
      this.sameAudience(status, this.status()) &&
      this.picked() === picked &&
      this.timer() === timer &&
      this.reviewed() === reviewed;
    try {
      const turn = !viewOnce && this.photoRule?.picked === picked ? this.photoRule.question : null;
      let gamble: GambleSetup | null = null;
      if (turn || wrap === 'gamble') {
        if (timer) {
          this.notify.error(null, 'Turn off the self-destruct timer to send this gamble surprise.');
          return;
        }
        const previous =
          !turn && reviewed?.gift && isSealed(reviewed)
            ? await this.secure.queuedGamble(me, reviewed)
            : undefined;
        if (!unchanged()) return;
        gamble = await this.askGamble(
          turn ? { mode: 'answer', preset: turn } : { mode: 'create', preset: previous },
          unchanged,
        );
        if (!gamble || !unchanged()) return;
        body = '';
      }
      const snapshot =
        reviewed || viewOnce || gamble
          ? undefined
          : this.secure.submittedDraft(me, channel.id, this.form.controls.body.value);
      const mentions = this.selectedMentions(body, status);
      const sealed = await this.secure.encrypt(
        { sender_id: me, channel_id: channel.id, client_id: clientId, reply_to: replyTo },
        body,
        picked,
        this.takeEmojiSize(body),
        timer,
        status,
        {
          mentions,
          queueOffline: true,
          ...(viewOnce ? { viewOnce: true } : {}),
          ...(gamble ? { gamble } : {}),
        },
      );
      const draftCiphertext = await snapshot;
      if (
        this.myId() !== me ||
        (reviewed &&
          (!active() || this.reviewed() !== reviewed || !(await this.reviewAvailable(reviewed))))
      )
        return;
      // Start the send window after media processing, never extend it on retries.
      const deadline = sealed.deadline;
      const now = new Date(deadline - (timer ?? 86400) * 1000).toISOString();
      const draft: Row = {
        id: clientId,
        client_id: clientId,
        channel_id: channel.id,
        club_id: channel.club_id,
        sender_id: me,
        kind: 'user',
        body: 'Encrypted message',
        payload: sealed as unknown as Message['payload'],
        photos: [],
        mentions,
        forwarded: false,
        reply_to: replyTo,
        location: null,
        live_until: null,
        sealed_live_until: null,
        view_once: viewOnce,
        gift: !!gamble || wrap === 'gift',
        opened_by: [],
        emoji_size: null,
        pinned_at: null,
        pinned_by: null,
        expires_at: timer ? new Date(deadline).toISOString() : null,
        edited_at: null,
        deleted_at: null,
        created_at: now,
        updated_at: now,
        pending: true,
        draftCiphertext,
      };
      if (active() && (!this.canPost() || !this.sameAudience(status, this.status()))) {
        this.secure.releaseUploads(draft);
        if (this.canPost())
          this.notify.error(
            null,
            'Who can read this message changed. Review it and tap Send again.',
          );
        return;
      }
      // Reserve the flags so blocking a queued row cannot increase its
      // storage size, even if the device has filled up during delivery.
      // Replace the reviewed entry in the same write. Closing this tab during
      // the request must leave only one message available for retry.
      const stored = await outboxAdd(
        me,
        {
          ...draft,
          blocked: false,
          recipientsChanged: false,
          deliveryUnknown: false,
        },
        reviewed?.memoryOnly ? null : reviewed?.client_id,
        () => this.myId() === me && (!reviewed || (active() && this.reviewed() === reviewed)),
      );
      if (
        !stored &&
        (this.myId() !== me || (reviewed && (!active() || this.reviewed() !== reviewed)))
      ) {
        this.secure.releaseUploads(draft);
        return;
      }
      if (reviewed && !stored && !reviewed.memoryOnly) {
        this.secure.releaseUploads(draft);
        if (await this.reviewAvailable(reviewed))
          this.notify.error(
            null,
            'Could not save your message. Check browser storage before resending.',
          );
        return;
      }
      if (reviewed && stored) this.forgetLocal(reviewed, active());
      // Transfer the exact saved draft to the durable queue before any server
      // acknowledgement can remove that queue entry.
      if (stored && draftCiphertext)
        await this.secure.clearSubmittedDraft(me, channel.id, draftCiphertext);
      if (active()) {
        this.messages.update((list) => [...list, draft]);
        this.scrollToBottom(true);
      }
      const result = await this.deliver(draft, true, stored, !!reviewed && stored);
      if (result === 'rejected') {
        // A different tab may already have handled this submission. Never
        // leave its superseded review attached to a now-unrelated draft.
        if (reviewed && stored && active() && this.reviewed() === reviewed) this.cancelReview();
        return;
      }
      if (!stored && draftCiphertext)
        await this.secure.clearSubmittedDraft(me, channel.id, draftCiphertext);
      if (reviewed && !stored) this.forgetLocal(reviewed, active());
      if (!active()) return;
      if (
        remember &&
        result === 'sent' &&
        revision === this.secure.revision() &&
        this.canPost() &&
        this.sameAudience(status, this.status())
      )
        this.acknowledged = status;
      if ((!viewOnce && !gamble) || !this.bodyValue().trim()) this.draftAudience = undefined;
      if (reviewed) this.timer.set(this.previousTimer);
      this.reviewed.set(null);
      // Disappearing photos and gambles carry no caption. Preserve any text for the next send.
      if (!viewOnce && !gamble) {
        this.form.reset();
        this.mentionIds.clear();
        this.mentionQuery.set(null);
      } else if (reviewed) this.saveDraft();
      this.replyingTo.set(null);
      this.clearPicked();
      afterNextRender(() => this.autosize(), { injector: this.injector });
    } catch (e) {
      const code = (e as { code?: string })?.code;
      if (active() && (code === 'P7502' || code === 'P7505')) {
        this.acknowledged = null;
        void this.refreshKeys();
      }
      if (active())
        this.notify.error(
          null,
          code === 'P7502'
            ? 'Who can read this message changed. Review it before sending again.'
            : code === 'P7505'
              ? 'A member needs to reopen GangGang. Your draft is still here.'
              : code === 'P7507'
                ? 'Too many unfinished sends. Your message is still here. Try again later.'
                : 'Message not sent. Check your connection and try again.',
        );
    } finally {
      if (active()) this.sealing.set(false);
    }
  }

  /** The size of a held quick emoji (only if the message is still just that emoji). */
  private takeEmojiSize(body: string): number | null {
    const size = this.nextEmojiSize;
    this.nextEmojiSize = null;
    // The large-emoji RPC has no timer. Preserve the timer over the display size.
    return !this.timer() && size && body === this.quickEmoji() ? size : null;
  }

  private removeLocal(row: Row, visible: boolean): Promise<boolean> {
    if (!row.sender_id || !row.client_id) return Promise.resolve(false);
    this.forgetLocal(row, visible);
    return outboxRemove(row.sender_id, row.client_id);
  }

  private forgetLocal(row: Row, visible: boolean): void {
    this.secure.releaseUploads(row);
    if (visible)
      this.messages.update((list) =>
        list.filter((m) => m.client_id !== row.client_id || !(m.pending || m.failed)),
      );
  }

  private async deliver(
    draft: Row,
    firstAttempt = false,
    stored = true,
    replacement = false,
  ): Promise<'sent' | 'queued' | 'rejected'> {
    const sender = draft.sender_id;
    if (!sender || !isSealed(draft) || draft.blocked || this.myId() !== sender) return 'rejected';
    const session = this.chatSession();
    const active = () =>
      !this.destroyRef.destroyed &&
      session === this.chatSession() &&
      this.composerOwner() === sender &&
      draft.channel_id === this.channelId();
    if (!firstAttempt && !active()) return 'rejected';
    // The outbox is shared between tabs. A background tab may still have a
    // waiting bubble after another tab blocked, delivered or discarded it.
    const waitForRetry = () => {
      if (active()) {
        this.messages.update((list) =>
          list.map((row) =>
            row.pending && row.client_id === draft.client_id ? { ...row, waiting: true } : row,
          ),
        );
        this.scheduleResend();
      }
      return 'queued' as const;
    };
    let unreadable = false;
    const stillQueued = async () => {
      const rows = await outboxFor(sender, draft.channel_id).catch(() => null);
      unreadable = !rows;
      if (this.myId() !== sender || !rows) return false;
      const current = rows.find((row) => row.client_id === draft.client_id);
      if (current && !current.blocked && isSealed(current)) return true;
      if (!current && draft.expires_at && Date.parse(draft.expires_at) <= chatNow()) {
        void outboxRemove(sender, draft.client_id!);
        if (active()) this.notify.error(null, 'A queued message expired without confirmation.');
      }
      if (active()) {
        this.messages.update((list) =>
          list.flatMap((row) => {
            if (row.client_id !== draft.client_id || !row.pending) return [row];
            return current
              ? [{ ...current, pending: false, waiting: false, failed: true, blocked: true }]
              : [];
          }),
        );
      }
      return false;
    };
    if (stored && !(await stillQueued())) return unreadable ? waitForRetry() : 'rejected';
    try {
      if (draft.expires_at && Date.parse(draft.expires_at) <= chatNow())
        throw new ChatRetryExpired();
      const saved = await this.secure.deliver(draft, stored ? stillQueued : undefined);
      if (!saved) return unreadable ? waitForRetry() : 'rejected';
      await this.removeLocal(draft, false);
      if (active()) {
        this.resendDelay = 2000;
        this.upsert(saved);
      }
      return 'sent';
    } catch (e) {
      if (
        active() &&
        this.messages().some(
          (row) =>
            row.client_id === draft.client_id &&
            row.sender_id === sender &&
            !row.pending &&
            !row.failed,
        )
      )
        return 'sent';
      if (stored && !(await stillQueued()) && !unreadable) return 'rejected';
      const code = (e as { code?: string })?.code;
      if (code === 'P7504') {
        // Already delivered and subsequently cleared. Never offer a fresh send.
        await this.removeLocal(draft, active());
        if (active()) this.notify.success('A queued message was already delivered and cleared.');
        return 'sent';
      }
      if (
        stored &&
        (code === 'PGRST202' || e instanceof ChatSessionChanged || isTransientSendError(e))
      )
        return waitForRetry();
      const recipientsChanged = code === 'P7502';
      const expired = e instanceof ChatRetryExpired;
      if (expired && !firstAttempt && draft.client_id) {
        const saved = await this.data
          .byClientId(draft.channel_id, sender, draft.client_id)
          .catch(() => null);
        if (saved) {
          await this.removeLocal(draft, false);
          if (active()) this.upsert(saved);
          return 'sent';
        }
        if (!(await stillQueued()) && !unreadable) return 'rejected';
      }
      if (active()) {
        if (code === 'P7601') void this.checkPhotoRule();
        if (recipientsChanged) {
          this.acknowledged = null;
          void this.refreshKeys();
        }
        this.notify.error(
          null,
          code === 'P7601'
            ? this.timer()
              ? 'Turn off the self-destruct timer to send this gamble surprise.'
              : 'The photo rule changed. Review the photo and tap Send to check the question.'
            : recipientsChanged
              ? 'Who can read this message changed. Review it before sending again.'
              : expired
                ? firstAttempt
                  ? 'Message not sent. The send window expired.'
                  : 'The retry window expired. Check delivery before resending.'
                : 'Message not sent. Check the chat and try again.',
        );
      }
      // A refused first attempt leaves the original composer intact. Once
      // queued, retain a blocked copy for review, never an automatic resend.
      if ((firstAttempt && active() && !replacement) || (expired && !!draft.expires_at)) {
        if (firstAttempt && active() && stored && draft.draftCiphertext)
          await this.secure.restoreRefusedDraft(sender, draft.channel_id, draft.draftCiphertext);
        await this.removeLocal(draft, active());
        if (replacement && active()) this.cancelReview();
      } else {
        const failed: Row = {
          ...draft,
          pending: false,
          waiting: false,
          failed: true,
          blocked: true,
          recipientsChanged,
          deliveryUnknown: expired,
        };
        if (!(await outboxAdd(sender, failed, stored ? draft.client_id : null))) {
          if (stored && !(await stillQueued()) && !unreadable) return 'rejected';
          failed.memoryOnly = true;
          // A pending entry must never auto-send after the roster changed.
          await outboxRemove(sender, draft.client_id!);
          if (active())
            this.notify.error(
              null,
              'Storage unavailable. Review this unsent message before leaving the chat.',
            );
        }
        if (active()) {
          if (replacement && this.reviewed()) this.reviewed.set(failed);
          this.messages.update((list) =>
            list.map((x) => (x.client_id === draft.client_id && x.pending ? failed : x)),
          );
        }
      }
      return 'rejected';
    }
  }

  // Resend waiting messages: shortly after the browser says it's online (phones report it a
  // moment before the connection works), when the app comes back to the screen, and on a
  // timer while any are waiting (2 s, 4 s, 8 s … up to every 15 s).
  private resendTimer?: ReturnType<typeof setTimeout>;
  private resendDelay = 2000;
  private scheduleResend(delay = this.resendDelay): void {
    clearTimeout(this.resendTimer);
    this.resendTimer = setTimeout(() => this.resendWaiting(), delay);
    this.resendDelay = Math.min(this.resendDelay * 2, 15_000);
  }

  protected resendWaiting(): void {
    clearTimeout(this.resendTimer);
    const waiting = this.messages().filter((m) => m.waiting);
    for (const m of waiting) {
      this.messages.update((list) =>
        list.map((x) => (x.client_id === m.client_id ? { ...x, waiting: false } : x)),
      );
      void this.deliver({ ...m, waiting: false });
    }
  }

  /** Messages this phone couldn't send last time (e.g. the app was closed offline). */
  private async restoreOutbox(channel: Channel): Promise<void> {
    const session = this.chatSession();
    const current = () => !this.destroyRef.destroyed && session === this.chatSession();
    const me = this.composerOwner();
    if (!me) return;
    // Queue exact-match cleanup before refreshKeys reads the saved draft.
    // This also covers a reload while the original request was in flight.
    const pending = await restoreQueued(
      me,
      channel.id,
      (ids) => {
        if (current() && ids.some((id) => !this.messages().some((m) => m.client_id === id)))
          this.notify.error(null, 'A queued message expired without confirmation.');
      },
      (id, ciphertext) => void this.secure.clearSubmittedDraft(me, id, ciphertext),
    ).catch(() => {
      if (current())
        this.notify.error(
          null,
          'Could not load unsent messages. Check browser storage and reopen this chat.',
        );
      return [];
    });
    if (!current() || me !== this.composerOwner()) return;
    const have = new Set(this.messages().map((m) => m.client_id));
    for (const o of pending) {
      if (have.has(o.client_id)) {
        if (this.messages().some((m) => m.client_id === o.client_id && !m.pending && !m.failed))
          this.removeLocal(o, false);
        continue;
      }
      // Legacy plaintext is local-only. Never pass it to the network.
      const blocked = !!o.blocked || !isSealed(o);
      const row: Row = { ...o, pending: !blocked, failed: blocked, blocked };
      this.messages.update((list) => [...list, row]);
      if (!blocked) void this.deliver(row);
    }
  }

  protected async discardFailed(row: Row) {
    const session = this.chatSession();
    if (!row.failed || row.sender_id !== this.composerOwner()) return;
    if (
      !(await confirmAction(this.dialog, {
        title: 'Discard unsent message?',
        message: 'This removes the saved copy from this browser.',
        confirmLabel: 'Discard',
        destructive: true,
      }))
    )
      return;
    if (session !== this.chatSession() || this.destroyRef.destroyed) return;
    await this.withReviewLock(row, async () => {
      const removed = row.memoryOnly || (await outboxRemove(row.sender_id!, row.client_id!));
      if (session !== this.chatSession() || this.destroyRef.destroyed) return;
      if (!removed) {
        this.notify.error(
          null,
          'Could not discard the message. Check browser storage and try again.',
        );
        return;
      }
      this.forgetLocal(row, true);
      if (row === this.reviewed()) this.cancelReview();
    });
  }

  protected async recoverFailed(row: Row) {
    const user = this.composerOwner();
    if (
      !user ||
      user !== row.sender_id ||
      !row.failed ||
      !(await this.reviewAvailable(row)) ||
      !this.keysReady() ||
      this.sealing() ||
      this.reviewed()
    )
      return;
    if (
      this.picked().length ||
      this.form.controls.body.value ||
      this.preparing() ||
      this.voice.active()
    ) {
      this.notify.error(null, 'Finish the current draft first.');
      return;
    }
    const session = this.chatSession();
    const revision = this.secure.revision();
    this.sealing.set(true);
    try {
      const { text, media } = isSealed(row)
        ? await this.secure.recover(user, row)
        : { text: row.body, media: [] };
      const target = row.reply_to
        ? (this.quoted().get(row.reply_to) ??
          (await this.data.byIds(row.channel_id, [row.reply_to]))[0])
        : undefined;
      if (
        this.destroyRef.destroyed ||
        session !== this.chatSession() ||
        !(await this.reviewAvailable(row)) ||
        revision !== this.secure.revision() ||
        !this.keysReady()
      )
        return;
      if (row.expires_at && Date.parse(row.expires_at) <= chatNow()) throw new ChatRetryExpired();
      this.previousTimer = this.timer();
      this.wrapMode.set(
        row.view_once
          ? 'hidden'
          : row.gift
            ? (row.payload as unknown as SealedPayload)?.gamble
              ? 'gamble'
              : 'gift'
            : 'none',
      );
      this.picked.set(
        media.map((item) => ({
          ...item,
          url: item.video?.poster ?? URL.createObjectURL((item.audio ?? item.photo!).blob),
        })),
      );
      this.form.controls.body.setValue(text);
      for (const id of row.mentions ?? []) this.mentionIds.add(id);
      const reply =
        target &&
        !target.deleted_at &&
        (!target.expires_at || Date.parse(target.expires_at) > chatNow())
          ? target
          : null;
      this.replyingTo.set(reply);
      if (row.expires_at)
        this.setTimer(Math.round((Date.parse(row.expires_at) - Date.parse(row.created_at)) / 1000));
      this.reviewed.set(row);
      if (row.reply_to && !reply)
        this.notify.error(
          null,
          'The original message is unavailable. This will send without a reply.',
        );
      else if (row.deliveryUnknown)
        this.notify.error(null, 'Delivery is unconfirmed. Sending again could create a duplicate.');
      else this.notify.success('Review the recipients and press Send when ready.');
      afterNextRender(() => this.autosize(), { injector: this.injector });
    } catch {
      if (!this.destroyRef.destroyed && session === this.chatSession())
        this.notify.error(null, 'Could not restore this message. Check chat keys.');
    } finally {
      if (!this.destroyRef.destroyed && session === this.chatSession()) this.sealing.set(false);
    }
  }

  private async loadOthersEdits(ids: string[]): Promise<void> {
    const session = this.chatSession();
    try {
      const found = await this.data.othersEdits(ids);
      if (!found.size || session !== this.chatSession() || this.destroyRef.destroyed) return;
      this.othersEdits.update((prev) => new Map([...prev, ...found]));
    } catch (e) {
      console.warn('Could not load edits', e);
    }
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

  protected nameOf(userId: string): string {
    const m = this.members().get(userId);
    return m ? displayName(m.profile) : 'Former member';
  }

  private myReaction(m: Row): string | null {
    const me = this.myId();
    return (me && this.reactions().get(m.id)?.get(me)) || null;
  }

  protected chipTotal(list: Chip[]): number {
    return list.reduce((n, c) => n + c.count, 0);
  }
  protected chipMine(list: Chip[]): boolean {
    return list.some((c) => c.mine);
  }
  protected chipNames(list: Chip[]): string {
    return list.map((c) => c.names).join(', ');
  }
  protected chipLabel(list: Chip[]): string {
    return `Reactions: ${list.map((c) => `${c.emoji} ${c.count}`).join(', ')}. Tap to see who reacted`;
  }

  /** Double-tap: same emoji as mine removes it, another one switches to it. */
  private toggleReaction(m: Row, emoji: string): void {
    if (this.channel()?.is_archived) return;
    const adding = this.myReaction(m) !== emoji;
    if (adding) noteReaction(emoji);
    void this.react(m, adding ? emoji : null);
  }

  /** Tapping the reactions pill: who reacted with what; tapping my own row removes mine. */
  protected openReactions(m: Row): void {
    const me = this.myId();
    const byUser = this.reactions().get(m.id);
    if (!byUser?.size) return;
    const entries: ReactionEntry[] = [...byUser].map(([userId, emoji]) => {
      const p = this.person(userId);
      return {
        userId,
        emoji,
        mine: userId === me,
        name: p?.name ?? this.nameOf(userId),
        avatarPath: p?.avatarPath ?? null,
        avatarUrl: p?.avatarUrl ?? null,
      };
    });
    const ref = this.sheet.open<ReactionsSheet, ReactionEntry[], 'remove'>(ReactionsSheet, {
      data: entries,
      ariaLabel: 'Reactions',
    });
    ref.afterDismissed().subscribe((result) => {
      if (result === 'remove' && !this.channel()?.is_archived) {
        const before = this.myReaction(m);
        void this.react(m, null);
        if (before) this.notify.undoable('Reaction removed', () => this.react(m, before));
      }
    });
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

  private readonly sealedMessages = viewChildren(SealedMessage);

  private copyText(m: Row): string | null {
    if (!isSealed(m)) return isEncryptedText(m.body) ? null : m.body;
    return (
      this.sealedMessages()
        .find((view) => view.row().id === m.id)
        ?.copyableText() ?? null
    );
  }

  private sameEnvelope(a: Message, b: Message): boolean {
    if (
      a.id !== b.id ||
      a.channel_id !== b.channel_id ||
      a.client_id !== b.client_id ||
      a.sender_id !== b.sender_id ||
      a.reply_to !== b.reply_to ||
      a.deleted_at ||
      b.deleted_at ||
      !isSealed(a) ||
      !isSealed(b)
    )
      return false;
    const left = a.payload as { sealed: string; version?: number };
    const right = b.payload as { sealed: string; version?: number };
    return left.sealed === right.sealed && left.version === right.version;
  }

  private openedMessage(m: Message): Opened | null {
    return (
      this.sealedMessages()
        .find((view) => this.sameEnvelope(view.row(), m))
        ?.openedContent() ?? null
    );
  }

  private messageGuard(m: Message) {
    const session = this.chatSession();
    const revision = this.secure.revision();
    return () =>
      !this.destroyRef.destroyed &&
      session === this.chatSession() &&
      revision === this.secure.revision() &&
      !!this.composerOwner() &&
      this.retained(m) &&
      this.messages().some((row) => row.id === m.id && !row.deleted_at);
  }

  protected openActions(m: Row): void {
    if (!this.composerOwner() || m.pending || m.failed || m.deleted_at) return;
    const session = this.chatSession();
    const mine = m.sender_id === this.myId();
    const user = m.kind === 'user';
    const locked = isEncryptedText(m.body);
    const opened = isSealed(m) ? this.openedMessage(m) : null;
    const readable =
      user &&
      !locked &&
      !m.view_once &&
      (!m.gift || this.giftOpened(m)) &&
      (!isSealed(m) || !!opened);
    const byUser = this.reactions().get(m.id);
    const data: MessageActionsData = {
      mine: this.myReaction(m),
      canReact: !this.channel()?.is_archived,
      canCopy: readable && !!this.copyText(m),
      canForward: readable && !m.view_once && !this.channel()?.is_archived && !m.expires_at,
      canReply: this.canSwipeReply(m),
      canEdit:
        readable &&
        mine &&
        !m.location &&
        !opened?.location &&
        !this.channel()?.is_archived &&
        !m.view_once &&
        !!opened?.audience &&
        !opened.earlierKey,
      gamble:
        this.club.isAdmin() &&
        user &&
        !m.view_once &&
        !m.expires_at &&
        !this.gambles().has(m.id) &&
        (!m.gift || this.checkedGifts.has(m.id)) &&
        (isSealed(m)
          ? !!opened?.files.some((f) => !f.mime.startsWith('audio/'))
          : photosOf(m).some((p) => p.kind !== 'audio')),
      gift:
        !this.gambles().has(m.id) &&
        (!m.gift || this.checkedGifts.has(m.id)) &&
        // Your own photos, or anyone's for admins.
        (mine || this.club.isAdmin()) &&
        user &&
        !m.view_once &&
        (m.gift ||
          (isSealed(m)
            ? opened?.files.some((f) => !f.mime.startsWith('audio/'))
            : photosOf(m).some((p) => p.kind !== 'audio')))
          ? m.gift
            ? 'unwrap'
            : 'wrap'
          : null,
      canDelete: user && (mine || this.club.isAdmin()),
      pin:
        user && !this.channel()?.is_archived && !m.expires_at
          ? m.pinned_at
            ? 'unpin'
            : 'pin'
          : null,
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
        if (!a || this.destroyRef.destroyed || session !== this.chatSession()) return;
        if (a.type === 'react') void this.react(m, a.emoji);
        else if (a.type === 'reply') this.startReply(m);
        else if (a.type === 'copy') {
          const text = this.copyText(m);
          if (text && this.clipboard.copy(text)) this.notify.success('Copied');
        } else if (a.type === 'edit') void this.editMessage(m);
        else if (a.type === 'forward') void this.forward(m);
        else if (a.type === 'delete') this.remove(m);
        else if (a.type === 'pin') void this.togglePin(m);
        else if (a.type === 'gamble') void this.makeGamble(m);
        else if (a.type === 'gift') void this.setGift(m, !m.gift);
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
  /** Swipe right on a message to reply (like Messenger). */
  private swipe: { el: HTMLElement; m: Row; x: number; y: number; dx: number; on: boolean } | null =
    null;
  private static readonly SWIPE_REPLY = 56;

  private canSwipeReply(m: Row): boolean {
    return (
      this.canPost() &&
      m.kind === 'user' &&
      !isEncryptedText(m.body) &&
      !m.deleted_at &&
      !m.pending &&
      !m.failed &&
      !this.channel()?.is_archived
    );
  }

  protected pressStart(e: PointerEvent, m: Row): void {
    if (e.pointerType !== 'touch') return;
    this.cancelPress();
    this.pressFired = false;
    this.pressAt = { x: e.clientX, y: e.clientY };
    this.swipe =
      this.canSwipeReply(m) && e.currentTarget instanceof HTMLElement
        ? { el: e.currentTarget, m, x: e.clientX, y: e.clientY, dx: 0, on: false }
        : null;
    this.pressTimer = setTimeout(() => {
      this.pressFired = true;
      this.openActions(m);
      setTimeout(() => (this.pressFired = false), 800);
    }, 500);
  }

  protected pressMove(e: PointerEvent): void {
    if (this.pressAt && Math.hypot(e.clientX - this.pressAt.x, e.clientY - this.pressAt.y) > 10)
      this.cancelPress();
    const sw = this.swipe;
    if (!sw) return;
    const dx = e.clientX - sw.x;
    const dy = e.clientY - sw.y;
    if (!sw.on) {
      if (Math.abs(dy) > 12 && Math.abs(dy) > Math.abs(dx)) {
        this.swipe = null; // scrolling
        return;
      }
      if (dx < 12 || dx < Math.abs(dy) * 1.5) return;
      sw.on = true;
      sw.el.classList.add('chat-swiping');
    }
    // Follows the finger, then slows down past the reply point.
    const t = ChannelPage.SWIPE_REPLY;
    const move = Math.max(0, dx <= t ? dx : t + (dx - t) * 0.3);
    const ready = move >= t;
    if (ready && sw.dx < t) navigator.vibrate?.(8);
    sw.dx = move;
    sw.el.style.setProperty('--chat-swipe', `${Math.min(move, 90)}px`);
    sw.el.style.setProperty('--chat-swipe-o', String(Math.min(1, move / t)));
    sw.el.classList.toggle('chat-swipe-ready', ready);
  }

  /** Ends a swipe; true when it was one (so the tap/double-tap logic skips it). */
  private endSwipe(): boolean {
    const sw = this.swipe;
    this.swipe = null;
    if (!sw?.on) return false;
    sw.el.classList.remove('chat-swiping', 'chat-swipe-ready');
    sw.el.style.removeProperty('--chat-swipe');
    sw.el.style.removeProperty('--chat-swipe-o');
    if (sw.dx >= ChannelPage.SWIPE_REPLY) this.startReply(sw.m);
    return true;
  }

  protected pressEnd(e?: PointerEvent, m?: Row): void {
    this.cancelPress();
    if (this.endSwipe()) return;
    // Double tap (touch): ❤️, like Messenger.
    if (!e || !m || e.pointerType === 'mouse' || this.pressFired || isControl(e.target)) return;
    const now = Date.now();
    if (this.lastTap?.id === m.id && now - this.lastTap.at < 320) {
      this.lastTap = null;
      e.preventDefault();
      this.heart(m);
    } else {
      this.lastTap = { id: m.id, at: now };
    }
  }

  /** Mouse double-click (touch double taps are handled in pressEnd). */
  protected onDoubleClick(e: MouseEvent, m: Row): void {
    if (isControl(e.target) || Date.now() - this.heartAt < 600) return;
    window.getSelection()?.removeAllRanges();
    this.heart(m);
  }

  private lastTap: { id: string; at: number } | null = null;
  private heartAt = 0;
  /** Message showing the heart burst. */
  protected readonly burst = signal<string | null>(null);
  private burstTimer: ReturnType<typeof setTimeout> | null = null;

  /** Toggles my ❤️ on a message; adding it shows a short heart burst. */
  private heart(m: Row): void {
    if (m.pending || m.failed || m.deleted_at || this.channel()?.is_archived) return;
    this.heartAt = Date.now();
    const adding = this.myReaction(m) !== HEART;
    this.toggleReaction(m, HEART);
    if (!adding) return;
    navigator.vibrate?.(10);
    this.burst.set(null);
    if (this.burstTimer) clearTimeout(this.burstTimer);
    afterNextRender(() => this.burst.set(m.id), { injector: this.injector });
    this.burstTimer = setTimeout(() => this.burst.set(null), 800);
  }

  private cancelPress(): void {
    if (this.pressTimer) clearTimeout(this.pressTimer);
    this.pressTimer = null;
    this.pressAt = null;
  }

  async onPhotosPicked(e: Event): Promise<void> {
    const input = e.target as HTMLInputElement;
    const files = [...(input.files ?? [])];
    input.value = '';
    await this.addFiles(files);
  }

  /** Photos and videos into the message being written (gallery, or shared from another app). */
  private async addFiles(files: File[]): Promise<void> {
    if (!files.length) return;
    const session = this.chatSession();
    const revision = this.secure.revision();
    const room = 2 - this.picked().length;
    if (files.length > room) this.notify.success('Up to 2 photos or videos per message.');
    this.preparing.set(true);
    try {
      for (const file of files.slice(0, Math.max(0, room))) {
        if (file.type.startsWith('video/')) {
          if (this.picked().some((p) => p.video)) {
            this.notify.success('One video per message.');
            continue;
          }
          this.videoProgress.set(0);
          const { video, cut } = await shrinkVideo(file, (f) => this.videoProgress.set(f));
          if (
            this.destroyRef.destroyed ||
            session !== this.chatSession() ||
            revision !== this.secure.revision()
          )
            return;
          this.picked.update((list) => [...list, { url: video.poster, video }]);
          if (cut) this.notify.success('Videos are cut to their first 5 seconds.');
        } else {
          const photo = await shrinkPhoto(file);
          if (
            this.destroyRef.destroyed ||
            session !== this.chatSession() ||
            revision !== this.secure.revision()
          )
            return;
          this.picked.update((list) => [...list, { url: URL.createObjectURL(photo.blob), photo }]);
        }
      }
    } catch (err) {
      this.notify.error(err, 'Could not use that file.');
    } finally {
      this.preparing.set(false);
      this.videoProgress.set(null);
    }
  }

  /** ＋ → Club emoji: pick one (or add/remove); it goes into the message at the cursor. */
  protected async openClubEmoji(): Promise<void> {
    const clubId = this.club.clubId();
    const me = this.myId();
    if (!clubId || !me) return;
    const { ClubEmojiSheet } = await import('../emoji/club-emoji.sheet');
    const code = await firstValueFrom(
      this.sheet
        .open<ClubEmojiSheet, ClubEmojiSheetData, string>(ClubEmojiSheet, {
          data: { clubId, myId: me, isAdmin: this.club.isAdmin() },
          ariaLabel: 'Club emoji',
        })
        .afterDismissed(),
    );
    if (!code) return;
    const box = this.box()?.nativeElement;
    const value = this.form.controls.body.value;
    const at = box?.selectionStart ?? value.length;
    const end = box?.selectionEnd ?? at;
    const before = value.slice(0, at);
    const pad = before && !/\s$/.test(before) ? ' ' : '';
    const next = `${before}${pad}${code} ${value.slice(end)}`;
    this.form.controls.body.setValue(next);
    this.saveDraft();
    afterNextRender(
      () => {
        this.autosize();
        const pos = before.length + pad.length + code.length + 1;
        box?.focus();
        box?.setSelectionRange(pos, pos);
      },
      { injector: this.injector },
    );
  }

  private async editMessage(m: Row): Promise<void> {
    const user = this.composerOwner();
    const active = this.messageGuard(m);
    if (!active() || !user || m.sender_id !== user || m.location || isEncryptedText(m.body)) return;
    const { EditMessageDialog } = await import('./edit-message.dialog');
    if (!active()) return;
    const opened = this.openedMessage(m);
    if (!isSealed(m) || m.view_once || !opened?.audience || opened.location || opened.earlierKey)
      return;
    const ref = this.dialog.open<EditMessageDialog, EditData, Message>(EditMessageDialog, {
      data: {
        row: m,
        user,
        body: opened?.text ?? m.body,
        hasFiles: !!(opened?.files.length || photosOf(m).length),
        active,
      },
      width: '430px',
      maxWidth: '95vw',
    });
    const unregister = this.destroyRef.onDestroy(() => ref.close());
    const saved = await firstValueFrom(ref.afterClosed());
    unregister();
    if (saved && active()) this.upsert(saved);
  }

  private async legacyMedia(m: Row): Promise<MediaInput[]> {
    return Promise.all(
      photosOf(m).map(async (item): Promise<MediaInput> => {
        const url = await this.data.photoUrl(item.path);
        if (!url) throw new Error('Attachment not available');
        const response = await fetch(url);
        if (!response.ok) throw new Error('Attachment not available');
        const blob = await response.blob();
        if (item.kind === 'audio')
          return {
            audio: {
              blob,
              duration: item.duration!,
              peaks: item.peaks ?? '',
              ext: blob.type.includes('webm') ? 'webm' : blob.type.includes('ogg') ? 'ogg' : 'm4a',
            },
          };
        if (item.kind === 'video')
          return {
            video: {
              blob,
              width: item.w,
              height: item.h,
              duration: item.duration!,
              poster: item.poster!,
              ext: blob.type.includes('webm') ? 'webm' : 'mp4',
            },
          };
        return { photo: await shrinkPhoto(new File([blob], 'photo', { type: blob.type })) };
      }),
    );
  }

  private async forward(m: Row): Promise<void> {
    const channel = this.channel(),
      clubId = this.club.clubId(),
      me = this.composerOwner();
    const current = this.messageGuard(m);
    const active = () =>
      current() &&
      this.messages().some(
        (row) =>
          row.id === m.id && row.updated_at === m.updated_at && (!row.gift || this.giftOpened(row)),
      );
    if (
      !channel ||
      !clubId ||
      !me ||
      !active() ||
      m.view_once ||
      m.expires_at ||
      isEncryptedText(m.body)
    )
      return;
    const { ForwardDialog } = await import('./forward.dialog');
    if (!active()) return;
    const ref = this.dialog.open<ForwardDialog, ForwardData, ForwardTarget>(ForwardDialog, {
      data: {
        clubId,
        myId: me,
        isAdmin: this.club.isAdmin(),
        fromChannelId: channel.id,
        fromTemporary: channel.kind === 'direct' || !!channel.expires_at,
        members: [...this.members().values()],
      },
      width: '420px',
      maxWidth: '95vw',
      autoFocus: false,
    });
    const guard = effect(
      () => {
        if (!active()) ref.close();
      },
      { injector: this.injector },
    );
    const unregister = this.destroyRef.onDestroy(() => ref.close());
    const target = await firstValueFrom(ref.afterClosed());
    guard.destroy();
    unregister();
    if (!target || !active()) return;
    try {
      const to =
        target.kind === 'channel'
          ? target.id
          : (await this.data.openDirect(clubId, target.userId)).id;
      if (!active()) return;
      const status = await this.secure.inspect(me, to);
      if (!active()) return;
      if (
        !status.unlocked ||
        status.peers.some((p) => p.changed) ||
        (target.kind === 'person' &&
          !status.peers.some((p) => p.user === target.userId && canReceive(p)))
      ) {
        this.notify.error(null, 'Open the destination chat and check its keys first.');
        return;
      }
      const missing = status.peers.filter((p) => !canReceive(p)).length;
      if (
        missing &&
        !(await confirmAction(this.dialog, {
          title: 'Forward to ' + target.name + '?',
          message:
            missing === status.peers.length
              ? 'Only you can read this copy. Others may get an alert.'
              : missing + ' members without keys won’t be able to read this copy.',
          confirmLabel: 'Forward',
        }))
      )
        return;
      if (!active()) return;
      // Always re-encrypt using the destination roster and fresh paths. A
      // forwarded location is a single spot, never a new live subscription.
      const source = this.messages().find((x) => x.id === m.id);
      if (!source || source.updated_at !== m.updated_at) throw new Error('Message changed.');
      const item = isSealed(m) ? await this.secure.open(me, m) : null;
      const loc = item?.location ?? this.locationOf(m);
      const copy = item
        ? await this.secure.copyMedia(me, item)
        : { text: m.body, media: await this.legacyMedia(m) };
      if (!active()) return;
      await this.secure.post(
        me,
        to,
        status,
        copy.text,
        copy.media,
        { forwarded: true, location: loc ? { ...loc, at: loc.at ?? m.created_at } : undefined },
        undefined,
        active,
      );
      if (active()) this.notify.success('Forwarded to ' + target.name);
    } catch {
      if (active())
        this.notify.error(
          null,
          'Could not confirm forwarding. Check the destination chat before trying again.',
        );
    }
  }

  protected readonly sharingLocation = signal(false);
  protected async shareLocation(minutes: 15 | 60 | null): Promise<void> {
    const channel = this.channel(),
      user = this.composerOwner(),
      status = this.status();
    if (
      !channel ||
      !user ||
      !status ||
      !this.keysReady() ||
      !this.canPost() ||
      this.sharingLocation() ||
      this.sealing()
    )
      return;
    if (this.timer()) {
      this.notify.error(null, 'Turn off the message timer before sharing a location.');
      return;
    }
    const session = this.chatSession(),
      revision = this.secure.revision();
    const active = () =>
      session === this.chatSession() &&
      this.composerOwner() === user &&
      this.canPost() &&
      revision === this.secure.revision();
    this.sharingLocation.set(true);
    try {
      if (
        status.peers.length &&
        (!status.peers.some(canReceive) || status.peers.some((p) => p.needsDevice)) &&
        !(await confirmAction(this.dialog, {
          title: 'Share a location?',
          message: status.peers.some(canReceive)
            ? 'Some members have no device ready and won’t see this location.'
            : 'Only you can see this location. Other members may get an alert.',
          confirmLabel: 'Share',
        }))
      )
        return;
      if (!active()) return;
      let position;
      try {
        position = await currentPosition();
      } catch (e) {
        if (active()) this.notify.error(null, locationError(e));
        return;
      }
      if (!active()) return;
      const saved = await this.secure.post(
        user,
        channel.id,
        status,
        '',
        [],
        { location: { ...position, at: new Date(chatNow()).toISOString() } },
        minutes ?? undefined,
        active,
      );
      if (!active()) return;
      this.upsert(saved);
      this.scrollToBottom(true);
      if (minutes && saved.sealed_live_until) {
        this.live.start(saved, position);
        this.notify.success('Sharing your live location while GangGang is open.');
      }
    } catch {
      if (active())
        this.notify.error(
          null,
          'Could not confirm location sharing. Check this chat before trying again.',
        );
    } finally {
      this.sharingLocation.set(false);
    }
  }

  protected async stopLive(m: Row): Promise<void> {
    try {
      if (this.live.active()?.messageId === m.id) await this.live.stop();
      else await this.data.stopLiveLocation(m.id);
      const until = new Date(chatNow()).toISOString();
      const latest = this.messages().find((x) => x.id === m.id);
      if (latest)
        this.upsert(
          isSealed(latest)
            ? { ...latest, sealed_live_until: until }
            : { ...latest, live_until: until },
        );
    } catch (e) {
      this.notify.error(e, 'Could not stop sharing.');
    }
  }

  protected locationOf(
    m: Row,
  ): { lat: number; lng: number; acc: number; at: string | null } | null {
    const l = m.location as { lat?: number; lng?: number; acc?: number; at?: string } | null;
    if (!l || typeof l.lat !== 'number' || typeof l.lng !== 'number') return null;
    return { lat: l.lat, lng: l.lng, acc: l.acc ?? 0, at: l.at ?? null };
  }

  /** The 🎤 button: starts recording (asks for the microphone the first time). */
  protected async startVoice(): Promise<void> {
    if (!this.keysReady() || !this.canRestoreDraft()) return;
    this.voice.onLimit = () => void this.sendVoice();
    try {
      await this.voice.start();
      // The microphone permission prompt may outlast another composer action.
      if (
        !this.keysReady() ||
        this.form.controls.body.value ||
        this.picked().length ||
        this.sealing() ||
        this.preparing() ||
        this.reviewed()
      )
        this.voice.cancel();
    } catch (e) {
      const name = (e as DOMException).name;
      this.notify.error(
        e,
        name === 'NotAllowedError'
          ? 'Microphone access is blocked. Allow it for GangGang in your phone or browser settings.'
          : "Couldn't start recording.",
      );
    }
  }

  protected cancelVoice(): void {
    this.voice.cancel();
  }

  /** Stops recording and sends it like a photo message (uploads, then posts). */
  protected async sendVoice(): Promise<void> {
    if (!this.voice.active()) return;
    const session = this.chatSession();
    const revision = this.secure.revision();
    const clip = await this.voice.stop();
    if (
      this.destroyRef.destroyed ||
      session !== this.chatSession() ||
      revision !== this.secure.revision() ||
      !this.keysReady()
    )
      return;
    if (!clip) {
      this.notify.success('Too short. Hold on a little longer.');
      return;
    }
    // Recording hides the editor. Never send text that appeared while it was hidden.
    if (
      this.form.controls.body.value ||
      this.picked().length ||
      this.preparing() ||
      this.reviewed()
    ) {
      this.notify.error(null, 'Voice note not sent. Finish the current draft first.');
      return;
    }
    this.picked.set([{ url: URL.createObjectURL(clip.blob), audio: clip }]);
    await this.submit();
  }

  /** A voice message's recording, stored or still sending. */
  protected voiceOf(
    m: Row,
  ): { path: string | null; localUrl: string | null; duration: number; peaks: string } | null {
    const local = m.localPhotos?.find((p) => p.audio);
    if (local) {
      return {
        path: null,
        localUrl: local.url,
        duration: local.duration ?? 0,
        peaks: local.peaks ?? '',
      };
    }
    const a = photosOf(m).find((p) => p.kind === 'audio');
    return a
      ? { path: a.path, localUrl: null, duration: a.duration ?? 0, peaks: a.peaks ?? '' }
      : null;
  }

  protected clock(seconds: number): string {
    const s = Math.floor(seconds);
    return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
  }

  /** The camera button: tap for a photo, hold for a video (code loads only when opened). */
  protected async openCameraPicker(): Promise<void> {
    const session = this.chatSession();
    const revision = this.secure.revision();
    const active = () =>
      !this.destroyRef.destroyed &&
      session === this.chatSession() &&
      revision === this.secure.revision();
    const { openCamera } = await import('./camera.dialog');
    if (!active()) return;
    const result = await openCamera(this.dialog);
    if (!result || !active()) return;
    if ('video' in result) {
      if (this.picked().some((p) => p.video)) {
        this.notify.success('One video per message.');
        return;
      }
      this.picked.update((list) => [...list, { url: result.video.poster, video: result.video }]);
    } else {
      const photo = result.photo;
      this.picked.update((list) => [...list, { url: URL.createObjectURL(photo.blob), photo }]);
    }
    this.box()?.nativeElement.focus();
  }

  protected unpick(index: number): void {
    const p = this.picked()[index];
    if (p) URL.revokeObjectURL(p.url);
    this.picked.update((list) => list.filter((_, i) => i !== index));
    if (!this.picked().length) this.wrapMode.set('none');
    this.endEmptyReview();
  }

  private clearPicked(): void {
    for (const p of this.picked()) URL.revokeObjectURL(p.url);
    this.picked.set([]);
    this.wrapMode.set('none');
  }

  /** Broadcast presence only, never draft content. */
  protected onTyping(): void {
    const body = this.form.controls.body.value;
    if (!this.composerOwner() || !this.keysReady() || !body.trim() || containsChatKey(body)) return;
    const now = Date.now();
    if (now - this.lastTypingSent < 2500) return;
    this.lastTypingSent = now;
    this.typingLink?.send();
  }

  private markTyping(uid: string): void {
    clearTimeout(this.typingTimers.get(uid));
    this.typingTimers.set(
      uid,
      setTimeout(() => this.stopTyping(uid), 4000),
    );
    if (!this.typingIds().includes(uid)) {
      this.typingIds.update((ids) => [...ids, uid]);
      if (this.stickToBottom) this.scrollToBottom(true);
    }
  }

  private stopTyping(uid: string): void {
    clearTimeout(this.typingTimers.get(uid));
    this.typingTimers.delete(uid);
    if (this.typingIds().includes(uid))
      this.typingIds.update((ids) => ids.filter((x) => x !== uid));
  }

  private clearTyping(): void {
    for (const t of this.typingTimers.values()) clearTimeout(t);
    this.typingTimers.clear();
    this.typingIds.set([]);
  }

  protected toggleWrap(mode: 'hidden' | 'gift' | 'gamble'): void {
    if (this.sealing()) return;
    this.wrapMode.update((w) => (w === mode ? 'none' : mode));
  }

  /** Opened already (by me), or my own hidden photo: nothing to open. */
  protected hiddenDone(m: Row): boolean {
    const me = this.myId();
    return m.sender_id === me || (!!me && (m.opened_by ?? []).includes(me));
  }

  protected hiddenLabel(m: Row): string {
    const me = this.myId();
    const opened = m.opened_by ?? [];
    if (m.sender_id === me) {
      if (m.pending) return 'Sending…';
      return opened.length
        ? 'Opened by ' + opened.map((id) => this.nameOf(id)).join(', ')
        : 'Not opened yet';
    }
    return me && opened.includes(me) ? 'Opened' : `Tap to view · ${HIDDEN_SECONDS} seconds`;
  }

  protected openHidden(m: Row): void {
    const me = this.composerOwner();
    const current = this.messageGuard(m);
    if (!me || !m.view_once || this.hiddenDone(m) || m.pending || !current()) return;
    const ref = openHiddenPhoto(this.dialog, async () => {
      await Promise.resolve();
      // Verify the signed attachment before using the single opening attempt.
      const content = isSealed(m) ? await this.secure.open(me, m) : null;
      if (!current() || ref.getState() !== MatDialogState.OPEN) return [];
      const photos = await this.data.openHidden(m.id, me);
      if (!current()) return [];
      const latest = this.messages().find((row) => row.id === m.id);
      if (latest && !this.hiddenDone(latest))
        this.upsert({ ...latest, opened_by: [...latest.opened_by, me] });
      if (ref.getState() !== MatDialogState.OPEN) return [];
      const blobs = content
        ? await Promise.all(content.files.map((file) => this.secure.download(me, file)))
        : await Promise.all(photos.map((p) => this.data.hiddenPhotoBlob(p.path)));
      if (!current() || blobs.some((blob) => !blob)) return [];
      return blobs.map((blob) => URL.createObjectURL(blob!));
    });
    const guard = effect(
      () => {
        if (!current()) ref.close();
      },
      { injector: this.injector },
    );
    const unregister = this.destroyRef.onDestroy(() => ref.close());
    ref.afterClosed().subscribe(() => {
      guard.destroy();
      unregister();
    });
  }

  private async loadGambles(ids: string[]): Promise<boolean> {
    const me = this.composerOwner();
    if (!ids.length || !me) return false;
    const session = this.chatSession(),
      revision = this.historyRevision;
    try {
      const [found, bets, opens] = await Promise.all([
        this.data.gambles(ids),
        this.data.myBets(ids, me),
        this.data.myFreeOpens(ids, me),
      ]);
      if (
        this.destroyRef.destroyed ||
        session !== this.chatSession() ||
        revision !== this.historyRevision ||
        this.composerOwner() !== me
      )
        return false;
      const games = new Map(this.gambles());
      for (const id of ids) {
        const row = this.messages().find((m) => m.id === id);
        if (!row?.gift || row.deleted_at || !this.retained(row)) continue;
        this.checkedGifts.add(id);
        const game = found.get(id);
        if (game) {
          if (
            !games.has(id) &&
            this.unwrapped().has(id) &&
            row.sender_id !== me &&
            game.created_by !== me
          ) {
            this.unwrapped.update((prev) => {
              const copy = new Set(prev);
              copy.delete(id);
              return copy;
            });
          }
          games.set(id, game);
        }
      }
      this.gambles.set(games);
      if (bets.size) this.myBets.update((prev) => new Map([...prev, ...bets]));
      if (opens.size) this.freeOpened.update((prev) => new Set([...prev, ...opens]));
      return true;
    } catch {
      return false;
    }
  }

  // Ordinary wrapping lasts for this visit. A gamble stays locked until a bet
  // or a free opening is confirmed by the service, including on other devices.
  protected giftOpened(m: Row): boolean {
    if (this.myBets().has(m.id) || this.freeOpened().has(m.id)) return true;
    const game = this.gambles().get(m.id);
    return (
      this.unwrapped().has(m.id) &&
      (!game || m.sender_id === this.myId() || game.created_by === this.myId())
    );
  }

  protected async unwrap(m: Row): Promise<void> {
    const me = this.composerOwner();
    const clubId = this.channel()?.club_id;
    const current = this.messageGuard(m);
    const active = () =>
      current() &&
      this.messages().some((row) => row.gift && (row === m || this.sameEnvelope(row, m)));
    if (
      !me ||
      !clubId ||
      this.openingGift() ||
      m.pending ||
      m.failed ||
      !m.gift ||
      m.view_once ||
      !active()
    )
      return;
    this.openingGift.set(m.id);
    try {
      // An existing surprise may have been made a gamble by an admin.
      if (!(await this.loadGambles([m.id]))) {
        if (active()) this.notify.error(null, 'Could not check the surprise. Try again.');
        return;
      }
      if (!active()) return;
      const gamble = this.gambles().get(m.id);
      if (gamble && m.sender_id !== me && gamble.created_by !== me && !this.giftOpened(m)) {
        try {
          if (isSealed(m)) {
            const content = await this.secure.open(me, m);
            if (!active()) return;
            // The file itself stays locked until the points transaction.
            // Verify the signed message and the references without fetching it.
            const paths = (m.payload as unknown as SealedPayload).paths;
            if (
              !content.files.length ||
              !Array.isArray(paths) ||
              paths.length !== content.files.length ||
              content.files.some(
                (file, i) => !file.path || file.path !== paths[i] || file.mime.startsWith('audio/'),
              )
            )
              throw new Error('Missing media');
          } else if (!photosOf(m).some((photo) => photo.path && photo.kind !== 'audio')) {
            throw new Error('Missing media');
          }
        } catch {
          if (active())
            this.notify.error(null, 'This device can’t open the surprise. No points were spent.');
          return;
        }
        if (!active()) return;
        const points =
          (await this.scores.forClub(clubId)).find((s) => s.user_id === me)?.points ?? 0;
        if (!active() || this.gambles().get(m.id) !== gamble) return;
        const valid = () => active() && this.gambles().get(m.id) === gamble;
        const ref = this.dialog.open<GambleBetDialog, GambleBetData, GambleBet | 'free'>(
          GambleBetDialog,
          {
            data: { gamble, points, user: me, active: valid },
            width: '420px',
            maxWidth: '94vw',
          },
        );
        this.guardGame(ref, valid);
        const result = await firstValueFrom(ref.afterClosed());
        if (!result || !valid()) return;
        if (result === 'free') {
          await this.data.openGambleFree(m.id, me);
          if (!valid()) return;
          this.freeOpened.update((prev) => new Set(prev).add(m.id));
        } else this.myBets.update((prev) => new Map(prev).set(m.id, result));
      }
      this.unwrapped.update((set) => new Set(set).add(m.id));
    } catch {
      if (active()) this.notify.error(null, 'Could not open this surprise. Try again.');
    } finally {
      if (this.openingGift() === m.id) this.openingGift.set(null);
    }
  }

  private guardGame(
    ref: { close: () => void; afterClosed: () => Observable<unknown> },
    active: () => boolean,
  ) {
    const guard = effect(
      () => {
        if (!active()) ref.close();
      },
      { injector: this.injector },
    );
    const unregister = this.destroyRef.onDestroy(() => ref.close());
    ref.afterClosed().subscribe(() => {
      guard.destroy();
      unregister();
    });
  }

  private async askGamble(
    data: GambleSetupData,
    active: () => boolean,
  ): Promise<GambleSetup | null> {
    const ref = this.dialog.open<GambleSetupDialog, GambleSetupData, GambleSetup>(
      GambleSetupDialog,
      {
        data,
        width: '440px',
        maxWidth: '94vw',
      },
    );
    this.guardGame(ref, active);
    return (await firstValueFrom(ref.afterClosed())) ?? null;
  }

  private async makeGamble(m: Row): Promise<void> {
    const me = this.composerOwner();
    const active = this.messageGuard(m);
    if (!me || !active() || !this.club.isAdmin() || m.view_once || m.expires_at) return;
    const game = await this.askGamble({ mode: 'convert' }, active);
    if (!game || !active() || !this.club.isAdmin()) return;
    try {
      await this.data.setGamble(m.id, game, me);
      if (!active()) return;
      const latest = this.messages().find((row) => row.id === m.id);
      if (!latest) return;
      const { question, option_a, option_b } = game;
      this.gambles.update((prev) =>
        new Map(prev).set(m.id, { question, option_a, option_b, message_id: m.id, created_by: me }),
      );
      this.checkedGifts.add(m.id);
      this.upsert({ ...latest, gift: true });
      this.notify.success('Now a gamble surprise 🎲');
    } catch (e) {
      if (active()) this.notify.error(e, 'Could not change it.');
    }
  }

  protected showBets(gamble: Gamble): void {
    const row = this.messages().find((m) => m.id === gamble.message_id);
    if (!row || gamble.created_by !== this.composerOwner()) return;
    const active = this.messageGuard(row);
    if (!active()) return;
    const ref = this.dialog.open<GambleBetsDialog, GambleBetsData>(GambleBetsDialog, {
      data: { gamble, nameOf: (id: string) => this.nameOf(id) },
      width: '420px',
      maxWidth: '94vw',
    });
    this.guardGame(ref, active);
  }

  private async setGift(m: Row, gift: boolean): Promise<void> {
    const user = this.composerOwner();
    const current = this.messageGuard(m);
    if (!user || !current()) return;
    try {
      await this.data.setGift(m.id, gift, user);
      if (!current()) return;
      const latest = this.messages().find((row) => row.id === m.id);
      if (!latest) return;
      this.unwrapped.update((ids) => {
        const next = new Set(ids);
        next.delete(m.id);
        return next;
      });
      this.upsert({ ...latest, gift });
      this.notify.success(gift ? 'Wrapped as a surprise' : 'Unwrapped');
    } catch (e) {
      if (current()) this.notify.error(e, 'Could not change it.');
    }
  }

  // ------------------------------------------------------------- unread line, voice, edits, seen, scheduled

  /** First message from others I hadn't read when the chat opened (the "New messages" line). */
  protected readonly unreadFrom = signal<string | null>(null);

  /** Opens at the "New messages" line when it's above the screen. */
  private scrollToUnread(): void {
    afterNextRender(
      () => {
        const line = this.host.nativeElement.querySelector<HTMLElement>('.chat-unread-line');
        const box = this.scroller()?.nativeElement;
        if (!line || !box) return;
        if (line.getBoundingClientRect().top >= box.getBoundingClientRect().top) return;
        this.stickToBottom = false;
        line.scrollIntoView({ block: 'start' });
      },
      { injector: this.injector },
    );
  }

  protected readonly voicePlays = signal(new Map<string, Set<string>>());

  protected voiceUnplayed(m: Row): boolean {
    const me = this.myId();
    return !!me && m.sender_id !== me && !this.voicePlays().get(m.id)?.has(me);
  }

  protected voicePlayedLabel(m: Row): string | null {
    if (m.sender_id !== this.myId()) return null;
    const n = this.voicePlays().get(m.id)?.size ?? 0;
    if (!n) return null;
    return this.channel()?.kind === 'direct' ? 'Played' : `Played by ${n}`;
  }

  protected voicePlayed(m: Row): void {
    const me = this.myId();
    if (!me) return;
    this.voicePlays.update((map) => {
      const next = new Map(map);
      next.set(m.id, new Set([...(map.get(m.id) ?? []), me]));
      return next;
    });
    void this.data.markVoicePlayed(m.id).catch((e) => console.warn(e));
  }

  protected async showEdits(e: Event, m: Row): Promise<void> {
    e.stopPropagation();
    const active = this.messageGuard(m);
    const user = this.composerOwner();
    if (!user || !active()) return;
    const { openEditHistory } = await import('./edit-history.dialog');
    const opened = this.openedMessage(m);
    if (!active() || (isSealed(m) && !opened)) return;
    const ref = openEditHistory(this.dialog, {
      messageId: m.id,
      body: opened?.text ?? m.body,
      active,
      encrypted: opened ? { row: m, user } : undefined,
      editedAt: [m.edited_at, this.othersEdits().get(m.id)?.at, m.created_at]
        .filter((t): t is string => !!t)
        .sort()
        .pop()!,
    });
    const unregister = this.destroyRef.onDestroy(() => ref.close());
    await firstValueFrom(ref.afterClosed());
    unregister();
  }

  /** Everyone who has read up to this message or later, with when they read the chat. */
  protected async showSeen(m: Row): Promise<void> {
    const at = Date.parse(m.created_at);
    const me = this.myId();
    const people = [...this.readStates()]
      .filter(([uid, t]) => uid !== me && uid !== m.sender_id && t >= at && this.inChannel(uid))
      .map(([uid, t]) => {
        const p = this.person(uid);
        return p ? { ...p, at: t } : null;
      })
      .filter((p) => !!p);
    const { openSeenBy } = await import('./seen-by.sheet');
    openSeenBy(this.sheet, people);
  }

  protected readonly scheduledCount = signal(0);

  private async loadScheduled(channelId: string): Promise<void> {
    const session = this.chatSession();
    const me = this.composerOwner();
    if (!me) return;
    try {
      const list = await this.data.scheduled(channelId, me);
      if (session === this.chatSession()) this.scheduledCount.set(list.length);
    } catch (e) {
      if (session === this.chatSession()) console.warn(e);
    }
  }

  protected async openScheduled(listOnly = true): Promise<void> {
    const channel = this.channel();
    const senderId = this.composerOwner();
    if (!channel || !senderId) return;
    const original = this.form.controls.body.value;
    const body = listOnly ? undefined : original.trim();
    const status = this.status();
    if (
      !listOnly &&
      (!body ||
        !this.keysReady() ||
        !this.canPost() ||
        this.reviewed() ||
        this.replyingTo() ||
        this.timer() ||
        this.picked().length ||
        this.sealing() ||
        this.preparing() ||
        containsChatKey(body) ||
        isEncryptedText(body))
    ) {
      this.notify.error(
        null,
        'Type a text message without attachments, a timer or a reply to schedule it.',
      );
      return;
    }
    const session = this.chatSession();
    const revision = this.secure.revision();
    const gained = body && status && this.additionalReaders(status);
    if (
      gained &&
      !(await confirmAction(this.dialog, {
        title: 'More people can read this draft',
        message: gained + ' will also receive this message.',
        confirmLabel: 'Continue to schedule',
      }))
    )
      return;
    const stillCurrent = () =>
      session === this.chatSession() &&
      revision === this.secure.revision() &&
      !this.destroyRef.destroyed &&
      this.composerOwner() === senderId &&
      (!body ||
        (this.canPost() &&
          this.sameAudience(status, this.status()) &&
          original === this.form.controls.body.value));
    if (!stillCurrent()) return;
    const snapshot = body ? this.secure.submittedDraft(senderId, channel.id, original) : undefined;
    const { openSchedule } = await import('./schedule.dialog');
    if (!stillCurrent()) return;
    const ref = openSchedule(this.dialog, {
      channelId: channel.id,
      senderId,
      body,
      status: this.keysReady() && this.canPost() && !channel.is_archived ? status : null,
      mentions: body && status ? this.selectedMentions(body, status) : [],
    });
    const guard = effect(
      () => {
        if (!stillCurrent()) ref.close();
      },
      { injector: this.injector },
    );
    const unregister = this.destroyRef.onDestroy(() => ref.close());
    const saved = await firstValueFrom(ref.afterClosed());
    guard.destroy();
    unregister();
    if (saved && body) {
      const ciphertext = await snapshot;
      if (ciphertext) await this.secure.clearSubmittedDraft(senderId, channel.id, ciphertext);
      if (
        session === this.chatSession() &&
        revision === this.secure.revision() &&
        original === this.form.controls.body.value
      ) {
        this.form.reset();
        this.mentionIds.clear();
        this.mentionQuery.set(null);
      }
    }
    if (session === this.chatSession()) void this.loadScheduled(channel.id);
  }

  // ------------------------------------------------------------- replies

  protected startReply(m: Row): void {
    if (this.sealing() || !this.canPost()) return;
    if (isEncryptedText(m.body)) return;
    this.replyingTo.set(m);
    afterNextRender(() => this.box()?.nativeElement.focus(), { injector: this.injector });
  }

  protected cancelReply(): void {
    this.replyingTo.set(null);
  }

  /** Name over a quote ("You" for my own messages). */
  protected quoteName(m: Row, object = false): string {
    if (m.sender_id === this.myId()) return object ? 'yourself' : 'You';
    return this.senderName(m);
  }

  /** One line for a quoted message: its text, or what it holds. */
  private excerpt(item: Opened): string {
    if (item.location) return '📍 Location';
    if (item.text) return item.text.length > 140 ? item.text.slice(0, 140) + '…' : item.text;
    const mime = item.files[0]?.mime ?? '';
    return mime.startsWith('audio/')
      ? '🎤 Voice message'
      : mime.startsWith('video/')
        ? '🎥 Video'
        : '📷 Photo';
  }

  protected quoteText(m: Row): string {
    if (m.deleted_at) return 'Message deleted';
    if (isEncryptedText(m.body)) return 'Encrypted text';
    if (m.view_once || m.gift) return '🎁 Surprise';
    if (isSealed(m)) {
      if (!this.retained(m)) return 'Message expired';
      if (!this.status()?.unlocked) return 'Encrypted message';
      const cached = this.excerpts().get(m.id);
      if (
        cached &&
        cached.user === this.myId() &&
        cached.revision === this.secure.revision() &&
        this.sameEnvelope(m, cached.row)
      )
        return cached.text;
      const item = this.openedMessage(m);
      return item ? this.excerpt(item) : 'Encrypted message';
    }
    const media = (m.photos ?? []) as { audio?: boolean; video?: boolean; poster?: string }[];
    const text = m.body.trim();
    if (text) return text.length > 140 ? text.slice(0, 140) + '…' : text;
    if (m.location) return '📍 Location';
    if (media.some((x) => x.audio)) return '🎤 Voice message';
    if (media.some((x) => x.video || x.poster)) return '🎥 Video';
    if (media.length) return media.length > 1 ? '📷 Photos' : '📷 Photo';
    return 'Message';
  }

  /** Tapping a quote scrolls to the original and highlights it. */
  protected jumpTo(id: string): void {
    const el = this.host.nativeElement.querySelector<HTMLElement>(`[data-mid="${id}"]`);
    if (!el) {
      void this.jumpToMessage(id);
      return;
    }
    el.scrollIntoView({ behavior: 'smooth', block: 'center' });
    this.flashId.set(id);
    setTimeout(() => this.flashId.update((x) => (x === id ? null : x)), 1600);
  }

  /** Scrolls to a message, loading older pages until it's there (up to ~1000 messages back). */
  protected async jumpToMessage(id: string): Promise<void> {
    for (let i = 0; i < 20 && !this.messages().some((x) => x.id === id); i++) {
      if (!this.hasOlder()) break;
      if (this.loadingOlder()) await new Promise((r) => setTimeout(r, 150));
      else await this.loadOlder();
    }
    if (!this.messages().some((x) => x.id === id)) {
      this.notify.success('That message is no longer here.');
      return;
    }
    this.stickToBottom = false;
    await new Promise<void>((r) => afterNextRender(() => r(), { injector: this.injector }));
    const el = this.host.nativeElement.querySelector<HTMLElement>(`[data-mid="${id}"]`);
    if (!el) return;
    el.scrollIntoView({ behavior: 'smooth', block: 'center' });
    this.flashId.set(id);
    setTimeout(() => this.flashId.update((x) => (x === id ? null : x)), 1600);
  }

  // ------------------------------------------------------------- pins

  private async loadPins(channelId: string): Promise<void> {
    const session = this.chatSession();
    const revision = this.historyRevision;
    try {
      const list = await this.data.pinned(channelId);
      if (
        !this.destroyRef.destroyed &&
        session === this.chatSession() &&
        revision === this.historyRevision
      )
        this.pins.set(list.filter((row) => !row.deleted_at && this.retained(row)));
    } catch (e) {
      console.warn('Could not load pinned messages', e);
    }
  }

  /** Keeps the pinned list in step with a changed message. */
  private syncPin(m: Message): void {
    const was = this.pins().some((p) => p.id === m.id);
    const is = !!m.pinned_at && !m.deleted_at;
    if (!was && !is) return;
    this.pins.update((list) => {
      const rest = list.filter((p) => p.id !== m.id);
      return is
        ? [...rest, m].sort((a, b) => (b.pinned_at ?? '').localeCompare(a.pinned_at ?? ''))
        : rest;
    });
  }

  protected pinText(m: Message): string {
    const text =
      isSealed(m) || m.gift || m.view_once
        ? this.quoteText(m)
        : isEncryptedText(m.body)
          ? 'Encrypted text'
          : m.body.trim() || mediaPreview(m);
    const who = m.sender_id === this.myId() ? 'You' : this.nameOf(m.sender_id ?? '');
    return `${who}: ${text}`;
  }

  /** Tap the pinned bar: go to that message, and the next tap shows the next pin. */
  protected nextPin(): void {
    const pin = this.pinShown();
    if (!pin) return;
    void this.jumpToMessage(pin.id);
    this.pinIndex.update((i) => i + 1);
  }

  private async togglePin(m: Row): Promise<void> {
    const pinned = !m.pinned_at;
    try {
      await this.data.setPin(m.id, pinned);
      const stamp = pinned ? new Date().toISOString() : null;
      const me = this.myId();
      this.messages.update((list) =>
        list.map((x) =>
          x.id === m.id ? { ...x, pinned_at: stamp, pinned_by: pinned ? me : null } : x,
        ),
      );
      this.syncPin({ ...m, pinned_at: stamp, pinned_by: pinned ? me : null });
      this.pinIndex.set(0);
      if (pinned) this.notify.success('Pinned to the top of this chat');
      else this.notify.undoable('Unpinned', () => this.togglePin({ ...m, pinned_at: null }));
    } catch (e) {
      this.notify.error(e, pinned ? 'Could not pin it.' : 'Could not unpin it.');
    }
  }

  // ------------------------------------------------------------- search

  protected async openSearch(): Promise<void> {
    const channel = this.room();
    const clubId = this.club.clubId();
    if (!channel || !clubId) return;
    const names: Record<string, string> = {};
    for (const id of this.members().keys()) names[id] = this.nameOf(id);
    const { openSearch } = await import('./search.dialog');
    const pick = await openSearch(this.dialog, {
      clubId,
      channelId: channel.id,
      chats: [
        {
          id: channel.id,
          slug: channel.slug,
          name: this.peer()?.name ?? channel.name,
          kind: channel.kind,
          visibility: channel.visibility,
          is_member: this.recipient(),
          expires_at: channel.expires_at,
        },
      ],
      names,
      myId: this.myId(),
    });
    if (pick) void this.jumpToMessage(pick.messageId);
  }

  /** Loads replied-to messages that are older than what's on screen. */
  private async fetchQuoted(channelId: string, ids: string[]): Promise<void> {
    const session = this.chatSession();
    const revision = this.historyRevision;
    ids.forEach((id) => this.fetchingQuoted.add(id));
    try {
      const rows = await this.data.byIds(channelId, ids);
      if (
        this.destroyRef.destroyed ||
        session !== this.chatSession() ||
        revision !== this.historyRevision
      )
        return;
      this.extraQuoted.update((map) => {
        const next = new Map(map);
        rows.forEach((r) => {
          if (this.retained(r)) next.set(r.id, r);
        });
        return next;
      });
    } catch (e) {
      console.warn('Could not load quoted messages', e);
    }
  }

  private endEmptyReview() {
    if (this.reviewed() && !this.form.controls.body.value.trim() && !this.picked().length)
      this.cancelReview();
  }

  protected cancelReview() {
    if (!this.reviewed()) return;
    this.reviewed.set(null);
    this.form.reset();
    this.clearPicked();
    this.replyingTo.set(null);
    this.mentionIds.clear();
    this.mentionQuery.set(null);
    this.timer.set(this.previousTimer);
  }

  protected saveDraft(): void {
    // Review edits are temporary. Keep the original encrypted outbox item
    // until the user sends or explicitly discards it.
    if (this.reviewed()) {
      this.endEmptyReview();
      return;
    }
    const me = this.composerOwner(),
      channel = this.channelId();
    if (me && channel) {
      this.rememberDraftAudience();
      this.secure.saveDraft(me, channel, this.form.controls.body.value, this.draftAudience);
    }
  }

  /** Deletes after a few seconds, with Undo; "Message deleted" shows straight away. */
  remove(m: Row): void {
    const original = this.messages().find((x) => x.id === m.id) ?? m;
    const restore = () =>
      this.messages.update((list) => list.map((x) => (x.id === m.id ? original : x)));
    this.messages.update((list) =>
      list.map((x) =>
        x.id === m.id ? { ...x, body: '', photos: [], deleted_at: new Date().toISOString() } : x,
      ),
    );
    this.notify.deferred(
      'Message deleted',
      async () => {
        try {
          await this.data.remove(m.id);
        } catch (e) {
          throw new Error(errorMessage(e, 'Could not delete the message.'));
        }
      },
      restore,
    );
  }

  // ------------------------------------------------------------- channel actions

  async toggleMute(): Promise<void> {
    const channel = this.channel();
    if (!channel) return;
    const muted = !this.muted();
    this.chat.setMutedLocally(channel.id, muted);
    try {
      await this.data.setMuted(channel.id, muted);
      this.notify.success(
        muted
          ? 'Muted: no notifications from this channel'
          : 'Notifications are on for this channel',
      );
    } catch (e) {
      this.chat.setMutedLocally(channel.id, !muted);
      this.notify.error(e);
    }
  }

  async openSettings(readOnly: boolean): Promise<void> {
    const c = this.channel();
    const clubId = this.club.clubId();
    if (!c || !clubId) return;
    const ref = this.dialog.open<ChannelSettingsDialog, ChannelSettingsData, Channel>(
      ChannelSettingsDialog,
      { data: { clubId, channel: c, readOnly }, autoFocus: readOnly ? 'dialog' : 'first-tabbable' },
    );
    const saved = await firstValueFrom(ref.afterClosed());
    if (!saved) return;
    this.channel.set(saved);
    void this.loadReaders(saved);
    await Promise.all([this.chat.refresh(), this.refreshKeys(true)]);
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
    if (!this.canPost()) return;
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

  /** "Volunteer to organize" request card (private chat with the organizer). */
  protected volunteerOf(m: Row): { id: string; status: string } | null {
    const p = m.payload as { volunteer_request?: unknown; status?: unknown } | null;
    return typeof p?.volunteer_request === 'string'
      ? { id: p.volunteer_request, status: typeof p.status === 'string' ? p.status : 'pending' }
      : null;
  }

  protected volunteerLabel(status: string): string {
    return (
      { pending: 'Waiting for an answer', approved: '✅ Approved', declined: 'Declined' }[status] ??
      'Expired'
    );
  }

  protected readonly answering = signal(false);
  private readonly rotationData = inject(RotationData);

  protected async answerVolunteer(id: string, approve: boolean): Promise<void> {
    this.answering.set(true);
    try {
      await this.rotationData.respondVolunteer(id, approve);
      this.notify.success(approve ? 'Approved: they organize this week' : 'Declined');
    } catch (e) {
      this.notify.error(e, 'Could not save your answer.');
    } finally {
      this.answering.set(false);
    }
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

/** A temporary outage or missing acknowledgement. Retry the same client ID. */
function isTransientSendError(e: unknown): boolean {
  // An explicit server response or a deadline takes precedence over the
  // browser's connectivity hint, which can change during the request.
  const { status, code } = (e ?? {}) as { status?: number; code?: string };
  if (e instanceof ChatRetryExpired || code === 'P7502' || code === '42501') return false;
  if (status !== undefined)
    return status === 0 || status === 408 || status === 429 || status >= 500;
  if (code) return false;
  if (!navigator.onLine || e instanceof TypeError) return true;
  const msg = String((e as { message?: string } | null)?.message ?? '');
  return /failed to fetch|network|load failed|fetch failed/i.test(msg);
}

/** A short label for a message without text (pinned bar). */
function mediaPreview(m: Message): string {
  if (m.view_once || m.gift) return '🎁 Surprise';
  if (m.location) return m.live_until ? '📍 Live location' : '📍 Location';
  const kinds = photosOf(m).map((p) => p.kind ?? 'photo');
  if (kinds.includes('audio')) return '🎤 Voice message';
  if (kinds.includes('video')) return '🎥 Video';
  if (kinds.length) return kinds.length > 1 ? `📷 ${kinds.length} photos` : '📷 Photo';
  return 'Message';
}
