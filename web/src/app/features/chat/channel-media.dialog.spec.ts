import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { MAT_DIALOG_DATA, MatDialog, MatDialogRef } from '@angular/material/dialog';
import { Subject } from 'rxjs';
import { vi } from 'vitest';
import { AuthService } from '../../core/auth.service';
import { ChannelMediaDialog } from './channel-media.dialog';
import { ChatData } from './chat.data';
import { SealedChatService } from './sealed-chat.service';

const now = new Date();
const base = { created_at: now.toISOString(), expires_at: null, kind: 'user' };
const legacy = { ...base, id: 'legacy', photos: [{ path: 'old', w: 1, h: 1 }] };
const encrypted = { ...base, id: 'encrypted', payload: { sealed: 'ciphertext' } };
const image = { path: 'new', mime: 'image/jpeg', w: 1, h: 1 };

async function setup(
  expires?: string,
  page?: Promise<unknown[]>,
  clearsMessages = false,
  membersOnly = false,
) {
  const recipient = signal(true);
  const accessible = signal(true);
  const changes = new Subject<unknown>();
  const user = signal({ id: 'alice' });
  const revision = signal(0);
  const channelMediaMessages = vi
    .fn()
    .mockReturnValue(page ?? Promise.resolve([legacy, { ...encrypted, expires_at: expires }]));
  const messageLifetimes = vi
    .fn()
    .mockResolvedValue([legacy, { ...encrypted, expires_at: expires }]);
  let connection = (_connected: boolean) => {};
  const download = vi.fn().mockResolvedValue(new Blob(['demo']));
  const viewer = { close: vi.fn(), afterClosed: () => new Subject() };
  const display = vi.fn(() => viewer);
  const close = vi.fn();
  const open = vi.fn().mockResolvedValue({ files: [image, { path: 'voice', mime: 'audio/webm' }] });
  TestBed.configureTestingModule({
    providers: [
      {
        provide: MAT_DIALOG_DATA,
        useValue: {
          channelId: 'room',
          title: 'Room',
          clearsMessages,
          membersOnly: () => membersOnly,
          recipient,
          accessible,
        },
      },
      { provide: MatDialogRef, useValue: { close } },
      { provide: MatDialog, useValue: { open: display } },
      { provide: AuthService, useValue: { user } },
      {
        provide: ChatData,
        useValue: {
          channelMediaMessages,
          channelChanges: (_channelId: string, onStatus: (connected: boolean) => void) => {
            connection = onStatus;
            return changes;
          },
          messageLifetimes,
          photoUrl: async () => 'https://example.invalid/old.jpg',
        },
      },
      { provide: SealedChatService, useValue: { revision, download, open } },
    ],
  }).overrideComponent(ChannelMediaDialog, { set: { template: '', imports: [] } });
  const fixture = TestBed.createComponent(ChannelMediaDialog);
  fixture.detectChanges();
  await fixture.whenStable();
  if (!page) await vi.waitFor(() => expect(fixture.componentInstance['photos']()).toHaveLength(2));
  return {
    fixture,
    recipient,
    accessible,
    dialog: fixture.componentInstance,
    revision,
    viewer,
    user,
    close,
    download,
    open,
    display,
    changes,
    messageLifetimes,
    connection,
  };
}

it('lists old and encrypted media but downloads only the selected encrypted file', async () => {
  const { fixture, dialog, download, display, revision, viewer, close } = await setup();
  const create = vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:photo');
  const revoke = vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => {});
  try {
    expect(dialog['photos']().map((p) => p.path)).toEqual(['old', 'new']);
    expect(download).not.toHaveBeenCalled();
    await dialog['open'](dialog['photos']()[1]);
    expect(download).toHaveBeenCalledWith('alice', image);
    expect(display).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ data: { urls: ['blob:photo'], index: 0 } }),
    );
    revision.update((value) => value + 1);
    fixture.detectChanges();
    await fixture.whenStable();
    expect(viewer.close).toHaveBeenCalled();
    expect(revoke).toHaveBeenCalledWith('blob:photo');
    expect(close).toHaveBeenCalled();
  } finally {
    create.mockRestore();
    revoke.mockRestore();
  }
});

it('closes the media viewer when its source message is deleted', async () => {
  const { dialog, changes, viewer } = await setup();
  const create = vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:photo');
  const revoke = vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => {});
  try {
    await dialog['open'](dialog['photos']()[1]);
    changes.next({ id: 'encrypted', deleted_at: new Date().toISOString() });
    expect(dialog['photos']().map((item) => item.path)).toEqual(['old']);
    expect(viewer.close).toHaveBeenCalled();
    expect(revoke).toHaveBeenCalledWith('blob:photo');
  } finally {
    create.mockRestore();
    revoke.mockRestore();
  }
});

