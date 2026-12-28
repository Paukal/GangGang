import { activePushSession } from '../../core/preview-settings';

/**
 * Phone notifications for chats (shown by our service worker, see public/sw.js).
 * Each chat has one notification, tagged "chat:<channel id without dashes>". When 3 or more
 * chats have one, the service worker merges them into a "chat-summary" notification.
 */
export interface ChatNote {
  label: string;
  count: number;
  url: string;
  /** The chat's newest message ("Tomas: on my way"). */
  latest?: string;
  /** One-time link that marks it read in the app when swiped away (see sw.js). */
  dismiss?: string | null;
}

const SUMMARY = 'chat-summary';

export function chatTag(channelId: string): string {
  return 'chat:' + channelId.replace(/-/g, '');
}

/** The summary's title and text for these chats. Kept in step with sw.js. */
export function summaryText(chats: ChatNote[]): { title: string; body: string } {
  const total = chats.reduce((s, c) => s + (c.count || 1), 0);
  const n = total >= 100 ? '99+' : String(total);
  return {
    title: `${n} new ${total === 1 ? 'message' : 'messages'} in ${chats.length} chats`,
    // One line per chat; the down arrow on Android shows them all.
    body: chats
      .map(
        (c) => `${c.label} (${c.count >= 100 ? '99+' : c.count})${c.latest ? ': ' + c.latest : ''}`,
      )
      .join('\n'),
  };
}

/** Removes a chat's phone notification (after reading it in the app) and updates the summary. */
export async function dismissChatNotifications(channelId: string): Promise<void> {
  try {
    if (!('serviceWorker' in navigator)) return;
    const reg = await navigator.serviceWorker.getRegistration();
    if (!reg?.getNotifications) return;
    const tag = chatTag(channelId);
    for (const n of await reg.getNotifications({ tag })) n.close();

    const [summary] = await reg.getNotifications({ tag: SUMMARY });
    const chats = { ...((summary?.data?.chats ?? {}) as Record<string, ChatNote>) };
    const { pushOwner, pushSession } = summary?.data ?? {};
    if (
      !summary ||
      !(tag in chats) ||
      !pushSession ||
      (await activePushSession(pushOwner)) !== pushSession
    )
      return;
    const show = async (title: string, options: NotificationOptions) => {
      if ((await activePushSession(pushOwner)) !== pushSession) return;
      await reg.showNotification(title, {
        ...options,
        data: { ...options.data, pushOwner, pushSession },
      });
      if ((await activePushSession(pushOwner)) !== pushSession) {
        for (const note of await reg.getNotifications({ tag: options.tag })) {
          if (note.data?.pushSession === pushSession) note.close();
        }
      }
    };
    delete chats[tag];
    summary.close();
    const left = Object.entries(chats);
    if (!left.length) return;
    const options = {
      icon: '/icons/icon-192x192.png',
      badge: '/icons/badge-96.png',
      silent: true,
    };
    if (left.length === 1) {
      // One chat left: show it on its own again.
      const [leftTag, c] = left[0];
      await show(c.label, {
        ...options,
        tag: leftTag,
        body: c.latest ?? `${c.count >= 100 ? '99+' : c.count} new messages`,
        data: {
          chat: c,
          dismiss: c.dismiss ?? null,
          onActionClick: { default: { operation: 'navigateLastFocusedOrOpen', url: c.url } },
        },
      });
      return;
    }
    const text = summaryText(left.map(([, c]) => c));
    await show(text.title, {
      ...options,
      tag: SUMMARY,
      body: text.body,
      data: {
        chats,
        onActionClick: { default: { operation: 'navigateLastFocusedOrOpen', url: '/chat' } },
      },
    });
  } catch {
    // Notifications are a nicety: never break reading a chat over them.
  }
}
