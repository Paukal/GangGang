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
          {{ auth.user()?.email }} isn't an active member of a club. If you think this is a mistake,
          contact a club administrator.
        </p>
        <button mat-flat-button type="button" (click)="signOut()">Sign out</button>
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
