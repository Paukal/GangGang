import { Injector, runInInjectionContext } from '@angular/core';
import { MatDialog } from '@angular/material/dialog';
import { of } from 'rxjs';
import { afterEach, vi } from 'vitest';
import { VersionService } from './version.service';
import { AuthService } from './auth.service';

const seenKey = 'gg-seen-version';
const notes = (version: string) => ({ version, date: null, items: ['Release ' + version] });

function setup(previous?: string) {
  const values = new Map<string, string>();
  if (previous) values.set(seenKey, previous);
  vi.stubGlobal('localStorage', {
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => values.set(key, value),
  });
  const open = vi.fn().mockReturnValue({ afterClosed: () => of(undefined) });
  const injector = Injector.create({
    providers: [
      { provide: MatDialog, useValue: { open } },
      { provide: AuthService, useValue: { generation: () => 1 } },
    ],
  });
  const versions = runInInjectionContext(injector, () => new VersionService());
  const current = versions.version;
  const manifest = {
    version: current,
    commit: 'test',
    builtAt: '',
    changelog: [notes('999.0.0'), notes(current), notes('1.1.0'), notes('1.0.0')],
  };
  const fetchInfo = vi.spyOn(versions, 'fetchInfo').mockResolvedValue(manifest);
  return { versions, open, current, manifest, fetchInfo, seen: () => values.get(seenKey) };
}

describe('What’s new after an update', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('records a first install without showing old news', async () => {
    const { versions, seen, current, open, fetchInfo } = setup();
    await versions.whatsNewOnOpen();
    expect(seen()).toBe(current);
    expect(open).not.toHaveBeenCalled();
    expect(fetchInfo).not.toHaveBeenCalled();
  });

  it('shows only missed releases through this build, once even on overlapping opens', async () => {
    const { versions, open, current, seen } = setup('1.0.0');
    await Promise.all([versions.whatsNewOnOpen(), versions.whatsNewOnOpen()]);
    await versions.whatsNewOnOpen();
    expect(open).toHaveBeenCalledTimes(1);
    // The build's own version is skipped when it's a patch release.
    const own = Number(current.split('.')[2]) > 0 ? [] : [notes(current)];
    expect(open.mock.calls[0][1].data).toEqual([...own, notes('1.1.0')]);
    expect(seen()).toBe(current);
  });

  it('retries when offline or served older notes during a rollout', async () => {
    const { versions, open, current, seen, manifest, fetchInfo } = setup('1.0.0');
    fetchInfo.mockResolvedValueOnce(null).mockResolvedValueOnce({
      ...manifest,
      version: '1.1.0',
      changelog: [notes('1.1.0')],
    });
    await versions.whatsNewOnOpen();
    await versions.whatsNewOnOpen();
    expect(open).not.toHaveBeenCalled();
    expect(seen()).toBe('1.0.0');
    await versions.whatsNewOnOpen();
    expect(open).toHaveBeenCalledTimes(1);
    expect(seen()).toBe(current);
  });

  it('skips quiet versions in the pop-up but lists them in What’s new', async () => {
    const { versions, open, current, seen, manifest, fetchInfo } = setup('1.1.0');
    const quiet = { ...notes(current), quiet: true };
    fetchInfo.mockResolvedValue({ ...manifest, changelog: [quiet, notes('1.1.0')] });
    await versions.whatsNewOnOpen();
    expect(open).not.toHaveBeenCalled();
    expect(seen()).toBe(current);
    await versions.showRecent();
    expect(open.mock.calls[0][1].data).toEqual([quiet, notes('1.1.0')]);
  });

  it('does not mark a quiet build seen after the active account changes', async () => {
    const { versions, open, current, seen, manifest, fetchInfo } = setup('1.1.0');
    const quiet = { ...notes(current), quiet: true };
    let active = true;
    fetchInfo.mockImplementation(async () => {
      active = false;
      return { ...manifest, changelog: [quiet] };
    });
    await versions.whatsNewOnOpen(() => active);
    expect(open).not.toHaveBeenCalled();
    expect(seen()).toBe('1.1.0');
  });

  it('does not overwrite a newer seen marker after a quiet build fetch', async () => {
    const { versions, open, current, seen, manifest, fetchInfo } = setup('1.1.0');
    const quiet = { ...notes(current), quiet: true };
    fetchInfo.mockImplementation(async () => {
      localStorage.setItem(seenKey, '999.0.0');
      return { ...manifest, changelog: [quiet] };
    });
    await versions.whatsNewOnOpen();
    expect(open).not.toHaveBeenCalled();
    expect(seen()).toBe('999.0.0');
  });

  it('never pops up for patch releases', async () => {
    const { versions, open, current, seen, manifest, fetchInfo } = setup('1.0.0');
    fetchInfo.mockResolvedValue({
      ...manifest,
      changelog: [notes(current), notes('1.0.2'), notes('1.0.1')],
    });
    await versions.whatsNewOnOpen();
    expect(open.mock.calls[0]?.[1].data ?? []).not.toContainEqual(notes('1.0.1'));
    expect(open.mock.calls[0]?.[1].data ?? []).not.toContainEqual(notes('1.0.2'));
    expect(seen()).toBe(current);
  });

  it('shows the other missed releases when the latest one is quiet', async () => {
    const { versions, open, current, manifest, fetchInfo } = setup('1.0.0');
    const quiet = { ...notes(current), quiet: true };
    fetchInfo.mockResolvedValue({
      ...manifest,
      changelog: [quiet, notes('1.1.0'), notes('1.0.0')],
    });
    await versions.whatsNewOnOpen();
    expect(open.mock.calls[0][1].data).toEqual([notes('1.1.0')]);
  });

  it('leaves a newer marker intact on rollback and still allows manual viewing', async () => {
    const { versions, seen, open } = setup('999.0.0');
    await versions.whatsNewOnOpen();
    expect(open).not.toHaveBeenCalled();
    await versions.showRecent();
    expect(open).toHaveBeenCalledTimes(1);
    expect(seen()).toBe('999.0.0');
  });
});
