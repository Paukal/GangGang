import { chatNow } from './chat-clock';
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
  output,
} from '@angular/core';
import { NgTemplateOutlet } from '@angular/common';
import { NonNullableFormBuilder, ReactiveFormsModule } from '@angular/forms';
import { Router, RouterLink } from '@angular/router';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { Subject, debounceTime, firstValueFrom } from 'rxjs';
import { Clipboard } from '@angular/cdk/clipboard';
import { MatBottomSheet } from '@angular/material/bottom-sheet';
import { MatButtonModule } from '@angular/material/button';
import { MatDialog } from '@angular/material/dialog';
import { confirmAction } from '../../shared/ui/confirm-dialog';
import { MatIconModule } from '@angular/material/icon';
import { MatMenuModule } from '@angular/material/menu';
import { MatProgressSpinnerModule } from '@angular/material/progress-spinner';
import { MatTooltipModule } from '@angular/material/tooltip';
import { AuthService } from '../../core/auth.service';
import { ClubService, displayName, shortName } from '../../core/club.service';
import { NotifyService, errorMessage } from '../../core/notify.service';
import { ShareService } from '../../core/share.service';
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
  type ChatPhoto,
  type Channel,
  type Message,
  type Reaction,
  type ReadState,
  type TypingLink,
  type Gamble,
  type GambleBet,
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
import { currentPosition, LiveLocationService, locationError } from './live-location.service';
import type { ForwardData, ForwardDialog, ForwardTarget } from './forward.dialog';
import type { LocalMedia } from './chat-photos';
import {
  MessageActionsSheet,
  type MessageAction,
  type MessageActionsData,
} from './message-actions.sheet';
import { ChatService } from './chat.service';
import {
  readDraft,
  writeDraft,
  clearDraft,
  outboxAdd,
  outboxRemove,
  outboxFor,
} from './chat-storage';
import { containsChatKey, isEncryptedText, KEY_PREFIX } from './encrypted-text';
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

