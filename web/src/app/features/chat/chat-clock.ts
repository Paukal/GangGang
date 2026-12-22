import type { AppSupabaseClient } from '../../core/supabase';

let sample: { server: number; elapsed: number } | undefined;

/** Same clock for the fixed send cutoff, queued retries and countdowns. */
export function chatNow(): number {
  // A phone can fix its wall clock automatically while the chat is open.
  // Advancing the sample by elapsed time avoids applying that correction twice.
  return sample ? sample.server + Math.floor(performance.now() - sample.elapsed) : Date.now();
}

/** Sample the database clock alongside the channel lookup. No grace period is
 * added to retries: the server can no longer deduplicate a deleted timed row. */
export async function syncChatClock(client: AppSupabaseClient): Promise<void> {
  const started = performance.now();
  try {
    const { data, error } = await client
      .rpc('chat_server_time')
      .abortSignal(AbortSignal.timeout(3000));
    const received = performance.now();
    if (error || typeof data !== 'string' || received < started || received - started > 3000)
      return;
    // Use receipt time so network latency cannot lengthen the send window.
    const server = Date.parse(data);
    if (Math.abs(server - Date.now()) <= 5 * 60_000) sample = { server, elapsed: received };
  } catch {
    // Older servers and offline clients can still open chats using the last clock sample.
  }
}
