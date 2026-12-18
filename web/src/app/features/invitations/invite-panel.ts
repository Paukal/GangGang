import { ChangeDetectionStrategy, Component, computed, inject, signal } from '@angular/core';
import { NonNullableFormBuilder, ReactiveFormsModule, Validators } from '@angular/forms';
import { Clipboard } from '@angular/cdk/clipboard';
import { MatButtonModule } from '@angular/material/button';
import { MatCardModule } from '@angular/material/card';
import { MatFormFieldModule } from '@angular/material/form-field';
import { MatIconModule } from '@angular/material/icon';
import { MatInputModule } from '@angular/material/input';
import { MatListModule } from '@angular/material/list';
import { MatMenuModule } from '@angular/material/menu';
import { ClubService, displayName, shortName } from '../../core/club.service';
import { NotifyService } from '../../core/notify.service';
import { formatDate } from '../../shared/time/club-time';
import {
  InvitationsData,
  gmailComposeUrl,
  invitationStatus,
  inviteLink,
  type Invitation,
} from './invitations.data';

/** Create invitation links and send them from your own Gmail (or share/copy). */
@Component({
  selector: 'app-invite-panel',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [
    ReactiveFormsModule,
    MatButtonModule,
    MatCardModule,
    MatFormFieldModule,
    MatIconModule,
    MatInputModule,
    MatListModule,
    MatMenuModule,
  ],
  template: `
    <mat-card appearance="outlined">
      <mat-card-header>
        <mat-card-title>Invite someone</mat-card-title>
        <mat-card-subtitle>They'll join with their Google account.</mat-card-subtitle>
      </mat-card-header>
      <mat-card-content>
        @if (canInvite()) {
          <form [formGroup]="form" (ngSubmit)="create()" class="form">
            <mat-form-field subscriptSizing="dynamic">
              <mat-label>Name</mat-label>
              <input matInput formControlName="name" maxlength="120" />
            </mat-form-field>
            <mat-form-field subscriptSizing="dynamic">
              <mat-label>Their Gmail (optional)</mat-label>
              <input matInput type="email" formControlName="email" />
            </mat-form-field>
            <button mat-flat-button type="submit" [disabled]="busy()">
              <mat-icon>link</mat-icon>
              Create invitation link
            </button>
          </form>
        } @else {
          <p class="muted">Only active members can invite.</p>
        }

        @if (created(); as inv) {
          <div class="result" role="status">
            <p>
              <strong>
                Invitation ready{{ inv.invited_name ? ' for ' + inv.invited_name : '' }}.
              </strong>
            </p>
            <code class="link">{{ link(inv) }}</code>
            <div class="send">
              <a mat-flat-button [href]="gmail(inv)" target="_blank" rel="noopener">
                <mat-icon>mail</mat-icon>
                Send via Gmail
              </a>
              @if (canShare) {
                <button mat-stroked-button type="button" (click)="share(inv)">
                  <mat-icon>share</mat-icon>
                  Share
                </button>
              }
              <button mat-stroked-button type="button" (click)="copy(inv)">
                <mat-icon>content_copy</mat-icon>
                Copy link
              </button>
            </div>
            <p class="muted small">Works once and expires in 14 days.</p>
          </div>
        }
      </mat-card-content>

      @if (invitations().length) {
        <h3 class="list-title">{{ club.isAdmin() ? 'Club invitations' : 'Your invitations' }}</h3>
        <mat-list>
          @for (inv of invitations(); track inv.id) {
            @let status = statusOf(inv);
            <mat-list-item>
              <mat-icon matListItemIcon>{{ icons[status] }}</mat-icon>
              <span matListItemTitle>{{ inv.invited_name || inv.email || 'Invitation' }}</span>
              <!-- prettier-ignore -->
              <span matListItemLine class="muted">{{ labels[status] }} · created {{ date(inv.created_at) }}</span>
              @if (status === 'valid') {
                <button
                  matListItemMeta
                  mat-icon-button
                  [matMenuTriggerFor]="menu"
                  [attr.aria-label]="'Actions for invitation ' + (inv.invited_name || '')"
                >
                  <mat-icon>more_vert</mat-icon>
                </button>
              }
              <mat-menu #menu="matMenu">
                <a mat-menu-item [href]="gmail(inv)" target="_blank" rel="noopener">
                  <mat-icon>mail</mat-icon>
                  Send via Gmail
                </a>
                <button mat-menu-item (click)="copy(inv)">
                  <mat-icon>content_copy</mat-icon>
                  Copy link
                </button>
                <button mat-menu-item (click)="revoke(inv)">
                  <mat-icon>block</mat-icon>
                  Revoke
                </button>
              </mat-menu>
            </mat-list-item>
          }
        </mat-list>
      }
    </mat-card>
  `,
  styles: `
    .form {
      display: grid;
      gap: 8px;
      max-inline-size: 420px;
    }
    .result {
      margin-block-start: 16px;
      padding: 16px;
      border-radius: 16px;
      background: var(--mat-sys-surface-container-high);
    }
    .result p {
      margin: 0 0 8px;
    }
    .link {
      display: block;
      overflow-wrap: anywhere;
      font-size: 12px;
      margin-block-end: 12px;
    }
    .send {
      display: flex;
      flex-wrap: wrap;
      gap: 8px;
    }
    .small {
      font: var(--mat-sys-body-small);
      margin: 8px 0 0 !important;
    }
    .list-title {
      font: var(--mat-sys-title-small);
      padding: 8px 16px 0;
    }
  `,
})
export class InvitePanel {
  protected readonly club = inject(ClubService);
  private readonly data = inject(InvitationsData);
  private readonly notify = inject(NotifyService);
  private readonly clipboard = inject(Clipboard);

