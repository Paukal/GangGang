import { Injectable, inject } from '@angular/core';
import { Observable } from 'rxjs';
import { SUPABASE } from '../../core/supabase';
import { AuthService } from '../../core/auth.service';
import type { Tables } from '../../data/database.types';

export type AppNotification = Tables<'notifications'>;
export type NotificationPreference = Tables<'notification_preferences'>;

export interface QuietHours {
  quiet_enabled: boolean;
  quiet_start: string;
  quiet_end: string;
  quiet_mentions: boolean;
}

/** Categories users can switch, grouped for the settings page. */
export const CATEGORY_GROUPS: { title: string; items: { key: string; label: string }[] }[] = [
  {
    title: 'Weekly',
    items: [
      { key: 'availability_open', label: 'Availability opens' },
      { key: 'availability_reminder', label: 'Availability reminders' },
      { key: 'organizer_assigned', label: "You're the organizer" },
      { key: 'organizer_summary', label: 'Organizer summary and nudges' },
      { key: 'organizer_replacement', label: 'Replacement requests' },
    ],
  },
  {
    title: 'Events',
    items: [
      { key: 'event_created', label: 'New events' },
      { key: 'event_updated', label: 'Event changes' },
      { key: 'event_cancelled', label: 'Cancellations' },
      { key: 'event_reminder', label: 'Event reminders' },
    ],
  },
  {
    title: 'Chat',
    items: [
      { key: 'chat_message', label: 'New chat messages' },
      { key: 'call', label: 'Calls and missed calls' },
      { key: 'spontaneous', label: "Spontaneous plans (I'm out / I'm free)" },
      { key: 'announcement', label: 'Announcements' },
      { key: 'poll', label: 'New polls' },
      { key: 'poll_reminder', label: 'Polls closing soon' },
      { key: 'reaction', label: 'Reactions and comments on my messages and mood' },
      { key: 'mention', label: 'Mentions of me' },
      { key: 'missed_messages', label: 'Daily catch-up if I missed messages' },
      { key: 'photo', label: 'Reactions and comments on my photo' },
    ],
  },
  {
    title: 'Club',
    items: [
      { key: 'celebration', label: 'Birthdays and anniversaries' },
      { key: 'points', label: 'Points and leaderboard' },
      { key: 'fund', label: 'Club fund payments' },
    ],
  },
];

export const CATEGORY_ICON: Record<string, string> = {
  points: 'emoji_events',
  availability_open: 'event_available',
  availability_reminder: 'alarm',
  organizer_assigned: 'star',
  organizer_summary: 'insights',
  organizer_replacement: 'swap_horiz',
  event_created: 'celebration',
  event_updated: 'edit_calendar',
  event_cancelled: 'event_busy',
  event_reminder: 'schedule',
  monthly_table_reminder: 'restaurant',
  chat_message: 'chat_bubble',
  announcement: 'campaign',
  poll: 'ballot',
  reaction: 'add_reaction',
  mention: 'alternate_email',
  photo: 'photo_camera',
  poll_reminder: 'timer',
  celebration: 'cake',
  missed_messages: 'mark_chat_unread',
  call: 'call',
  spontaneous: 'local_bar',
};

export interface PushDelayStatus {
  measured: number;
  late: number;
  last_late_at: string | null;
  typical_late_minutes: number | null;
  last_good_test_at: string | null;
  test: {
    id: string;
    created_at: string;
    due_at: string | null;
    sent_at: string | null;
    reached_at: string | null;
    status: string;
  } | null;
}

@Injectable({ providedIn: 'root' })
export class NotificationsData {
  private readonly supabase = inject(SUPABASE);
  private readonly auth = inject(AuthService);

  async list(user: string, limit = 50, before?: string): Promise<AppNotification[]> {
    let q = this.supabase
      .from('notifications')
      .select('*')
      .eq('user_id', user)
      .order('created_at', { ascending: false })
      .limit(limit);
    if (before) q = q.lt('created_at', before);
    const { data, error } = await q;
    if (error) throw error;
    return data;
  }

  async unreadCount(user: string): Promise<number> {
    const { count, error } = await this.supabase
      .from('notifications')
      .select('id', { count: 'exact', head: true })
      .eq('user_id', user)
      .is('read_at', null);
    if (error) throw error;
    return count ?? 0;
  }

  /** Opening the inbox clears unread status for that account, including unloaded pages. */
  async markAllRead(user: string): Promise<void> {
    const { error } = await this.supabase
      .from('notifications')
      .update({ read_at: new Date().toISOString() })
      .eq('user_id', user)
      .is('read_at', null);
    if (error) throw error;
  }

  async preferences(): Promise<NotificationPreference[]> {
    const { data, error } = await this.supabase.from('notification_preferences').select('*');
    if (error) throw error;
    return data;
  }

