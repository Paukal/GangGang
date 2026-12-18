import { ChangeDetectionStrategy, Component, computed, inject, signal } from '@angular/core';
import { NonNullableFormBuilder, ReactiveFormsModule, Validators } from '@angular/forms';
import { MatButtonModule } from '@angular/material/button';
import { MatCardModule } from '@angular/material/card';
import { MatChipsModule } from '@angular/material/chips';
import { MatDialog } from '@angular/material/dialog';
import { MatFormFieldModule } from '@angular/material/form-field';
import { MatIconModule } from '@angular/material/icon';
import { MatInputModule } from '@angular/material/input';
import { MatListModule } from '@angular/material/list';
import { MatMenuModule } from '@angular/material/menu';
import { ClubService, displayName } from '../../core/club.service';
import { NotifyService } from '../../core/notify.service';
import { SUPABASE } from '../../core/supabase';
import type { Enums } from '../../data/database.types';
import { Avatar } from '../../shared/ui/avatar';
import { confirmAction } from '../../shared/ui/confirm-dialog';
import { PageState } from '../../shared/ui/page-state';
import { MembersData, type MemberRow } from '../members/members.data';

@Component({
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [
    ReactiveFormsModule,
    MatButtonModule,
    MatCardModule,
    MatChipsModule,
    MatFormFieldModule,
    MatIconModule,
    MatInputModule,
    MatListModule,
    MatMenuModule,
    Avatar,
    PageState,
  ],
  templateUrl: './admin-members.html',
  styleUrl: './admin-members.scss',
})
export class AdminMembers {
  private readonly supabase = inject(SUPABASE);
  private readonly club = inject(ClubService);
  private readonly data = inject(MembersData);
  private readonly notify = inject(NotifyService);
  private readonly dialog = inject(MatDialog);

  protected readonly members = signal<MemberRow[] | null>(null);
  protected readonly loadError = signal(false);
  protected readonly inviting = signal(false);
  protected readonly busyId = signal<string | null>(null);
  protected readonly myUserId = computed(() => this.club.membership()?.user_id);
  protected readonly name = (m: MemberRow) => displayName(m.profile);

  protected readonly inviteForm = inject(NonNullableFormBuilder).group({
    email: ['', [Validators.required, Validators.email]],
    firstName: ['', Validators.maxLength(60)],
    lastName: ['', Validators.maxLength(60)],
  });

  constructor() {
    void this.load();
  }

  async load(): Promise<void> {
    const clubId = this.club.clubId();
    if (!clubId) return;
    this.loadError.set(false);
    try {
      this.members.set(await this.data.list(clubId, ['invited', 'active', 'paused']));
    } catch {
      this.loadError.set(true);
    }
  }

  async invite(): Promise<void> {
    if (this.inviteForm.invalid) {
      this.inviteForm.markAllAsTouched();
      return;
    }
    this.inviting.set(true);
    try {
      const result = await this.callInvite({ action: 'invite', ...this.inviteForm.getRawValue() });
      this.notify.success(
        result.status === 'reactivated' ? 'Former member re-activated' : 'Invitation sent',
      );
      this.inviteForm.reset();
      await this.load();
    } catch (e) {
      this.notify.error(e, 'Invitation failed.');
    } finally {
      this.inviting.set(false);
    }
  }

  async resend(m: MemberRow): Promise<void> {
    await this.withBusy(m, async () => {
      await this.callInvite({ action: 'resend', userId: m.user_id });
      this.notify.success(`Invitation re-sent to ${m.profile.email}`);
    });
  }

  async setRole(m: MemberRow, role: Enums<'member_role'>): Promise<void> {
    await this.update(m, { role }, role === 'admin' ? 'Now an administrator' : 'Now a member');
  }

  async setStatus(m: MemberRow, status: Enums<'member_status'>): Promise<void> {
    if (status === 'former') {
      const ok = await confirmAction(this.dialog, {
        title: 'Remove member?',
        message: `${this.name(m)} will lose access to the club. Their history is kept, and you can invite them again later.`,
        confirmLabel: 'Remove',
        destructive: true,
      });
      if (!ok) return;
    }
    const labels = {
      active: 'Membership active',
      paused: 'Membership paused',
      former: 'Member removed',
      invited: '',
    };
    await this.update(m, { status }, labels[status]);
  }

  private async update(
    m: MemberRow,
    patch: { role?: Enums<'member_role'>; status?: Enums<'member_status'> },
    message: string,
  ): Promise<void> {
    await this.withBusy(m, async () => {
      const { error } = await this.supabase.from('club_members').update(patch).eq('id', m.id);
      if (error) throw error;
      this.notify.success(message);
      await this.load();
    });
  }

  private async withBusy(m: MemberRow, fn: () => Promise<void>): Promise<void> {
    this.busyId.set(m.id);
    try {
      await fn();
    } catch (e) {
      this.notify.error(e);
    } finally {
      this.busyId.set(null);
    }
  }

  private async callInvite(body: object): Promise<{ status: string }> {
    const { data, error } = await this.supabase.functions.invoke<{ status: string }>(
      'invite-member',
      { body },
    );
    if (error) {
      // Surface the function's own error message when available.
      const ctx = (error as { context?: Response }).context;
      const payload = ctx ? await ctx.json().catch(() => null) : null;
      throw new Error(payload?.error?.message ?? error.message);
    }
    return data!;
  }
}
