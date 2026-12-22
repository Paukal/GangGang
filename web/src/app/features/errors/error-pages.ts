import { ChangeDetectionStrategy, Component, inject, signal } from '@angular/core';
import { Router, RouterLink } from '@angular/router';
import { MatButtonModule } from '@angular/material/button';
import { AuthService } from '../../core/auth.service';
import { ClubService } from '../../core/club.service';
import { errorMessage } from '../../core/notify.service';
import { SignOutService } from '../auth/sign-out.service';

@Component({
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [RouterLink, MatButtonModule],
  template: `
    <main class="auth-page">
      <div class="auth-card">
        <h1>Page not found</h1>
        <p class="lead">That page doesn't exist.</p>
        <a mat-flat-button routerLink="/">Go home</a>
      </div>
    </main>
  `,
})
export class NotFound {}

@Component({
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [MatButtonModule],
  template: `
    <main class="auth-page">
      <div class="auth-card">
        <h1>No access</h1>
        <p class="lead">
          {{ auth.user()?.email }} isn't a member of the club yet. To join, open the invitation link
          a member sent you, using this Google account.
        </p>
        @if (error()) {
          <p class="form-error" role="alert">Couldn't check your membership: {{ error() }}</p>
        }
        <button mat-flat-button type="button" (click)="check()" [disabled]="checking()">
          {{ checking() ? 'Checking…' : 'Check again' }}
        </button>
        <button mat-button type="button" (click)="signOut()" [disabled]="signOutService.busy()">
          Use another account
        </button>
      </div>
    </main>
  `,
})
export class NoAccess {
  protected readonly auth = inject(AuthService);
  protected readonly signOutService = inject(SignOutService);
  private readonly club = inject(ClubService);
  private readonly router = inject(Router);

  protected readonly checking = signal(false);
  protected readonly error = signal<string | null>(null);

  constructor() {
    // Access may have been granted since this page was first shown (e.g. after an admin
    // or bootstrap added the membership): re-check on every visit.
    void this.check();
  }

  async check(): Promise<void> {
    this.checking.set(true);
    this.error.set(null);
    try {
      await this.auth.ready;
      await this.club.reload();
      if (this.club.hasAccess()) await this.router.navigateByUrl('/');
    } catch (e) {
      console.error(e);
      this.error.set(errorMessage(e));
    } finally {
      this.checking.set(false);
    }
  }

  async signOut(): Promise<void> {
    if (await this.signOutService.signOut()) await this.router.navigateByUrl('/auth/login');
  }
}
