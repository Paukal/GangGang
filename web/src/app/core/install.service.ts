import { Injectable, computed, signal } from '@angular/core';

interface InstallPromptEvent extends Event {
  prompt(): Promise<void>;
  userChoice: Promise<{ outcome: 'accepted' | 'dismissed' }>;
}

export function isIos(): boolean {
  return (
    /iPad|iPhone|iPod/.test(navigator.userAgent) ||
    // iPadOS reports itself as a Mac.
    (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1)
  );
}

export function isStandalone(): boolean {
  return (
    matchMedia('(display-mode: standalone)').matches ||
    (navigator as Navigator & { standalone?: boolean }).standalone === true
  );
}

const DISMISS_KEY = 'gg-install-dismissed';
const DISMISS_DAYS = 14;

// Chrome (Android, computers) offers installing once; keep the event for our own button.
// Captured at load time: it can fire before any page is shown.
const prompt = signal<InstallPromptEvent | null>(null);
const installed = signal(false);
if (typeof window !== 'undefined') {
  window.addEventListener('beforeinstallprompt', (e) => {
    e.preventDefault();
    prompt.set(e as InstallPromptEvent);
  });
  window.addEventListener('appinstalled', () => {
    installed.set(true);
    prompt.set(null);
  });
}

/** "Install GangGang": a one-tap install where the browser allows it, steps on iPhone. */
@Injectable({ providedIn: 'root' })
export class InstallService {
  private readonly dismissedAt = signal(Number(localStorage.getItem(DISMISS_KEY) ?? 0));

  /** What Home offers: 'button' (one tap), 'ios' (Share → Add to Home Screen) or nothing. */
  readonly offer = computed<'button' | 'ios' | null>(() => {
    if (installed() || isStandalone()) return null;
    if (Date.now() - this.dismissedAt() < DISMISS_DAYS * 86_400_000) return null;
    if (prompt()) return 'button';
    return isIos() ? 'ios' : null;
  });

  async install(): Promise<boolean> {
    const e = prompt();
    if (!e) return false;
    await e.prompt();
    const { outcome } = await e.userChoice;
    prompt.set(null);
    if (outcome === 'accepted') installed.set(true);
    return outcome === 'accepted';
  }

  /** "Not now": hidden for two weeks. */
  dismiss(): void {
    const now = Date.now();
    localStorage.setItem(DISMISS_KEY, String(now));
    this.dismissedAt.set(now);
  }
}
