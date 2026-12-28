import { effect, untracked, type Signal } from '@angular/core';

/** Enroll from any page. A successful check also covers accounts awaiting recovery. */
export function watchChatEnrollment(
  member: Signal<string | null>,
  ensure: (user: string) => Promise<void>,
) {
  return effect((onCleanup) => {
    const user = member();
    if (!user) return;
    let active = true;
    let delay = 5000;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const clearRetry = () => {
      clearTimeout(timer);
      window.removeEventListener('online', retry);
      document.removeEventListener('visibilitychange', retry);
    };
    const retry = () => {
      if (document.visibilityState === 'visible' && navigator.onLine) enroll();
    };
    const enroll = () => {
      clearRetry();
      if (!active || member() !== user) return;
      // Only arm a retry after failure. Events can't start overlapping attempts
      // or trigger another check after success, recovery or an explicit Forget.
      void ensure(user).catch(() => {
        if (!active || member() !== user) return;
        timer = setTimeout(retry, delay);
        delay = Math.min(delay * 2, 60000);
        window.addEventListener('online', retry);
        document.addEventListener('visibilitychange', retry);
      });
    };
    onCleanup(() => {
      active = false;
      clearRetry();
    });
    untracked(enroll);
  });
}
