import { VersionService } from '../../core/version.service';
import {
  ChangeDetectionStrategy,
  Component,
  DestroyRef,
  computed,
  effect,
  inject,
  signal,
} from '@angular/core';
import { NonNullableFormBuilder, ReactiveFormsModule, Validators } from '@angular/forms';
import { Router, RouterLink } from '@angular/router';
import { MatButtonModule } from '@angular/material/button';
import { MatButtonToggleModule } from '@angular/material/button-toggle';
import { MatCardModule } from '@angular/material/card';
import { MatFormFieldModule } from '@angular/material/form-field';
import { MatIconModule } from '@angular/material/icon';
import { MatInputModule } from '@angular/material/input';
import { MatListModule } from '@angular/material/list';
import { AuthService } from '../../core/auth.service';
import { ClubService, displayName } from '../../core/club.service';
import { NotifyService } from '../../core/notify.service';
import { SUPABASE } from '../../core/supabase';
import { ThemeService, type ThemePref } from '../../core/theme.service';
import { Avatar, AvatarUrlService } from '../../shared/ui/avatar';
import { hasAvatarPhoto } from '../../shared/ui/photo-viewer';
import { PhotoStats } from '../members/photo-stats';
import { openProfilePhoto } from '../members/profile-photo.dialog';
import { MatDialog } from '@angular/material/dialog';
import { NotificationService } from '../notifications/notification.service';
import { SignOutService } from '../auth/sign-out.service';
import { MembersData } from '../members/members.data';
import { resizeImage } from './resize-image';
import { ScoreCard } from '../scores/score-card';

import { MemberTitles } from '../scores/member-titles';
import { TopEmojis } from '../members/top-emojis';
@Component({
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [
    PhotoStats,
    MemberTitles,
    TopEmojis,
    ReactiveFormsModule,
    RouterLink,
    MatButtonModule,
    MatButtonToggleModule,
    MatCardModule,
    MatFormFieldModule,
    MatIconModule,
    MatInputModule,
    MatListModule,
    Avatar,
    ScoreCard,
  ],
  templateUrl: './profile.html',
  styleUrl: './profile.scss',
})
export class ProfilePage {
  protected readonly versions = inject(VersionService);
  protected readonly builtDate = this.versions.builtAt
    ? new Date(this.versions.builtAt).toLocaleDateString('en-GB', {
        day: 'numeric',
        month: 'short',
        year: 'numeric',
      })
    : '';
  protected readonly notifications = inject(NotificationService);
  protected readonly signOutService = inject(SignOutService);
  private readonly supabase = inject(SUPABASE);
  private readonly auth = inject(AuthService);
  private readonly destroyed = inject(DestroyRef);
  private readonly generation = this.auth.generation();
  private readonly active = () =>
    !this.destroyed.destroyed && this.generation === this.auth.generation();
  protected readonly club = inject(ClubService);
  protected readonly theme = inject(ThemeService);
  private readonly notify = inject(NotifyService);
  private readonly router = inject(Router);
  private readonly members = inject(MembersData);
  private readonly dialog = inject(MatDialog);
  private readonly avatarUrls = inject(AvatarUrlService);

  protected readonly hasPhoto = computed(() =>
    hasAvatarPhoto(this.profile()?.avatar_path, this.profile()?.avatar_url),
  );
  /** Bumped when the photo dialog closes, so the like/comment counts refresh. */
  protected readonly photoVersion = signal(0);
  protected async openPhoto(comments = false): Promise<void> {
    const p = this.profile();
    if (!p || !this.active()) return;
    await openProfilePhoto(
      this.dialog,
      this.avatarUrls,
      p.id,
      p.avatar_path,
      p.avatar_url,
      comments,
      this.active,
    );
    if (this.active()) this.photoVersion.update((v) => v + 1);
  }

  protected readonly profile = this.club.profile;
  protected readonly name = computed(() => displayName(this.profile()));
  protected readonly saving = signal(false);
  protected readonly uploading = signal(false);

  protected readonly form = inject(NonNullableFormBuilder).group({
    first_name: ['', [Validators.required, Validators.maxLength(60)]],
    last_name: ['', [Validators.maxLength(60)]],
    nickname: ['', [Validators.maxLength(40)]],
    birthday: [''],
  });

  constructor() {
    effect(() => {
      const p = this.profile();
      if (p && this.form.pristine) {
        this.form.reset({
          first_name: p.first_name,
          last_name: p.last_name,
          nickname: p.nickname ?? '',
          birthday: p.birthday ?? '',
        });
      }
    });
  }

  async save(): Promise<void> {
    const uid = this.auth.user()?.id;
    if (!uid || !this.active()) return;
    if (this.form.invalid) {
      this.form.markAllAsTouched();
      return;
    }
    this.saving.set(true);
    try {
      const v = this.form.getRawValue();
      await this.club.updateProfile({
        first_name: v.first_name.trim(),
        last_name: v.last_name.trim(),
        birthday: v.birthday || null,
      });
      if (!this.active()) return;
      const nick = v.nickname.trim();
      if (nick !== (this.profile()?.nickname ?? '')) {
        await this.members.setNickname(uid, nick || null);
        if (!this.active()) return;
        await this.club.reloadProfile();
      }
      if (!this.active()) return;
      this.form.markAsPristine();
      this.notify.success('Profile saved');
    } catch (e) {
      if (this.active()) this.notify.error(e);
    } finally {
      this.saving.set(false);
    }
  }

  async onAvatarSelected(event: Event): Promise<void> {
    const input = event.target as HTMLInputElement;
    const file = input.files?.[0];
    input.value = '';
    const uid = this.auth.user()?.id;
    if (!file || !uid || !this.active()) return;

    this.uploading.set(true);
    try {
      const blob = await resizeImage(file, 256);
      if (!this.active()) return;
      const ext = blob.type === 'image/webp' ? 'webp' : 'jpg';
      const path = `${uid}/${Date.now()}.${ext}`;
      const { error } = await this.supabase.storage
        .from('avatars')
        .upload(path, blob, { contentType: blob.type, upsert: false });
      if (error) throw error;
      if (!this.active()) return;

      const previous = this.profile()?.avatar_path;
      await this.club.updateProfile({ avatar_path: path });
      if (!this.active()) return;
      if (previous) await this.supabase.storage.from('avatars').remove([previous]);
      if (this.active()) this.notify.success('Photo updated');
    } catch (e) {
      if (this.active()) this.notify.error(e, 'Could not upload photo.');
    } finally {
      this.uploading.set(false);
    }
  }

  async setTheme(pref: ThemePref): Promise<void> {
    if (!this.active()) return;
    this.theme.set(pref);
    try {
      await this.club.updateProfile({ theme: pref });
    } catch (e) {
      if (this.active()) this.notify.error(e);
    }
  }

  async signOut(): Promise<void> {
    if (await this.signOutService.signOut()) await this.router.navigateByUrl('/auth/login');
  }
}
