import { Injectable, inject } from '@angular/core';
import { MatDialog } from '@angular/material/dialog';
import { environment } from '../../environments/environment';

export interface ChangelogEntry {
  version: string;
  date: string | null;
  items: string[];
}

interface VersionInfo {
  version: string;
  commit: string;
  builtAt: string;
  changelog: ChangelogEntry[];
}

const SEEN_KEY = 'gg-seen-version';

/** a > b for "MAJOR.MINOR.PATCH". */
export function isNewer(a: string, b: string): boolean {
  const x = a.split('.').map(Number);
  const y = b.split('.').map(Number);
  for (let i = 0; i < 3; i++) if ((x[i] ?? 0) !== (y[i] ?? 0)) return (x[i] ?? 0) > (y[i] ?? 0);
  return false;
}

/** This build's version, and the "What's new" pop-up after an update. */
@Injectable({ providedIn: 'root' })
export class VersionService {
  private readonly dialog = inject(MatDialog);

  readonly version = environment.appVersion;
  readonly commit = environment.commit;
  readonly builtAt = environment.builtAt;

  /** version.json of the deployed build (the newest one, even before this app reloads). */
  async fetchInfo(): Promise<VersionInfo | null> {
    try {
      const res = await fetch(`/version.json?t=${Date.now()}`, { cache: 'no-store' });
      return res.ok ? ((await res.json()) as VersionInfo) : null;
    } catch {
      return null;
    }
  }

  /**
   * After an update, show once what changed since the version this phone last ran.
   * Resolves when the pop-up is closed (or right away when there's nothing to show).
   */
  async whatsNewOnOpen(): Promise<void> {
    const seen = localStorage.getItem(SEEN_KEY);
    localStorage.setItem(SEEN_KEY, this.version);
    // First time on this phone: nothing to compare with.
    if (!seen || !isNewer(this.version, seen)) return;
    const info = await this.fetchInfo();
    const entries = (info?.changelog ?? []).filter(
      (e) => e.items.length && isNewer(e.version, seen) && !isNewer(e.version, this.version),
    );
    if (!entries.length) return;
    await this.showWhatsNew(entries);
  }

  /** Recent changes, newest first (Profile → What's new). */
  async showRecent(count = 3): Promise<void> {
    const info = await this.fetchInfo();
    const entries = (info?.changelog ?? []).filter((e) => e.items.length).slice(0, count);
    if (entries.length) await this.showWhatsNew(entries);
  }

  private async showWhatsNew(entries: ChangelogEntry[]): Promise<void> {
    const { WhatsNewDialog } = await import('../shared/ui/whats-new.dialog');
    const ref = this.dialog.open(WhatsNewDialog, { data: entries, maxWidth: '440px' });
    await new Promise<void>((resolve) => ref.afterClosed().subscribe(() => resolve()));
  }
}
