import { ChangeDetectionStrategy, Component, inject } from '@angular/core';
import { Router, RouterLink } from '@angular/router';
import { MatButtonModule } from '@angular/material/button';
import { AuthService } from '../../core/auth.service';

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
        <button mat-flat-button type="button" (click)="signOut()">Use another account</button>
      </div>
    </main>
  `,
})
export class NoAccess {
  protected readonly auth = inject(AuthService);
  private readonly router = inject(Router);

  async signOut(): Promise<void> {
    await this.auth.signOut();
    await this.router.navigateByUrl('/auth/login');
  }
}
