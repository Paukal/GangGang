import { Injectable, Injector, inject } from '@angular/core';
import { SwUpdate, type VersionReadyEvent } from '@angular/service-worker';
import { filter } from 'rxjs';
import { VersionService } from './version.service';

const CHECK_EVERY_MS = 30 * 60_000;

/**
 * Installed PWAs keep running the cached version until every window is closed,
 * which on phones can take days. Check for a new deployment when the app comes
 * to the foreground (and every 30 min), then offer a reload.
 */
@Injectable({ providedIn: 'root' })
export class AppUpdateService {
  private readonly sw = inject(SwUpdate);
  private readonly injector = inject(Injector);
  private readonly versions = inject(VersionService);
  private started = false;

  start(): void {
    if (this.started || !this.sw.isEnabled) return;
    this.started = true;

    this.sw.versionUpdates
      .pipe(filter((e): e is VersionReadyEvent => e.type === 'VERSION_READY'))
      .subscribe(() => void this.offerReload());

    // The cached app can't be served any more (e.g. files removed): reload is the only fix.
    this.sw.unrecoverable.subscribe(() => document.location.reload());

    // Root service: lives as long as the app, so no teardown needed.
    const check = () => void this.sw.checkForUpdate().catch(() => {});
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'visible') check();
    });
    setInterval(check, CHECK_EVERY_MS);
  }

  /** Snackbar code loads only when needed: it isn't part of the first download. */
  private async offerReload(): Promise<void> {
    const { MatSnackBar } = await import('@angular/material/snack-bar');
    // The deployed build's version.json names the new version.
    const next = (await this.versions.fetchInfo())?.version;
    const text =
      next && next !== this.versions.version
        ? `GangGang ${next} is available`
        : 'A new version of GangGang is available';
    this.injector
      .get(MatSnackBar)
      .open(text, 'Reload')
      .onAction()
      .subscribe(() => void this.activate());
  }

  private async activate(): Promise<void> {
    try {
      await this.sw.activateUpdate();
    } finally {
      document.location.reload();
    }
  }
}