type Row = Message & {
  pending?: boolean;
  failed?: boolean;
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

/** Web addresses (http(s)://… or www.…), without trailing punctuation like "." or ")". */
const LINK = /\b(?:https?:\/\/|www\.)[^\s<>"]*[^\s<>".,:;!?'")\]}]/gi;

/** Splits text into plain text and links (a "www." link gets https:// added). */
export function linkParts(text: string): { text: string; href?: string }[] {
  if (!text.includes('http') && !text.includes('www.')) return [{ text }];
  const out: { text: string; href?: string }[] = [];
  let last = 0;
  for (const m of text.matchAll(LINK)) {
    if (m.index > last) out.push({ text: text.slice(last, m.index) });
    const href = /^https?:\/\//i.test(m[0]) ? m[0] : `https://${m[0]}`;
    out.push({ text: m[0], href });
    last = m.index + m[0].length;
  }
  if (last < text.length) out.push({ text: text.slice(last) });
  return out.length ? out : [{ text }];
}

import { RotationData } from '../rotation/rotation.data';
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
            } @else if (!c.photo_path) {
              <mat-icon [attr.aria-label]="c.visibility === 'members' ? 'Private channel' : null">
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
        @if (!c.is_archived) {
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
          @if (!items().length && loaded()) {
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
                        @if (m.forwarded) {
                          <span class="chat-forwarded">
                            <mat-icon aria-hidden="true">forward</mat-icon>
                            Forwarded
                          </span>
                        }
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
                          } @else if (m.view_once && hiddenDone(m)) {
                            <!-- Sent by me, or already opened: the surprise is over. -->
                            <div class="chat-hidden done">
                              <span class="chat-hidden-eyes" aria-hidden="true">👀</span>
                              <span class="chat-hidden-text">
                                <strong>Disappearing surprise</strong>
                                <span>{{ hiddenLabel(m) }}</span>
                              </span>
                            </div>
                          } @else if (
                            m.view_once ||
                            (m.gift &&
                              !unwrapped().has(m.id) &&
                              !myBets().has(m.id) &&
                              !freeOpened().has(m.id))
                          ) {
                            <!-- Disappearing photos look just like surprises until opened. -->
                            <button
                              type="button"
                              class="chat-gift"
                              (click)="m.view_once ? openHidden(m) : unwrap(m)"
                              (pointerdown)="$event.stopPropagation()"
                              aria-label="Open the surprise"
                            >
                              <span class="chat-gift-box" aria-hidden="true">🎁</span>
                              <span>
                                Tap to open
                                @if (betCounts().get(m.id); as n) {
                                  · {{ n }} {{ n === 1 ? 'bet' : 'bets' }}
                                }
                              </span>
                            </button>
                          } @else {
                            <app-chat-photos
                              [class.chat-unwrapped]="m.gift"
                              [photos]="photosOf(m)"
                              [local]="m.localPhotos ?? null"
                            />
                            @if (gambles().get(m.id); as g) {
                              @if (myBets().get(m.id); as b) {
                                <button
                                  type="button"
                                  class="chat-gamble-result"
                                  [class.won]="b.won"
                                  [class.lost]="!b.won"
                                  (pointerdown)="$event.stopPropagation()"
                                  (click)="showBets(g)"
                                >
                                  🎲 {{ b.won ? 'You won +' + b.payout : 'You lost ' + b.payout }} ·
                                  results
                                </button>
                              } @else if (g.created_by === myId() || m.sender_id === myId()) {
                                <button
                                  type="button"
                                  class="chat-gamble-result"
                                  (pointerdown)="$event.stopPropagation()"
                                  (click)="showBets(g)"
                                >
                                  🎲 Gamble · see bets
                                </button>
                              } @else if (freeOpened().has(m.id)) {
                                <button
                                  type="button"
                                  class="chat-gamble-result"
                                  (pointerdown)="$event.stopPropagation()"
                                  (click)="showBets(g)"
                                >
                                  🎲 See results
                                </button>
                              }
                            }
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
                          <button type="button" class="retry" (click)="retry(m)">
                            Not sent · Retry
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

      @if (c.is_archived) {
        <p class="note muted">This channel is archived.</p>
      } @else if (canPost()) {
        <form
          class="composer chat-composer"
          [class.chat-recording]="voice.active()"
          [formGroup]="form"
          (ngSubmit)="submit()"
        >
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
                (click)="setTimer(null)"
              >
                <mat-icon>close</mat-icon>
              </button>
            </div>
          }
          @if (scheduledCount(); as n) {
            <button type="button" class="chat-scheduled" (click)="openScheduled(true)">
              <mat-icon inline aria-hidden="true">schedule_send</mat-icon>
              {{ n }} scheduled {{ n === 1 ? 'message' : 'messages' }} · View
            </button>
          }
          @if (editing(); as e) {
            <div class="chat-editing">
              <mat-icon inline>edit</mat-icon>
              @if (e.sender_id !== myId()) {
                Editing {{ nameOf(e.sender_id ?? '') }}'s message · cost: 2pts
              } @else {
                Editing message
              }
              <button mat-button type="button" (click)="cancelEdit()">Cancel</button>
            </div>
          }
          @if (picked().length) {
            <div class="picked">
              @for (p of picked(); track p.url; let i = $index) {
                <span class="thumb">
                  <img [src]="p.url" alt="" />
                  @if (p.video) {
                    <mat-icon class="chat-thumb-play" aria-hidden="true">play_circle</mat-icon>
                  }
                  <button
                    type="button"
                    class="unpick"
                    (click)="unpick(i)"
                    [attr.aria-label]="(p.video ? 'Remove video ' : 'Remove photo ') + (i + 1)"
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
              aria-label="More: polls, location, camera, photos and voice"
            >
              <mat-icon>chevron_right</mat-icon>
            </button>
          } @else {
            <!-- Like Messenger: ＋ (polls, location), then camera, gallery and voice. -->
            <button
              mat-icon-button
              type="button"
              class="plus-btn"
              [matMenuTriggerFor]="plusMenu"
              [disabled]="!!editing() || sharingLocation()"
              aria-label="More: encrypted text, polls, location and scheduling"
            >
              <mat-icon>add_circle</mat-icon>
            </button>
            <mat-menu #plusMenu="matMenu" yPosition="above">
              <button mat-menu-item type="button" (click)="encryptedText()">
                <mat-icon>lock</mat-icon>
                <span>Encrypted text</span>
              </button>
              @if (c.kind !== 'direct') {
                <button mat-menu-item type="button" (click)="newPoll()">
                  <mat-icon>ballot</mat-icon>
                  <span>Poll</span>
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
              <button mat-menu-item type="button" [matMenuTriggerFor]="timerMenu">
                <mat-icon>timer</mat-icon>
                <span>Self-destructing message</span>
              </button>
              <button mat-menu-item type="button" (click)="openScheduled(false)">
                <mat-icon>schedule_send</mat-icon>
                <span>Schedule message</span>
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
              [disabled]="!!editing() || picked().length >= 2 || preparing()"
              aria-label="Camera: take a photo or a video"
            >
              <mat-icon>photo_camera</mat-icon>
            </button>
            <button
              mat-icon-button
              type="button"
              class="photo-btn"
              (click)="photoInput.click()"
              [disabled]="!!editing() || picked().length >= 2 || preparing()"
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
                [disabled]="!!editing() || picked().length > 0 || preparing()"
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
            [attr.aria-label]="'Message ' + c.name + (hasEncryptedText() ? ' (unencrypted)' : '')"
            [placeholder]="hasEncryptedText() ? 'Unencrypted message' : 'Message'"
            [attr.enterkeyhint]="touchKeyboard ? 'enter' : 'send'"
            (keydown.enter)="onEnter($event)"
            (keydown.escape)="mentionQuery.set(null)"
            (input)="
              replaceSmileys();
              autosize();
              onTyping();
              onMentionInput();
              saveDraft();
              toolsOpen.set(false)
            "
            (click)="onMentionInput()"
          ></textarea>
          <!-- mousedown: keep the focus (and the phone keyboard) in the message box -->
          @if (canSubmit() || editing()) {
            <button
              mat-icon-button
              type="submit"
              (mousedown)="$event.preventDefault()"
              [disabled]="!canSubmit()"
              [attr.aria-label]="editing() ? 'Save' : 'Send'"
            >
              <mat-icon>{{ editing() ? 'check' : 'send' }}</mat-icon>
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
    .title h1 .name {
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
    .unpick mat-icon {
      font-size: 16px;
      inline-size: 16px;
      block-size: 16px;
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
  private readonly scores = inject(ScoresData);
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
    if (!c) return;
    const ok = await confirmAction(this.dialog, {
      title: 'Clear Announcements?',
      message: 'Every message here, with its photos and files, is deleted for everyone.',
      confirmLabel: 'Clear chat',
      destructive: true,
    });
    if (!ok) return;
    try {
      await this.data.clearChannel(c.id);
      this.messages.set([]);
      this.notify.success('Announcements cleared');
    } catch (e) {
      this.notify.error(e, 'Could not clear the chat.');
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
  protected readonly editing = signal<Row | null>(null);
  /** The message the next one replies to. */
  protected readonly replyingTo = signal<Row | null>(null);
  /** Replied-to messages that aren't loaded (fetched once). */
  private readonly extraQuoted = signal(new Map<string, Row>());
  private readonly fetchingQuoted = new Set<string>();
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
  /** How picked photos go: as they are, hidden (seen once for 5 s) or wrapped as a present. */
  protected readonly wrapMode = signal<'none' | 'hidden' | 'gift' | 'gamble'>('none');
  /** Gamble surprises in this chat, and my bets on them. */
  protected readonly gambles = signal<ReadonlyMap<string, Gamble>>(new Map());
  protected readonly myBets = signal<ReadonlyMap<string, GambleBet>>(new Map());
  /** How many people bet on each gamble (shown before I open it). */
  protected readonly betCounts = signal<ReadonlyMap<string, number>>(new Map());
  /** Gambles I opened for free (0 points to bet). */
  protected readonly freeOpened = signal<ReadonlySet<string>>(new Set());
  /** Gamble questions for photos still being sent (by client id). */
  private readonly pendingGambles = new Map<string, GambleSetup>();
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
  private readonly live = inject(LiveLocationService);
  private readonly clubEmoji = inject(ClubEmojiService);
  /** Getting the position for a location message. */
  protected readonly sharingLocation = signal(false);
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
  protected readonly toolsFolded = computed(
    () => !!this.bodyValue().trim() && !this.toolsOpen() && !this.editing(),
  );
  /** Your one-tap emoji (saved on this device). */
  protected readonly quickEmoji = signal(localStorage.getItem(QUICK_EMOJI_KEY) || '👍');
  /** The quick emoji is a club emoji picture (:name:) rather than an emoji character. */
  protected readonly quickIsClub = computed(() => /^:[\w-]+:$/.test(this.quickEmoji()));
  protected readonly canSubmit = computed(() => {
    const editing = this.editing();
    if (this.bodyValue().trim()) return true;
    return editing ? photosOf(editing).length > 0 : this.picked().length > 0;
  });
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
  protected readonly hasEncryptedText = computed(() =>
    this.messages().some((m) => isEncryptedText(m.body)),
  );
  // A new account or route invalidates pending work and the optional in-memory key.
  private readonly channelId = computed(() => this.channel()?.id);
  private readonly chatSession = computed(() => ({
    user: this.myId(),
    channel: this.channelId(),
    slug: this.slug(),
    club: this.club.clubId(),
    label: '',
    key: null as CryptoKey | null,
  }));

  // Auth and route signals change before the effect that clears the old form runs.
  private openedSession: ReturnType<typeof this.chatSession> | null = null;

  private composerOwner(): string | null {
    if (this.destroyRef.destroyed || this.openedSession !== this.chatSession()) return null;
    return this.openedSession.user;
  }

  protected async encryptedText(message?: Message): Promise<void> {
    const channel = this.channel();
    const userId = this.composerOwner();
    if (!channel || !userId) return;
    const session = this.chatSession();
    const active = () =>
      !this.destroyRef.destroyed &&
      session === this.chatSession() &&
      (!message ||
        this.items().some(
          ({ msg }) =>
            msg &&
            msg.id === message.id &&
            !msg.deleted_at &&
            msg.body === message.body &&
            msg.sender_id === message.sender_id &&
            msg.client_id === message.client_id &&
            msg.channel_id === channel.id,
        ));
    const { EncryptedTextDialog } = await import('./encrypted-text.dialog');
    if (!active()) return;
    const ref = this.dialog.open<EncryptedTextDialog, EncryptedTextData, Message>(
      EncryptedTextDialog,
      {
        width: '460px',
        maxWidth: '95vw',
        data: {
          channelId: channel.id,
          name: this.peer()?.name ?? channel.name,
          userId,
          message,
          timer: this.timer(),
          timerLabel: this.timerLabel() ?? undefined,
          active,
          session,
        },
      },
    );
    const guard = effect(
      () => {
        if (!active()) ref.close();
      },
      { injector: this.injector },
    );
    const unregister = this.destroyRef.onDestroy(() => ref.close());
    const saved = await firstValueFrom(ref.afterClosed());
    guard.destroy();
    unregister();
    if (saved && active()) {
      this.upsert(saved);
      this.notify.success('Encrypted text sent. The regular message box is unencrypted.');
    }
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
    const me = this.myId();
    if (!c || !me) return;
    try {
      const path = await this.data.setChannelWallpaper(c, me, file);
      this.channel.set({ ...c, wallpaper_path: path });
      this.notify.success(path ? 'Wallpaper updated for everyone' : 'Wallpaper removed');
    } catch (err) {
      this.notify.error(err, 'Could not change the wallpaper.');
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
  protected bodyParts(m: Row): BodyPart[] {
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

  private mentionParts(m: Row): { text: string; mention: boolean; userId?: string }[] {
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

  protected readonly expiry = computed(() =>
    expiryLabel(this.channel()?.expires_at ?? null, this.now()),
  );
  private readonly pollsData = inject(PollsData);
  protected readonly polls = signal<Poll[]>([]);
  /** Ticks so deadlines take polls out of the pinned bar without a reload. */
  protected readonly now = signal(Date.now());
  /** Ticks every second while a self-destructing message is on screen (its countdown). */
  protected readonly tick = signal(chatNow());
  private readonly hasTimed = computed(() =>
    this.messages().some((m) => !!m.expires_at && !m.deleted_at),
  );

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
    () => this.channel()?.kind !== 'announcements' || this.club.isAdmin(),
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
    const cutoff = this.channel()?.kind === 'direct' ? this.now() - 24 * 3_600_000 : null;
    for (const m of this.messages()) {
      if (cutoff !== null && !m.pending && Date.parse(m.created_at) < cutoff) continue;
      if (m.expires_at && Date.parse(m.expires_at) <= this.tick()) continue;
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
      if (m.id === this.unreadFrom()) {
        out.push({ type: 'unread', key: 'unread' });
        prev = null;
      }
      out.push({
        type: 'message',
        key: m.client_id ?? m.id,
        msg: m,
        grouped: grouped && m.id !== this.unreadFrom(),
      });
      prev = m;
    }
    return out;
  });

  protected readonly form = inject(NonNullableFormBuilder).group({ body: [''] });
  private readonly bodySync = this.form.controls.body.valueChanges
    .pipe(takeUntilDestroyed())
    .subscribe((v) => this.bodyValue.set(v ?? ''));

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
  /** Photos of messages still sending or failed, for retry. */
  private readonly pendingPhotos = new Map<string, Picked[]>();
  private stickToBottom = true;

  constructor() {
    // Replied-to messages older than the loaded page: fetch them once.
    effect(() => {
      const channelId = this.channel()?.id;
      const have = this.quoted();
      const missing = [
        ...new Set(
          this.messages()
            .map((m) => m.reply_to)
            .filter((id): id is string => !!id && !have.has(id) && !this.fetchingQuoted.has(id)),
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
          // Shared from another app: into the message box, ready to send.
          // (Shared files belong to the Chat page, not the bubble.)
          const shared = untracked(() => this.overlay()) ? null : this.share.take();
          if (shared) {
            if (shared.text) {
              const now = this.form.controls.body.value;
              this.form.controls.body.setValue(now ? `${now} ${shared.text}` : shared.text);
              this.saveDraft();
            }
            void this.addFiles(shared.files);
          }
          const target = untracked(() => this.m());
          if (target) {
            void this.router.navigate([], { queryParams: { m: null }, replaceUrl: true });
            void this.jumpToMessage(target);
          }
          const replyTo = untracked(() => this.reply());
          if (replyTo) {
            void this.router.navigate([], { queryParams: { reply: null }, replaceUrl: true });
            void this.jumpToMessage(replyTo).then(() => {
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
      void this.data.touchChatView(id, true);
      const t = setInterval(() => void this.data.touchChatView(id, true), 20_000);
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
    const onOnline = () => this.scheduleResend(1500);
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
    this.cancelPress();
    this.swipe = null;
    this.lastTap = null;
    this.timer.set(null);
    this.replyingTo.set(null);
    this.pins.set([]);
    this.extraQuoted.set(new Map());
    this.fetchingQuoted.clear();
    this.loadingOlder.set(false);
    this.voice.cancel();
    this.clearPicked();
    this.channel.set(null);
    this.messages.set([]);
    this.unwrapped.set(new Set());
    this.gambles.set(new Map());
    this.myBets.set(new Map());
    this.freeOpened.set(new Set());
    this.betCounts.set(new Map());
    this.othersEdits.set(new Map());
    this.wrapMode.set('none');
    this.polls.set([]);
    this.reactions.set(new Map());
    this.lastReactionSeen = null;
    this.pollsExpanded.set(null);
    this.notFound.set(false);
    this.loadError.set(false);
    this.loaded.set(false);
    this.editing.set(null);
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
      this.restoreDraft();
      this.messages.set(page.reverse());
      this.restoreOutbox(channel);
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

  async loadOlder(): Promise<void> {
    const oldest = this.messages().find((m) => !m.pending && !m.failed);
    const channel = this.channel();
    if (!oldest || !channel || this.loadingOlder()) return;
    const session = this.chatSession();
    this.loadingOlder.set(true);
    const el = this.scroller()?.nativeElement;
    const fromBottom = el ? el.scrollHeight - el.scrollTop : 0;
    try {
      const page = await this.data.messages(channel.id, oldest);
      if (session !== this.chatSession()) return;
      this.messages.update((list) => [...page.reverse(), ...list]);
      this.hasOlder.set(page.length === PAGE_SIZE);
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
      if (session === this.chatSession()) this.loadingOlder.set(false);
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
    this.syncPin(m);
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
    )
      return;
    // The text changed: someone else may have edited it (shown as "edited by", not to its author).
    const before = this.messages().find((x) => x.id === m.id);
    if (before && before.body !== m.body) void this.loadOthersEdits([m.id]);
    // A surprise arrived or was turned into a gamble: fetch its question.
    if (m.gift && (!before || !before.gift || !this.gambles().has(m.id)))
      void this.loadGambles([m.id]);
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
    if (isNew) {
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
    const ch = this.channel();
    if (!ch) return;
    const { ChannelMediaDialog } = await import('./channel-media.dialog');
    this.dialog.open(ChannelMediaDialog, {
      data: { channelId: ch.id, title: this.peer()?.name ?? ch.name },
      width: '560px',
      maxWidth: '95vw',
    });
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
    if (this.editing()) return;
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
    if (e.button > 0 || this.editing()) return;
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

  async submit(): Promise<void> {
    const body = this.form.controls.body.value.trim().replace(SMILEY_END, `$1${LAUGH}`);
    const channel = this.channel();
    const me = this.composerOwner();
    if (!channel || !me || !this.canSubmit()) return;
    if (containsChatKey(body) || isEncryptedText(body)) {
      this.notify.error(null, 'Use + → Encrypted text. Share chat keys outside GangGang.');
      return;
    }
    const editing = this.editing();
    // Gamble surprise chosen with the chip: write the question first. (The admin's "every N
    // photos" rule is handled when the server refuses a plain send, see deliver().)
    let gamble: GambleSetup | null = null;
    const pickedNow = this.picked();
    if (
      !editing &&
      this.wrapMode() === 'gamble' &&
      pickedNow.length &&
      !pickedNow.some((p) => p.audio)
    ) {
      gamble = await this.askGamble({ mode: 'create' });
      if (!gamble) return;
    }
    this.form.reset();
    afterNextRender(() => this.autosize(), { injector: this.injector });

    if (editing) {
      this.editing.set(null);
      this.restoreDraft();
      const session = this.chatSession();
      try {
        const saved = await this.data.edit(me, editing.id, body);
        if (!this.destroyRef.destroyed && session === this.chatSession()) this.upsert(saved);
      } catch (e) {
        this.notify.error(e, 'Could not edit the message.');
      }
      return;
    }
    this.clearDraft();

    // Mentions still in the text when sent.
    const mentions = [...this.mentionIds].filter((id) => body.includes(`@${this.mentionName(id)}`));
    this.mentionIds.clear();
    this.mentionQuery.set(null);
    const replyTo = this.replyingTo()?.id ?? null;
    this.replyingTo.set(null);
    const clientId = crypto.randomUUID();
    const now = new Date(chatNow()).toISOString();
    const picked = this.picked();
    this.picked.set([]);
    const wrap = gamble
      ? 'gift'
      : picked.length && !picked.some((p) => p.audio)
        ? this.wrapMode()
        : 'none';
    this.wrapMode.set('none');
    if (gamble) this.pendingGambles.set(clientId, gamble);
    // A disappearing photo or a gamble goes without text: the text stays in the box to send next.
    let text = body;
    if ((wrap === 'hidden' || gamble) && text) {
      this.form.setValue({ body: text });
      afterNextRender(() => this.autosize(), { injector: this.injector });
      text = '';
    }
    if (picked.length) this.pendingPhotos.set(clientId, picked);
    const draft: Row = {
      id: clientId,
      client_id: clientId,
      channel_id: channel.id,
      club_id: channel.club_id,
      sender_id: me,
      kind: 'user',
      body: text,
      payload: {},
      photos: [],
      mentions: text ? mentions : [],
      forwarded: false,
      reply_to: replyTo,
      location: null,
      live_until: null,
      emoji_size: this.takeEmojiSize(text),
      view_once: wrap === 'hidden',
      gift: wrap === 'gift',
      opened_by: [],
      pinned_at: null,
      pinned_by: null,
      expires_at: this.timer()
        ? new Date(Date.parse(now) + this.timer()! * 1000).toISOString()
        : null,
      localPhotos: picked.map((p) =>
        p.audio
          ? {
              url: p.url,
              w: 0,
              h: 0,
              audio: true,
              duration: p.audio.duration,
              peaks: p.audio.peaks,
            }
          : p.video
            ? {
                url: p.url,
                w: p.video.width,
                h: p.video.height,
                poster: p.video.poster,
                duration: p.video.duration,
              }
            : { url: p.url, w: p.photo!.width, h: p.photo!.height },
      ),
      edited_at: null,
      deleted_at: null,
      created_at: now,
      updated_at: now,
      pending: true,
    };
    this.messages.update((list) => [...list, draft]);
    this.scrollToBottom(true);
    // Text messages are kept on this phone until sent, so they survive closing the app.
    if (!picked.length) outboxAdd(me, draft);
    await this.deliver(draft);
  }

  /** The size of a held quick emoji (only if the message is still just that emoji). */
  private takeEmojiSize(body: string): number | null {
    const size = this.nextEmojiSize;
    this.nextEmojiSize = null;
    // The large-emoji RPC has no timer. Preserve the timer over the display size.
    return !this.timer() && size && body === this.quickEmoji() ? size : null;
  }

  private async deliver(draft: Row): Promise<void> {
    const sender = draft.sender_id;
    if (!sender || sender !== this.composerOwner() || draft.channel_id !== this.channelId()) return;
    const session = this.chatSession();
    const deadline = draft.expires_at ? Date.parse(draft.expires_at) : undefined;
    const discard = () => {
      outboxRemove(sender, draft.client_id!);
      this.pendingPhotos.delete(draft.client_id!);
      this.uploadedPaths.delete(draft.client_id!);
      for (const photo of draft.localPhotos ?? []) URL.revokeObjectURL(photo.url);
      if (this.destroyRef.destroyed || session !== this.chatSession()) return;
      this.messages.update((list) =>
        list.filter((m) => m.client_id !== draft.client_id || !(m.pending || m.failed)),
      );
    };
    if (containsChatKey(draft.body) || isEncryptedText(draft.body)) {
      discard();
      this.notify.error(null, 'Queued text was not sent. Share chat keys outside GangGang.');
      return;
    }
    try {
      if (deadline !== undefined && !(deadline > chatNow())) throw new ChatRetryExpired();
      const photos = await this.uploadPending(draft);
      if (deadline !== undefined && !(deadline > chatNow())) throw new ChatRetryExpired();
      // Attachments only exist in memory. Navigation must not cancel an accepted
      // upload. ChatData also checks the persisted sender before dispatch.
      if (this.myId() !== sender) return;
      // Same client id on retry: the server returns the existing message, no duplicate.
      const gamble = this.pendingGambles.get(draft.client_id!);
      const saved = gamble
        ? await this.data.sendGamble(
            sender,
            draft.channel_id,
            draft.client_id!,
            photos,
            gamble,
            draft.reply_to ?? null,
          )
        : draft.emoji_size && !draft.expires_at
          ? await this.data.sendBigEmoji(
              sender,
              draft.channel_id,
              draft.body,
              draft.emoji_size,
              draft.client_id!,
            )
          : await this.data.send(
              sender,
              draft.channel_id,
              draft.body,
              draft.client_id!,
              photos,
              draft.mentions ?? [],
              false,
              draft.reply_to ?? null,
              draft.expires_at
                ? Math.round((Date.parse(draft.expires_at) - Date.parse(draft.created_at)) / 1000)
                : null,
              deadline,
              { viewOnce: !!draft.view_once, gift: !!draft.gift },
            );
      this.pendingPhotos.delete(draft.client_id!);
      if (gamble) {
        this.pendingGambles.delete(draft.client_id!);
        this.gambles.update((prev) =>
          new Map(prev).set(saved.id, { ...gamble, message_id: saved.id, created_by: sender }),
        );
      }
      outboxRemove(sender, draft.client_id!);
      this.resendDelay = 2000;
      // Free the local previews once the stored photos have had time to show.
      const local = draft.localPhotos ?? [];
      if (local.length) setTimeout(() => local.forEach((p) => URL.revokeObjectURL(p.url)), 30_000);
      if (!this.destroyRef.destroyed && session === this.chatSession()) this.upsert(saved);
    } catch (e) {
      if (e instanceof ChatRetryExpired || (deadline !== undefined && !(deadline > chatNow()))) {
        const confirmed = this.messages().some(
          (m) =>
            m.client_id === draft.client_id && m.sender_id === sender && !m.pending && !m.failed,
        );
        discard();
        if (!confirmed && this.myId() === sender)
          this.notify.error(
            null,
            'Timed message expired before delivery was confirmed. Check the chat before resending.',
          );
        return;
      }
      if (this.destroyRef.destroyed || this.chatSession() !== session) return;
      // The admin's rule makes this photo a gamble: the sender picks the right answer, then it
      // goes out as a gamble surprise (the photos are already uploaded).
      if (
        (e as { code?: string })?.code === 'P7601' &&
        !this.pendingGambles.has(draft.client_id!)
      ) {
        const turn = await this.data.myGambleTurn(draft.channel_id).catch(() => null);
        const answer = turn ? await this.askGamble({ mode: 'answer', preset: turn }) : null;
        if (answer && !this.destroyRef.destroyed && this.chatSession() === session) {
          this.pendingGambles.set(draft.client_id!, answer);
          this.messages.update((list) =>
            list.map((x) => (x.client_id === draft.client_id ? { ...x, gift: true } : x)),
          );
          await this.deliver({ ...draft, gift: true });
          return;
        }
      }
      // PostgREST may briefly lack the deadline RPC during a rolling update.
      const deploying = deadline !== undefined && (e as { code?: string })?.code === 'PGRST202';
      if (deploying || e instanceof ChatSessionChanged || isOffline(e)) {
        // No connection: keep it, it goes out by itself when the connection is back.
        this.messages.update((list) =>
          list.map((x) => (x.client_id === draft.client_id ? { ...x, waiting: true } : x)),
        );
        this.scheduleResend();
        return;
      }
      console.error(e);
      outboxRemove(sender, draft.client_id!);
      this.messages.update((list) =>
        list.map((x) =>
          x.client_id === draft.client_id && x.pending
            ? { ...x, pending: false, waiting: false, failed: true }
            : x,
        ),
      );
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
  private restoreOutbox(channel: Channel): void {
    const have = new Set(this.messages().map((m) => m.client_id));
    const me = this.composerOwner();
    if (!me) return;
    const left = outboxFor(me, channel.id, (ids) => {
      if (ids.some((id) => !have.has(id)))
        this.notify.error(null, 'A queued message expired without confirmation.');
    }).filter((o) => !have.has(o.client_id));
    for (const o of left) {
      const row: Row = { ...o, pending: true };
      this.messages.update((list) => [...list, row]);
      void this.deliver(row);
    }
  }

  /** Uploads a draft's photos once (paths are remembered for retries). */
  private readonly uploadedPaths = new Map<string, ChatPhoto[]>();
  private async uploadPending(draft: Row): Promise<ChatPhoto[]> {
    const id = draft.client_id!;
    const done = this.uploadedPaths.get(id);
    if (done) return done;
    const photos = this.pendingPhotos.get(id) ?? [];
    const me = this.composerOwner();
    if (!photos.length || !me) return [];
    const out: ChatPhoto[] = [];
    for (const p of photos) {
      if (p.audio) {
        const a = p.audio;
        const path = await this.data.uploadPhoto(
          draft.club_id,
          draft.channel_id,
          me,
          a.blob,
          a.ext,
        );
        out.push({ kind: 'audio', path, w: 0, h: 0, duration: a.duration, peaks: a.peaks });
        continue;
      }
      const v = p.video;
      const media = v ?? p.photo!;
      const path = await this.data.uploadPhoto(
        draft.club_id,
        draft.channel_id,
        me,
        media.blob,
        media.ext,
      );
      out.push(
        v
          ? { kind: 'video', path, w: v.width, h: v.height, duration: v.duration, poster: v.poster }
          : { path, w: media.width, h: media.height },
      );
    }
    this.uploadedPaths.set(id, out);
    return out;
  }

  protected retry(m: Row): void {
    this.messages.update((list) =>
      list.map((x) => (x.client_id === m.client_id ? { ...x, pending: true, failed: false } : x)),
    );
    void this.deliver({ ...m, pending: true, failed: false });
  }

  private async loadGambles(ids: string[]): Promise<void> {
    const me = this.myId();
    if (!ids.length || !me) return;
    try {
      const [found, bets, opens, counts] = await Promise.all([
        this.data.gambles(ids),
        this.data.myBets(ids, me),
        this.data.myFreeOpens(ids, me),
        this.data.betCounts(ids).catch(() => new Map<string, number>()),
      ]);
      if (counts.size) this.betCounts.update((prev) => new Map([...prev, ...counts]));
      if (found.size) this.gambles.update((prev) => new Map([...prev, ...found]));
      if (bets.size) this.myBets.update((prev) => new Map([...prev, ...bets]));
      if (opens.size) this.freeOpened.update((prev) => new Set([...prev, ...opens]));
    } catch (e) {
      console.warn('Could not load gambles', e);
    }
  }

  private async loadOthersEdits(ids: string[]): Promise<void> {
    try {
      const found = await this.data.othersEdits(ids);
      if (!found.size) return;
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

  protected openActions(m: Row): void {
    if (!this.composerOwner() || m.pending || m.failed || m.deleted_at) return;
    const session = this.chatSession();
    const mine = m.sender_id === this.myId();
    const user = m.kind === 'user';
    const locked = isEncryptedText(m.body);
    const byUser = this.reactions().get(m.id);
    const data: MessageActionsData = {
      mine: this.myReaction(m),
      canReact: !this.channel()?.is_archived,
      canCopy: !locked && !!m.body,
      canForward:
        !locked &&
        user &&
        !this.channel()?.is_archived &&
        !m.expires_at &&
        !m.view_once &&
        !this.gambleLocked(m),
      canReply:
        !locked && user && !m.deleted_at && !m.pending && !m.failed && !this.channel()?.is_archived,
      canEdit:
        !locked &&
        user &&
        !m.location &&
        (mine ||
          (!!m.body.trim() &&
            !m.view_once &&
            !m.expires_at &&
            !this.channel()?.is_archived &&
            // Someone else's: only messages from the last 24 hours.
            Date.parse(m.created_at) > chatNow() - 24 * 3600_000)),
      editCosts: !mine,
      gamble:
        this.club.isAdmin() &&
        user &&
        !m.view_once &&
        !m.pending &&
        !this.gambles().has(m.id) &&
        photosOf(m).some((p) => p.kind !== 'audio') &&
        !photosOf(m).some((p) => p.kind === 'audio'),
      gift:
        // Your own photos, or anyone's for admins. Gamble surprises stay wrapped.
        (mine || this.club.isAdmin()) &&
        user &&
        !m.view_once &&
        !this.gambles().has(m.id) &&
        photosOf(m).some((p) => p.kind !== 'audio')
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
          if (this.clipboard.copy(m.body)) this.notify.success('Copied');
        } else if (a.type === 'forward') void this.forward(m);
        else if (a.type === 'edit') this.startEdit(m);
        else if (a.type === 'delete') this.remove(m);
        else if (a.type === 'pin') void this.togglePin(m);
        else if (a.type === 'gift') void this.setGift(m, !m.gift);
        else if (a.type === 'gamble') void this.makeGamble(m);
      });
  }

  /** "Forward": pick a chat, copy any photos/videos/voice there, send it labelled "Forwarded". */
  private async forward(m: Row): Promise<void> {
    const channel = this.channel();
    const clubId = this.club.clubId();
    const me = this.composerOwner();
    if (!channel || !clubId || !me) return;
    const session = this.chatSession();
    const { ForwardDialog } = await import('./forward.dialog');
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
    const target = await firstValueFrom(ref.afterClosed());
    if (!target || this.destroyRef.destroyed || session !== this.chatSession()) return;
    try {
      const to =
        target.kind === 'channel'
          ? target.id
          : (await this.data.openDirect(clubId, target.userId)).id;
      // A location goes as a plain spot (live sharing stays with the person sharing it).
      const loc = this.locationOf(m);
      if (loc) {
        await this.data.sendLocation(me, to, loc, null, crypto.randomUUID(), true);
        this.notify.success(`Forwarded to ${target.name}`);
        return;
      }
      // Files live in each chat's own folder, so the copy gets its own copies.
      const photos: ChatPhoto[] = [];
      for (const p of photosOf(m)) {
        const url = await this.data.photoUrl(p.path);
        if (!url) throw new Error('A photo could not be loaded.');
        const blob = await (await fetch(url)).blob();
        const ext = p.path.split('.').pop() ?? 'webp';
        const path = await this.data.uploadPhoto(clubId, to, me, blob, ext);
        photos.push({ ...p, path });
      }
      await this.data.send(me, to, m.body, crypto.randomUUID(), photos, [], true);
      this.notify.success(`Forwarded to ${target.name}`);
    } catch (e) {
      this.notify.error(e, 'Could not forward the message.');
    }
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
          if (session !== this.chatSession()) return;
          this.picked.update((list) => [...list, { url: video.poster, video }]);
          if (cut) this.notify.success('Videos are cut to their first 5 seconds.');
        } else {
          const photo = await shrinkPhoto(file);
          if (session !== this.chatSession()) return;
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

  /** ＋ → location: liveMinutes null = this spot; 15 / 60 = live while the app is open. */
  protected async shareLocation(liveMinutes: 15 | 60 | null): Promise<void> {
    const channel = this.channel();
    const me = this.composerOwner();
    if (!me || !channel || this.sharingLocation()) return;
    const session = this.chatSession();
    this.sharingLocation.set(true);
    try {
      let pos;
      try {
        pos = await currentPosition();
      } catch (e) {
        this.notify.error(e, locationError(e));
        return;
      }
      if (this.destroyRef.destroyed || session !== this.chatSession()) return;
      const msg = await this.data.sendLocation(
        me,
        channel.id,
        pos,
        liveMinutes,
        crypto.randomUUID(),
      );
      if (me !== this.myId()) return;
      if (!this.destroyRef.destroyed && session === this.chatSession()) this.upsert(msg);
      if (liveMinutes && msg.live_until) {
        this.live.start(msg.id, Date.parse(msg.live_until), pos);
        this.notify.success('Sharing your live location while GangGang is open.');
      }
    } catch (e) {
      this.notify.error(e, 'Could not share your location.');
    } finally {
      this.sharingLocation.set(false);
    }
  }

  protected async stopLive(m: Row): Promise<void> {
    try {
      if (this.live.active()?.messageId === m.id) await this.live.stop();
      else await this.data.stopLiveLocation(m.id);
      this.upsert({ ...m, live_until: new Date().toISOString() });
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
    const session = this.chatSession();
    this.voice.onLimit = () => void this.sendVoice();
    try {
      await this.voice.start();
      if (this.destroyRef.destroyed || session !== this.chatSession()) this.voice.cancel();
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
    const clip = await this.voice.stop();
    if (this.destroyRef.destroyed || session !== this.chatSession()) return;
    if (!clip) {
      this.notify.success('Too short. Hold on a little longer.');
      return;
    }
    this.clearPicked();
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
    const { openCamera } = await import('./camera.dialog');
    if (this.destroyRef.destroyed || session !== this.chatSession()) return;
    const result = await openCamera(this.dialog);
    if (!result || this.destroyRef.destroyed || session !== this.chatSession()) return;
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
  }

  private clearPicked(): void {
    for (const p of this.picked()) URL.revokeObjectURL(p.url);
    this.picked.set([]);
  }

  /** Tell others I'm typing, at most every 2.5 s. */
  protected onTyping(): void {
    if (this.editing() || !this.form.controls.body.value.trim()) return;
    const now = Date.now();
    if (now - this.lastTypingSent < 2500) return;
    this.lastTypingSent = now;
    this.typingLink?.send();
  }

  /** Someone is typing: show them for 4 s after their last signal. */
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
    if (this.hiddenDone(m) || m.pending) return;
    const me = this.myId();
    if (me) this.upsert({ ...m, opened_by: [...(m.opened_by ?? []), me] });
    openHiddenPhoto(this.dialog, async () => {
      const photos = await this.data.openHidden(m.id);
      const urls = await Promise.all(photos.map((p) => this.data.hiddenPhotoBlob(p.path)));
      return urls.filter((u): u is string => !!u);
    });
  }

  /** A gamble photo I can't see yet (haven't bet, didn't send it or set the question). */
  private gambleLocked(m: Row): boolean {
    const g = this.gambles().get(m.id);
    const me = this.myId();
    return (
      !!g &&
      m.sender_id !== me &&
      g.created_by !== me &&
      !this.myBets().has(m.id) &&
      !this.freeOpened().has(m.id)
    );
  }

  protected unwrap(m: Row): void {
    const g = this.gambles().get(m.id);
    const me = this.myId();
    if (
      g &&
      me &&
      m.sender_id !== me &&
      g.created_by !== me &&
      !this.myBets().has(m.id) &&
      !this.freeOpened().has(m.id)
    ) {
      void this.bet(m, g);
      return;
    }
    this.unwrapped.update((set) => new Set(set).add(m.id));
  }

  private async bet(m: Row, gamble: Gamble): Promise<void> {
    const me = this.myId();
    const clubId = this.channel()?.club_id;
    if (!me || !clubId) return;
    let points = 0;
    try {
      points = (await this.scores.forClub(clubId)).find((s) => s.user_id === me)?.points ?? 0;
    } catch (e) {
      this.notify.error(e, 'Could not load your points.');
      return;
    }
    this.dialog
      .open<GambleBetDialog, GambleBetData, GambleBet | 'free'>(GambleBetDialog, {
        data: { gamble, points },
        width: '420px',
        maxWidth: '94vw',
      })
      .afterClosed()
      .subscribe((r) => {
        if (!r || this.destroyRef.destroyed) return;
        if (r !== 'free') {
          this.myBets.update((prev) => new Map(prev).set(m.id, r));
          return;
        }
        // Recorded on the server: that unlocks the photo, and you can't bet on it later.
        this.data.openGambleFree(m.id).then(
          () => this.freeOpened.update((set) => new Set(set).add(m.id)),
          (e) => this.notify.error(e, 'Could not open the surprise.'),
        );
      });
  }

  private askGamble(data: GambleSetupData): Promise<GambleSetup | null> {
    return new Promise((resolve) =>
      this.dialog
        .open<GambleSetupDialog, GambleSetupData, GambleSetup>(GambleSetupDialog, {
          data,
          width: '440px',
          maxWidth: '94vw',
        })
        .afterClosed()
        .subscribe((r) => resolve(r ?? null)),
    );
  }

  private async makeGamble(m: Row): Promise<void> {
    const g = await this.askGamble({ mode: 'convert' });
    if (!g) return;
    try {
      await this.data.setGamble(m.id, g);
      this.gambles.update((prev) =>
        new Map(prev).set(m.id, { ...g, message_id: m.id, created_by: this.myId() }),
      );
      this.upsert({ ...m, gift: true });
      this.notify.success('Now a gamble surprise 🎲');
    } catch (e) {
      this.notify.error(e, 'Could not change it.');
    }
  }

  protected showBets(gamble: Gamble): void {
    this.dialog.open<GambleBetsDialog, GambleBetsData>(GambleBetsDialog, {
      data: { gamble, nameOf: (id: string) => this.nameOf(id) },
      width: '420px',
      maxWidth: '94vw',
    });
  }

  private async setGift(m: Row, gift: boolean): Promise<void> {
    try {
      await this.data.setGift(m.id, gift);
      this.upsert({ ...m, gift });
      this.notify.success(gift ? 'Wrapped as a surprise' : 'Unwrapped');
    } catch (e) {
      this.notify.error(e, 'Could not change it.');
    }
  }

  protected startEdit(m: Row): void {
    if (isEncryptedText(m.body)) return;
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
    const { openEditHistory } = await import('./edit-history.dialog');
    openEditHistory(this.dialog, {
      messageId: m.id,
      body: m.body,
      editedAt: [m.edited_at, this.othersEdits().get(m.id)?.at, m.created_at]
        .filter((t): t is string => !!t)
        .sort()
        .pop()!,
    });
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

  /** ＋ → Schedule message (the text in the box), or the list of scheduled messages. */
  protected async openScheduled(listOnly: boolean): Promise<void> {
    const channel = this.channel();
    const senderId = this.composerOwner();
    const session = this.chatSession();
    if (!channel || !senderId) return;
    const original = this.form.controls.body.value;
    const body = listOnly ? '' : original.trim();
    if (!listOnly && (this.timer() || this.editing() || this.replyingTo())) {
      this.notify.error(null, 'Scheduling only supports plain text without a timer or reply.');
      return;
    }
    if (containsChatKey(body) || isEncryptedText(body)) {
      this.notify.error(null, 'Cannot schedule keys or encrypted text.');
      return;
    }
    if (!listOnly && !body) {
      this.notify.success('Type your message first, then choose Schedule message.');
      this.box()?.nativeElement.focus();
      return;
    }
    const mentions = [...this.mentionIds].filter((id) => body.includes(`@${this.mentionName(id)}`));
    const { openSchedule } = await import('./schedule.dialog');
    if (!this.composerOwner() || session !== this.chatSession()) return;
    const ref = openSchedule(this.dialog, { channelId: channel.id, senderId, body, mentions });
    const guard = effect(
      () => {
        if (session !== this.chatSession()) ref.close();
      },
      { injector: this.injector },
    );
    const unregister = this.destroyRef.onDestroy(() => ref.close());
    const done = await firstValueFrom(ref.afterClosed());
    guard.destroy();
    unregister();
    if (session !== this.chatSession() || !this.composerOwner()) return;
    if (done && !listOnly && original === this.form.controls.body.value) {
      this.form.reset();
      this.clearDraft();
      this.mentionIds.clear();
      afterNextRender(() => this.autosize(), { injector: this.injector });
    }
    void this.loadScheduled(channel.id);
  }

  // ------------------------------------------------------------- replies

  protected startReply(m: Row): void {
    if (isEncryptedText(m.body)) return;
    this.cancelEdit();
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
  protected quoteText(m: Row): string {
    if (m.deleted_at) return 'Message deleted';
    if (isEncryptedText(m.body)) return 'Encrypted text';
    if (m.view_once || m.gift) return '🎁 Surprise';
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
    try {
      const list = await this.data.pinned(channelId);
      if (this.channel()?.id === channelId) this.pins.set(list);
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
    const text = isEncryptedText(m.body) ? 'Encrypted text' : m.body.trim() || mediaPreview(m);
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
    const channel = this.channel();
    const clubId = this.club.clubId();
    if (!channel || !clubId) return;
    const names: Record<string, string> = {};
    for (const id of this.members().keys()) names[id] = this.nameOf(id);
    const { openSearch } = await import('./search.dialog');
    const pick = await openSearch(this.dialog, {
      clubId,
      channelId: channel.id,
      chats: [{ id: channel.id, slug: channel.slug, name: this.peer()?.name ?? channel.name }],
      names,
      myId: this.myId(),
    });
    if (pick) void this.jumpToMessage(pick.messageId);
  }

  /** Loads replied-to messages that are older than what's on screen. */
  private async fetchQuoted(channelId: string, ids: string[]): Promise<void> {
    const session = this.chatSession();
    ids.forEach((id) => this.fetchingQuoted.add(id));
    try {
      const rows = await this.data.byIds(channelId, ids);
      if (session !== this.chatSession()) return;
      this.extraQuoted.update((map) => {
        const next = new Map(map);
        rows.forEach((r) => next.set(r.id, r));
        return next;
      });
    } catch (e) {
      console.warn('Could not load quoted messages', e);
    }
  }

  protected cancelEdit(): void {
    this.editing.set(null);
    this.form.reset();
    this.restoreDraft();
  }

  // ------------------------------------------------------------- drafts
  // What you were typing stays in the box when you leave a chat and come back
  // (saved on this device until you send it).

  protected saveDraft(): void {
    const me = this.composerOwner();
    const id = this.channel()?.id;
    const text = this.form.controls.body.value;
    if (me && id && !this.editing() && !text.includes(KEY_PREFIX)) writeDraft(me, id, text);
  }

  private restoreDraft(): void {
    const me = this.composerOwner();
    const id = this.channel()?.id;
    this.form.reset({ body: me && id ? readDraft(me, id) : '' });
    afterNextRender(() => this.autosize(), { injector: this.injector });
  }

  private clearDraft(): void {
    const me = this.composerOwner();
    const id = this.channel()?.id;
    if (me && id) clearDraft(me, id);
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
        const paths = photosOf(m).map((p) => p.path);
        if (paths.length && m.sender_id === this.myId())
          void this.data.removePhotos(paths).catch((e) => console.warn('Photo cleanup failed', e));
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
    await this.chat.refresh();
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

/** A failed send because there's no connection (not a refusal from the server). */
function isOffline(e: unknown): boolean {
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