it('closes the media viewer after reconnecting when its source was deleted offline', async () => {
  const { dialog, messageLifetimes, connection, viewer } = await setup();
  const create = vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:photo');
  const revoke = vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => {});
  try {
    await dialog['open'](dialog['photos']()[1]);
    connection(false);
    expect(messageLifetimes).not.toHaveBeenCalled();
    messageLifetimes.mockResolvedValue([legacy, { ...encrypted, deleted_at: now.toISOString() }]);
    connection(true);
    expect(messageLifetimes).toHaveBeenCalledWith('room', 'alice', ['legacy', 'encrypted']);
    await vi.waitFor(() => expect(dialog['photos']().map((p) => p.path)).toEqual(['old']));
    expect(viewer.close).toHaveBeenCalled();
    expect(revoke).toHaveBeenCalledWith('blob:photo');
  } finally {
    create.mockRestore();
    revoke.mockRestore();
  }
});

it('drops cached thumbnails for messages missing when the tab becomes visible', async () => {
  const { dialog, messageLifetimes } = await setup();
  await vi.waitFor(() => expect(dialog['urls']()['old']).toBeTruthy());
  const visibility = vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('hidden');
  try {
    messageLifetimes.mockResolvedValue([encrypted]);
    document.dispatchEvent(new Event('visibilitychange'));
    expect(messageLifetimes).not.toHaveBeenCalled();
    visibility.mockReturnValue('visible');
    document.dispatchEvent(new Event('visibilitychange'));
    await vi.waitFor(() => expect(dialog['photos']().map((p) => p.path)).toEqual(['new']));
    expect(dialog['urls']()).toEqual({});
  } finally {
    visibility.mockRestore();
  }
});

it('checks a pending page before displaying it when the subscription reconnects', async () => {
  let resolvePage!: (rows: unknown[]) => void;
  const page = new Promise<unknown[]>((resolve) => (resolvePage = resolve));
  const { dialog, messageLifetimes, connection } = await setup(undefined, page);
  let resolveRows!: (rows: unknown[]) => void;
  messageLifetimes.mockReturnValue(new Promise<unknown[]>((resolve) => (resolveRows = resolve)));

  connection(false);
  connection(true);
  resolvePage([legacy, encrypted]);
  await vi.waitFor(() =>
    expect(messageLifetimes).toHaveBeenCalledWith('room', 'alice', ['legacy', 'encrypted']),
  );
  expect(dialog['photos']()).toEqual([]);
  resolveRows([legacy]);
  await vi.waitFor(() => expect(dialog['photos']().map((p) => p.path)).toEqual(['old']));
});

it('closes the media viewer when its source message expires', async () => {
  const expiry = Date.now() + 60_000;
  const { dialog, viewer } = await setup(new Date(expiry).toISOString());
  const create = vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:photo');
  const revoke = vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => {});
  const clock = vi.spyOn(Date, 'now');
  try {
    await dialog['open'](dialog['photos']()[1]);
    clock.mockReturnValue(expiry);
    document.dispatchEvent(new Event('visibilitychange'));
    expect(dialog['photos']().map((p) => p.path)).toEqual(['old']);
    expect(viewer.close).toHaveBeenCalled();
    expect(revoke).toHaveBeenCalledWith('blob:photo');
  } finally {
    clock.mockRestore();
    create.mockRestore();
    revoke.mockRestore();
  }
});

it('closes a photo after a bulk clear while the gallery stays open', async () => {
  vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
  const create = vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:photo');
  const revoke = vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => {});
  const visibility = vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('visible');
  try {
    const { fixture, dialog, messageLifetimes, viewer } = await setup(undefined, undefined, true);
    await dialog['open'](dialog['photos']()[1]);
    messageLifetimes.mockResolvedValue([legacy]);
    await vi.advanceTimersByTimeAsync(20_000);
    expect(messageLifetimes).toHaveBeenCalledWith('room', 'alice', ['legacy', 'encrypted']);
    expect(dialog['photos']().map((p) => p.path)).toEqual(['old']);
    expect(viewer.close).toHaveBeenCalledOnce();
    expect(revoke).toHaveBeenCalledWith('blob:photo');
    fixture.destroy();
  } finally {
    vi.useRealTimers();
    create.mockRestore();
    revoke.mockRestore();
    visibility.mockRestore();
  }
});

