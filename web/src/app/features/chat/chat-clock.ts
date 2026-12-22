import type { AppSupabaseClient } from '../../core/supabase';

let offset = 0;

/** Same clock for the fixed send cutoff, queued retries and countdowns. */
export function chatNow(): number {
  return Date.now() + offset;
}

/** Sample the database clock alongside the channel lookup. No grace period is
 * added to retries: the server can no longer deduplicate a deleted timed row. */
export async function syncChatClock(client: AppSupabaseClient): Promise<void> {
  const started = Date.now();
  try {
    const { data, error } = await client
      .rpc('chat_server_time')
      .abortSignal(AbortSignal.timeout(3000));
    const received = Date.now();
    if (error || typeof data !== 'string' || received < started || received - started > 3000)
      return;
    // Use receipt time so network latency cannot lengthen the send window.
    const delta = Date.parse(data) - received;
    if (Math.abs(delta) <= 5 * 60_000) offset = delta;
  } catch {
    // Older servers and offline clients can still open chats using the last known offset.
  }
}
