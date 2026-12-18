import { ChangeDetectionStrategy, Component, inject, input, signal } from '@angular/core';
import { NonNullableFormBuilder, ReactiveFormsModule, Validators } from '@angular/forms';
import { Router } from '@angular/router';
import { MatButtonModule } from '@angular/material/button';
import { MatFormFieldModule } from '@angular/material/form-field';
import { MatInputModule } from '@angular/material/input';
import { environment } from '../../../environments/environment';
import { AuthService } from '../../core/auth.service';
import { errorMessage } from '../../core/notify.service';
import { GoogleButton } from '../../shared/ui/google-button';

@Component({
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [ReactiveFormsModule, MatButtonModule, MatFormFieldModule, MatInputModule, GoogleButton],
  template: `
    <main class="auth-page">
      <div class="auth-card">
        <h1>GangGang</h1>
        <p class="lead">Private club. Sign in with your Google account.</p>

        <app-google-button [busy]="busy()" (pressed)="google()" />

        @if (error()) {
          <p class="form-error" role="alert">{{ error() }}</p>
        }
        <p class="hint">New here? Ask a member for an invitation link.</p>

        @if (devLogin) {
          <form class="dev" [formGroup]="form" (ngSubmit)="devSignIn()">
            <p class="hint">Local development: demo accounts</p>
            <mat-form-field subscriptSizing="dynamic">
              <mat-label>Email</mat-label>
              <input matInput type="email" formControlName="email" autocomplete="email" />
            </mat-form-field>
            <mat-form-field subscriptSizing="dynamic">
              <mat-label>Password</mat-label>
              <input
                matInput
                type="password"
                formControlName="password"
                autocomplete="current-password"
              />
            </mat-form-field>
            <button mat-stroked-button type="submit" [disabled]="busy()">Sign in (dev)</button>
          </form>
        }
      </div>
    </main>
  `,
  styles: `
    .dev {
      display: grid;
      gap: 8px;
      margin-block-start: 16px;
      padding-block-start: 16px;
      border-block-start: 1px dashed var(--mat-sys-outline-variant);
    }
  `,
})
export class Login {
  private readonly auth = inject(AuthService);
  private readonly router = inject(Router);

  /** Return URL, bound from the `next` query param. */
  readonly next = input<string>();

  protected readonly devLogin = environment.appEnv === 'local';
  protected readonly busy = signal(false);
  protected readonly error = signal<string | null>(null);
  protected readonly form = inject(NonNullableFormBuilder).group({
    email: ['admin@ganggang.local', [Validators.required, Validators.email]],
    password: ['', Validators.required],
  });

  async google(): Promise<void> {
    this.busy.set(true);
    this.error.set(null);
    try {
      await this.auth.signInWithGoogle(this.next() ?? '/');
      // Browser navigates away to Google.
    } catch (e) {
      this.error.set(errorMessage(e, 'Could not start Google sign-in.'));
      this.busy.set(false);
    }
  }

  async devSignIn(): Promise<void> {
    if (this.form.invalid) return;
    this.busy.set(true);
    this.error.set(null);
    try {
      const { email, password } = this.form.getRawValue();
      await this.auth.signInWithPassword(email, password);
      const next = this.next();
      await this.router.navigateByUrl(next?.startsWith('/') && !next.startsWith('//') ? next : '/');
    } catch (e) {
      this.error.set(errorMessage(e, 'Sign-in failed.'));
    } finally {
      this.busy.set(false);
    }
  }
}
