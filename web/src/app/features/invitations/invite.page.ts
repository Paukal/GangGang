import { ChangeDetectionStrategy, Component, computed, inject, input, signal } from '@angular/core';
import { Router, RouterLink } from '@angular/router';
import { MatButtonModule } from '@angular/material/button';
import { MatProgressSpinnerModule } from '@angular/material/progress-spinner';
import { AuthService } from '../../core/auth.service';
import { ClubService } from '../../core/club.service';
import { errorMessage } from '../../core/notify.service';
import { GoogleButton } from '../../shared/ui/google-button';
import { SignOutService } from '../auth/sign-out.service';
import { InvitationsData, type InvitationPreview } from './invitations.data';

/** Landing page for /invite/:token. */
@Component({
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [RouterLink, MatButtonModule, MatProgressSpinnerModule, GoogleButton],
  template: `
    <main class="auth-page">
      <div class="auth-card">
        @if (!preview()) {
          <mat-spinner diameter="36" aria-label="Loading" class="center" />
        } @else if (preview()!.status === 'valid' || alreadyMember()) {
          <h1>{{ preview()!.club_name }}</h1>
          <p class="lead">
            @if (preview()!.inviter_first_name) {
              {{ preview()!.inviter_first_name }} invited you to join.
            } @else {
              You're invited to join.
            }
          </p>

          @if (!auth.isAuthenticated()) {
            <app-google-button [busy]="busy()" (pressed)="signIn()" />
            <p class="hint">Use the Google account you want to use for the club.</p>
          } @else {
            <p class="hint">
              Signed in as
              <strong>{{ auth.user()?.email }}</strong>
            </p>
            <button mat-flat-button type="button" (click)="accept()" [disabled]="busy()">
              {{ busy() ? 'Joining…' : 'Join ' + preview()!.club_name }}
            </button>
            <button
              mat-button
              type="button"
              (click)="switchAccount()"
              [disabled]="busy() || signOutService.busy()"
            >
              Use a different Google account
            </button>
          }
        } @else {
          <h1>Invitation not valid</h1>
          <p class="lead">{{ message() }}</p>
          <a mat-button routerLink="/auth/login">Go to sign in</a>
        }

        @if (error()) {
          <p class="form-error" role="alert">{{ error() }}</p>
        }
      </div>
    </main>
  `,
  styles: `
    .center {
      margin: 24px auto;
    }
  `,
})
export class InvitePage {
  protected readonly auth = inject(AuthService);
  protected readonly signOutService = inject(SignOutService);
  private readonly club = inject(ClubService);
  private readonly data = inject(InvitationsData);
  private readonly router = inject(Router);

  readonly token = input.required<string>();

  protected readonly preview = signal<InvitationPreview | null>(null);
  protected readonly alreadyMember = signal(false);
  protected readonly busy = signal(false);
  protected readonly error = signal<string | null>(null);
  protected readonly message = computed(() => {
    switch (this.preview()?.status) {
      case 'used':
        return 'This link has already been used. Ask the person who invited you for a new one.';
      case 'expired':
        return 'This link has expired. Ask the person who invited you for a new one.';
      case 'revoked':
        return 'This invitation was cancelled.';
      default:
        return 'This link is not valid. Check that you copied the whole link.';
    }
  });

  async ngOnInit(): Promise<void> {
    try {
      const preview = await this.data.preview(this.token());
      if (preview.status !== 'valid' && this.auth.isAuthenticated()) {
        // A member re-opening an old link: just take them in.
        await this.club.ensureLoaded();
        if (this.club.hasAccess()) {
          this.alreadyMember.set(true);
          await this.router.navigateByUrl('/');
          return;
        }
      }
      this.preview.set(preview);
    } catch (e) {
      this.preview.set({ status: 'not_found' });
      this.error.set(errorMessage(e));
    }
  }

  async signIn(): Promise<void> {
    this.busy.set(true);
    this.error.set(null);
    try {
      await this.auth.signInWithGoogle(`/invite/${this.token()}`);
    } catch (e) {
      this.error.set(errorMessage(e, 'Could not start Google sign-in.'));
      this.busy.set(false);
    }
  }

  async accept(): Promise<void> {
    this.busy.set(true);
    this.error.set(null);
    try {
      await this.data.accept(this.token());
      await this.club.reload();
      await this.router.navigateByUrl('/');
    } catch (e) {
      this.error.set(errorMessage(e, 'Could not join the club.'));
    } finally {
      this.busy.set(false);
    }
  }

  async switchAccount(): Promise<void> {
    if (await this.signOutService.signOut()) await this.signIn();
  }
}