  /** My quiet hours (null = never set). Times are "HH:MM:SS". */
  async quietHours(): Promise<QuietHours | null> {
    const { data, error } = await this.supabase
      .from('push_settings')
      .select('quiet_enabled, quiet_start, quiet_end, quiet_mentions')
      .maybeSingle();
    if (error) throw error;
    return data;
  }

  /** "Show when my phone is connected" (default on). */
  async phonePresence(): Promise<boolean> {
    const { data, error } = await this.supabase
      .from('push_settings')
      .select('share_phone_presence')
      .maybeSingle();
    if (error) throw error;
    return data?.share_phone_presence ?? true;
  }

  async setPhonePresence(share: boolean): Promise<void> {
    const { error } = await this.supabase.rpc('set_phone_presence', { p_share: share });
    if (error) throw error;
  }

  async setQuietHours(q: QuietHours): Promise<void> {
    const { error } = await this.supabase.rpc('set_quiet_hours', {
      p_enabled: q.quiet_enabled,
      p_start: q.quiet_start,
      p_end: q.quiet_end,
      p_mentions: q.quiet_mentions,
    });
    if (error) throw error;
  }

  async setPreference(category: string, inApp: boolean, push: boolean): Promise<void> {
    const { error } = await this.supabase.rpc('set_notification_preference', {
      p_category: category,
      p_in_app: inApp,
      p_push: push,
    });
    if (error) throw error;
  }

  private async diagnosticContext() {
    await this.auth.ready;
    const generation = this.auth.generation();
    const session = this.auth.session();
    if (!session) throw new Error('Sign in before checking notifications.');
    const current = () => this.auth.generation() === generation;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const endpoint = await Promise.race([
      (async () => {
        const registration = await navigator.serviceWorker?.getRegistration();
        return (await registration?.pushManager.getSubscription())?.endpoint ?? null;
      })(),
      new Promise<null>((resolve) => (timer = setTimeout(() => resolve(null), 2000))),
    ]).finally(() => clearTimeout(timer));
    if (!current()) throw new Error('The signed-in account changed.');
    return { endpoint, token: session.access_token, current };
  }

  /** A test for this subscription only, rather than every phone on the account. */
  async sendLockTest(): Promise<string> {
    const context = await this.diagnosticContext();
    if (!context.endpoint) throw new Error('Turn on notifications on this device first.');
    const { data, error } = await this.supabase
      .rpc('send_lock_test', { p_endpoint: context.endpoint })
      .setHeader('Authorization', 'Bearer ' + context.token);
    if (!context.current()) throw new Error('The signed-in account changed.');
    if (error) throw error;
    return data!;
  }

  /** Recent account-wide delays, with the lock-screen result for this subscription. */
  async pushDelayStatus(): Promise<PushDelayStatus> {
    const context = await this.diagnosticContext();
    const { data, error } = await this.supabase
      .rpc('push_delay_status', { p_endpoint: context.endpoint ?? undefined })
      .setHeader('Authorization', 'Bearer ' + context.token);
    if (!context.current()) throw new Error('The signed-in account changed.');
    if (error) throw error;
    return data as unknown as PushDelayStatus;
  }

  async sendTestPush(): Promise<void> {
    const { error } = await this.supabase.rpc('send_test_push');
    if (error) throw error;
  }

  async saveSubscription(sub: PushSubscriptionJSON): Promise<void> {
    const { error } = await this.supabase.rpc('save_push_subscription', {
      p_endpoint: sub.endpoint!,
      p_p256dh: sub.keys!['p256dh'],
      p_auth: sub.keys!['auth'],
      p_user_agent: navigator.userAgent.slice(0, 300),
    });
    if (error) throw error;
  }

  async deleteSubscription(
    endpoint: string,
    signal?: AbortSignal,
    authorization?: string,
  ): Promise<void> {
    const query = this.supabase.rpc('delete_push_subscription', {
      p_endpoint: endpoint,
    });
    if (authorization) query.setHeader('Authorization', authorization);
    const { error } = await (signal ? query.abortSignal(signal) : query);
    if (error) throw error;
  }

  /** Emits on any change to the user's notifications (RLS limits rows to their own). */
  changes(userId: string): Observable<void> {
    return new Observable<void>((subscriber) => {
      const channel = this.supabase
        .channel(`notifications:${userId}`)
        .on(
          'postgres_changes',
          { event: '*', schema: 'public', table: 'notifications', filter: `user_id=eq.${userId}` },
          () => subscriber.next(),
        )
        .subscribe((status) => {
          if (status === 'SUBSCRIBED') subscriber.next();
        });
      return () => void this.supabase.removeChannel(channel);
    });
  }
}