it('never opens or downloads wrapped and disappearing photos from the gallery', async () => {
  const page = Promise.resolve([
    { ...legacy, view_once: true },
    { ...encrypted, view_once: true },
    { ...encrypted, gift: true },
  ]);
  const { dialog, open, download } = await setup(undefined, page);
  await vi.waitFor(() => expect(dialog['loading']()).toBe(false));
  expect(dialog['photos']()).toEqual([]);
  expect(open).not.toHaveBeenCalled();
  expect(download).not.toHaveBeenCalled();
});

it('prunes private sealed photos and closes the viewer as soon as membership changes', async () => {
  const { fixture, recipient, dialog, viewer } = await setup(undefined, undefined, false, true);
  vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:private');
  const revoke = vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => {});
  try {
    await dialog['open'](dialog['photos']()[1]);
    recipient.set(false);
    fixture.detectChanges();
    expect(viewer.close).toHaveBeenCalledOnce();
    expect(revoke).toHaveBeenCalledWith('blob:private');
    expect(dialog['photos']().map((p) => p.path)).toEqual(['old']);
  } finally {
    vi.restoreAllMocks();
  }
});

it('discards late private downloads without creating a viewer URL after removal', async () => {
  const { fixture, recipient, dialog, download, display } = await setup(
    undefined,
    undefined,
    false,
    true,
  );
  const create = vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:private');
  try {
    let finish!: (file: Blob) => void;
    download.mockReturnValueOnce(new Promise<Blob>((resolve) => (finish = resolve)));
    const opening = dialog['open'](dialog['photos']()[1]);
    recipient.set(false);
    fixture.detectChanges();
    finish(new Blob());
    await opening;
    expect(create).not.toHaveBeenCalled();
    expect(display).not.toHaveBeenCalled();
  } finally {
    create.mockRestore();
  }
});

it('probes a sealed photo as well as a visible legacy row when checking private bulk clears', async () => {
  vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
  vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('visible');
  vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:private');
  const revoke = vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => {});
  try {
    const visible = Array.from({ length: 30 }, (_, i) => ({ ...legacy, id: 'legacy-' + i }));
    const { fixture, dialog, messageLifetimes, viewer } = await setup(
      undefined,
      Promise.resolve([encrypted, ...visible]),
      true,
      true,
    );
    await vi.waitFor(() => expect(dialog['photos']()).toHaveLength(31));
    await dialog['open'](dialog['photos']()[0]);
    messageLifetimes.mockResolvedValue(visible);
    await vi.advanceTimersByTimeAsync(20_000);
    expect(messageLifetimes).toHaveBeenNthCalledWith(1, 'room', 'alice', [
      'legacy-29',
      'encrypted',
    ]);
    expect(dialog['photos']().some((p) => p.sealed)).toBe(false);
    expect(viewer.close).toHaveBeenCalledOnce();
    expect(revoke).toHaveBeenCalledWith('blob:private');
    fixture.destroy();
  } finally {
    vi.restoreAllMocks();
    vi.useRealTimers();
  }
});

it.each([true, false])(
  'checks an active gallery for removed recipients only when private (private=%s)',
  async (membersOnly) => {
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
    vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('visible');
    try {
      const { fixture, dialog, messageLifetimes } = await setup(
        undefined,
        undefined,
        false,
        membersOnly,
      );
      messageLifetimes.mockResolvedValue([legacy]);
      await vi.advanceTimersByTimeAsync(20_000);
      if (membersOnly)
        expect(messageLifetimes).toHaveBeenCalledExactlyOnceWith('room', 'alice', ['encrypted']);
      else expect(messageLifetimes).not.toHaveBeenCalled();
      expect(dialog['photos']().some((p) => p.sealed)).toBe(!membersOnly);
      fixture.destroy();
    } finally {
      vi.restoreAllMocks();
      vi.useRealTimers();
    }
  },
);

it('closes the entire gallery and active viewer when the room disappears from the overview', async () => {
  const { fixture, dialog, accessible, viewer, close } = await setup();
  vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:private');
  const revoke = vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => {});
  try {
    await dialog['open'](dialog['photos']()[1]);
    accessible.set(false);
    fixture.detectChanges();
    expect(viewer.close).toHaveBeenCalledOnce();
    expect(close).toHaveBeenCalledOnce();
    expect(revoke).toHaveBeenCalledWith('blob:private');
    expect(dialog['photos']()).toEqual([]);
  } finally {
    vi.restoreAllMocks();
  }
});