  protected readonly canShare = typeof navigator !== 'undefined' && 'share' in navigator;
  protected readonly canInvite = computed(() => this.club.membership()?.status === 'active');
  protected readonly busy = signal(false);
  protected readonly created = signal<Invitation | null>(null);
  protected readonly invitations = signal<Invitation[]>([]);
  protected readonly statusOf = invitationStatus;
  protected readonly link = (i: Invitation) => inviteLink(i.token);
  protected readonly date = (iso: string) => formatDate(iso.slice(0, 10));
  protected readonly icons = {
    valid: 'schedule_send',
    used: 'how_to_reg',
    expired: 'timer_off',
    revoked: 'block',
    not_found: 'help',
  } as const;
  protected readonly labels = {
    valid: 'Waiting',
    used: 'Joined',
    expired: 'Expired',
    revoked: 'Revoked',
    not_found: '',
  } as const;

  protected readonly form = inject(NonNullableFormBuilder).group({
    name: ['', [Validators.maxLength(120)]],
    email: ['', [Validators.email]],
  });

  constructor() {
    void this.load();
  }

  protected gmail(inv: Invitation): string {
    return gmailComposeUrl({
      to: inv.email,
      link: inviteLink(inv.token),
      clubName: this.club.club()?.name ?? 'GangGang',
      fromName: shortName(this.club.profile()),
    });
  }

  async load(): Promise<void> {
    const clubId = this.club.clubId();
    if (!clubId) return;
    try {
      this.invitations.set(await this.data.list(clubId));
    } catch (e) {
      console.error(e);
    }
  }

  async create(): Promise<void> {
    const clubId = this.club.clubId();
    if (!clubId || this.form.invalid) {
      this.form.markAllAsTouched();
      return;
    }
    this.busy.set(true);
    try {
      const { name, email } = this.form.getRawValue();
      this.created.set(await this.data.create(clubId, name, email));
      this.form.reset();
      await this.load();
    } catch (e) {
      this.notify.error(e, 'Could not create the invitation.');
    } finally {
      this.busy.set(false);
    }
  }

  protected copy(inv: Invitation): void {
    if (this.clipboard.copy(inviteLink(inv.token))) this.notify.success('Link copied');
  }

  async share(inv: Invitation): Promise<void> {
    try {
      await navigator.share({
        title: `Join ${this.club.club()?.name ?? 'GangGang'}`,
        text: 'Join our club app. Open the link and continue with Google:',
        url: inviteLink(inv.token),
      });
    } catch {
      // User cancelled the share sheet.
    }
  }

  async revoke(inv: Invitation): Promise<void> {
    try {
      await this.data.revoke(inv.id);
      if (this.created()?.id === inv.id) this.created.set(null);
      this.notify.success('Invitation revoked');
      await this.load();
    } catch (e) {
      this.notify.error(e);
    }
  }

  protected readonly displayName = displayName;
}
