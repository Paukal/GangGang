import { Injectable, inject } from '@angular/core';
import { MatDialog } from '@angular/material/dialog';
import { environment } from '../../environments/environment';
import { AuthService } from './auth.service';

export interface ChangelogEntry {
  version: string;
  date: string | null;
  items: string[];
  /** Listed in What's new, but doesn't open the pop-up after updating. */
  quiet?: boolean;
}

interface VersionInfo {
  version: string;
  commit: string;
  builtAt: string;
  changelog: ChangelogEntry[];
}

const SEEN_KEY = 'gg-seen-version';

/** Patch releases (x.y.1 and up) never open the pop-up; they're still listed in What's new. */
const isPatch = (version: string) => Number(version.split('.')[2] ?? 0) > 0;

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
  private readonly auth = inject(AuthService);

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
  async whatsNewOnOpen(active = () => true): Promise<void> {
    const seen = localStorage.getItem(SEEN_KEY);
    // First time on this phone: nothing to compare with.
    if (!seen) {
      localStorage.setItem(SEEN_KEY, this.version);
      return;
    }
    if (!isNewer(this.version, seen)) return;
    const info = await this.fetchInfo();
    // An offline launch or stale deployment manifest should retry on the next open.
    if (!info?.changelog?.some((entry) => entry.version === this.version)) return;
    const entries = info.changelog.filter(
      (e) =>
        e.items.length &&
        !e.quiet &&
        !isPatch(e.version) &&
        isNewer(e.version, seen) &&
        !isNewer(e.version, this.version),
    );
    if (!entries.length) {
      // A quiet build is seen only if this account and marker are still current.
      if (active() && localStorage.getItem(SEEN_KEY) === seen)
        localStorage.setItem(SEEN_KEY, this.version);
      return;
    }
    await this.showWhatsNew(entries, active, seen);
  }

  /** Recent changes, newest first (Profile → What's new). */
  async showRecent(count = 3): Promise<void> {
    const generation = this.auth.generation();
    const info = await this.fetchInfo();
    const entries = (info?.changelog ?? []).filter((e) => e.items.length).slice(0, count);
    if (entries.length)
      await this.showWhatsNew(entries, () => generation === this.auth.generation());
  }

  private async showWhatsNew(
    entries: ChangelogEntry[],
    active: () => boolean,
    since?: string,
  ): Promise<void> {
    const { WhatsNewDialog } = await import('../shared/ui/whats-new.dialog');
    if (!active()) return;
    // Another tab may already have shown these notes while we loaded the dialog.
    if (since && localStorage.getItem(SEEN_KEY) !== since) return;
    const ref = this.dialog.open(WhatsNewDialog, { data: entries, maxWidth: '440px' });
    if (since) localStorage.setItem(SEEN_KEY, this.version);
    await new Promise<void>((resolve) => ref.afterClosed().subscribe(() => resolve()));
  }
}
