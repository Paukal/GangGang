import { ChangeDetectionStrategy, Component, inject, signal } from '@angular/core';
import {
  type AbstractControl,
  NonNullableFormBuilder,
  ReactiveFormsModule,
  type ValidationErrors,
  Validators,
} from '@angular/forms';
import { Router, RouterLink } from '@angular/router';
import { MatButtonModule } from '@angular/material/button';
import { MatFormFieldModule } from '@angular/material/form-field';
import { MatInputModule } from '@angular/material/input';
import { AuthService } from '../../core/auth.service';
import { ClubService } from '../../core/club.service';
import { errorMessage } from '../../core/notify.service';

const matchPasswords = (group: AbstractControl): ValidationErrors | null =>
  group.get('password')?.value === group.get('confirm')?.value ? null : { mismatch: true };

/** Landing page for invitation and password-recovery links. */
@Component({
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [ReactiveFormsModule, RouterLink, MatButtonModule, MatFormFieldModule, MatInputModule],
  template: `
    <main class="auth-page">
      @if (auth.isAuthenticated()) {
        <form class="auth-card" [formGroup]="form" (ngSubmit)="submit()">
          <h1>Choose a password</h1>
          <p class="lead">Signed in as {{ auth.user()?.email }}.</p>
          <mat-form-field>
            <mat-label>New password</mat-label>
            <input
              matInput
              type="password"
              formControlName="password"
              autocomplete="new-password"
              required
            />
            <mat-hint>At least 8 characters</mat-hint>
          </mat-form-field>
          <mat-form-field>
            <mat-label>Repeat password</mat-label>
            <input
              matInput
              type="password"
              formControlName="confirm"
              autocomplete="new-password"
              required
            />
          </mat-form-field>
          @if (form.touched && form.hasError('mismatch')) {
            <p class="form-error" role="alert">Passwords don't match.</p>
          }
          @if (error()) {
            <p class="form-error" role="alert">{{ error() }}</p>
          }
          <button mat-flat-button type="submit" [disabled]="busy()">Save and continue</button>
        </form>
      } @else {
        <div class="auth-card">
          <h1>Link expired</h1>
          <p class="lead">
            This invitation or reset link is invalid or has expired. Request a new reset link, or
            ask a club administrator to resend your invitation.
          </p>
          <a mat-flat-button routerLink="/auth/forgot-password">Request a new link</a>
          <a mat-button routerLink="/auth/login">Back to sign in</a>
        </div>
      }
    </main>
  `,
})
export class SetPassword {
  protected readonly auth = inject(AuthService);
  private readonly club = inject(ClubService);
  private readonly router = inject(Router);

  protected readonly form = inject(NonNullableFormBuilder).group(
    {
      password: ['', [Validators.required, Validators.minLength(8)]],
      confirm: ['', Validators.required],
    },
    { validators: matchPasswords },
  );
  protected readonly busy = signal(false);
  protected readonly error = signal<string | null>(null);

  async submit(): Promise<void> {
    if (this.form.invalid) {
      this.form.markAllAsTouched();
      return;
    }
    this.busy.set(true);
    this.error.set(null);
    try {
      await this.auth.setPassword(this.form.getRawValue().password);
      await this.club.reload();
      await this.router.navigateByUrl('/');
    } catch (e) {
      this.error.set(errorMessage(e));
    } finally {
      this.busy.set(false);
    }
  }
}
