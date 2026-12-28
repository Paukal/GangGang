import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { afterEach, vi } from 'vitest';
import { AuthService } from '../../core/auth.service';
import { ClubEmojiService } from '../emoji/club-emoji.service';
import { ChatData, type Message } from './chat.data';
import { SealedChatService, type Opened } from './sealed-chat.service';
import { HistoryUnavailable, MessageNotShared } from './history.data';
import { SealedMessage } from './sealed-message';

async function setup(content: Opened) {
  const user = signal({ id: 'alice' });
  const revision = signal(0);
  const verificationRevision = signal(0);
  const readerRevision = signal(0);
  const open = vi.fn().mockResolvedValue(content);
  const download = vi.fn().mockResolvedValue(new Blob());
  TestBed.configureTestingModule({
    providers: [
      { provide: AuthService, useValue: { user } },
      {
        provide: SealedChatService,
        useValue: { revision, readerRevision, verificationRevision, open, download },
      },
      { provide: ChatData, useValue: {} },
      {
        provide: ClubEmojiService,
        useValue: {
          parts: (text: string) => [{ text, url: text === ':party:' ? '/party.webp' : null }],
        },
      },
    ],
  });
  const fixture = TestBed.createComponent(SealedMessage);
  fixture.componentRef.setInput('row', { id: 'message' } as Message);
  fixture.detectChanges();
  await vi.waitFor(() => expect(fixture.componentInstance['content']()).toBe(content));
  fixture.detectChanges();
  return {
    fixture,
    user,
    revision,
    readerRevision,
    verificationRevision,
    open,
    component: fixture.componentInstance,
  };
}

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

it('keeps opened media when the same account receives a refreshed session', async () => {
  const content = {
    text: '',
    size: null,
    files: [{ path: 'image', key: 'key', mime: 'image/webp', w: 1, h: 1 }],
  };
  const { fixture, user, open, component } = await setup(content);
  vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:photo');
  const revoke = vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => {});
  await component['showFiles'](content);
  expect(component['media']()?.[0].url).toBe('blob:photo');

  user.set({ id: 'alice' });
  fixture.detectChanges();
  await fixture.whenStable();
  expect(open).toHaveBeenCalledOnce();
  expect(component['media']()?.[0].url).toBe('blob:photo');
  expect(revoke).not.toHaveBeenCalled();

  user.set({ id: 'bob' });
  fixture.detectChanges();
  expect(component['media']()).toBeNull();
  expect(revoke).toHaveBeenCalledWith('blob:photo');
});

it('keeps an open photo through enrollment and verification but releases it on Forget', async () => {
  const content = {
    text: '',
    size: null,
    unverified: true,
    files: [{ path: 'image', key: 'key', mime: 'image/webp', w: 1, h: 1 }],
  };
  const { fixture, readerRevision, verificationRevision, revision, open, component } =
    await setup(content);
  vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:photo');
  const revoke = vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => {});
  await component['showFiles'](content);
  readerRevision.update((n) => n + 1);
  fixture.detectChanges();
  expect(open).toHaveBeenCalledOnce();
  open.mockResolvedValue({ ...content, unverified: false });
  verificationRevision.update((n) => n + 1);
  fixture.detectChanges();
  await vi.waitFor(() => expect(component['content']()?.unverified).toBe(false));
  expect(component['media']()?.[0].url).toBe('blob:photo');
  expect(revoke).not.toHaveBeenCalled();
  open.mockRejectedValue(new Error('Forgot keys'));
  revision.update((n) => n + 1);
  fixture.detectChanges();
  expect(component['media']()).toBeNull();
  expect(revoke).toHaveBeenCalledWith('blob:photo');
});

it('renders ordinary links and withholds stale plaintext from the copy action', async () => {
  const text = 'See https://example.com and javascript:alert(1)';
  const { fixture, revision, component } = await setup({ text, files: [], size: null });
  const links = (fixture.nativeElement as HTMLElement).querySelectorAll('a');
  expect(links).toHaveLength(1);
  expect(links[0].href).toBe('https://example.com/');
  expect(links[0].rel).toBe('noopener noreferrer');
  expect(component.copyableText()).toBe(text);
  revision.update((value) => value + 1);
  expect(component.copyableText()).toBeNull();
});

it.each([null, 3])('renders club emoji with size %s', async (size) => {
  const { fixture } = await setup({ text: ':party:', files: [], size });
  const image = (fixture.nativeElement as HTMLElement).querySelector('img');
  expect(image?.getAttribute('src')).toBe('/party.webp');
  expect(image?.closest('[data-size]')?.getAttribute('data-size') ?? null).toBe(
    size === null ? null : String(size),
  );
});

it('rechecks a departed sender’s history when the roster gains a key', async () => {
  const { fixture, readerRevision, open, component } = await setup({
    text: 'past',
    files: [],
    size: null,
    unverified: true,
    historicalSender: true,
  });
  open.mockRejectedValueOnce(new Error('Different key'));
  readerRevision.update((n) => n + 1);
  fixture.detectChanges();
  await vi.waitFor(() => expect(component['locked']()).toBe(true));
  expect(component.copyableText()).toBeNull();
});

it('retries only the locked archive entry on transient failure and stops on success', async () => {
  const content = { text: 'older message', size: null, files: [] };
  const { fixture, component, open } = await setup(content);
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
  vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('visible');
  open.mockClear().mockRejectedValueOnce(new HistoryUnavailable());
  fixture.componentRef.setInput('row', { id: 'older' } as Message);
  fixture.detectChanges();
  await vi.advanceTimersByTimeAsync(1999);
  fixture.detectChanges();
  expect(fixture.nativeElement.textContent).toContain('Retry history');
  expect(fixture.nativeElement.querySelector('button')?.hasAttribute('aria-label')).toBe(false);
  expect(open).toHaveBeenCalledOnce();
  await vi.advanceTimersByTimeAsync(1);
  expect(component.copyableText()).toBe(content.text);
  component.retryHistory();
  await vi.advanceTimersByTimeAsync(60000);
  expect(open).toHaveBeenCalledTimes(2);
});

it('bounds retries while another browser backs up, then lets the user retry without refreshing the roster', async () => {
  const content = { text: 'recovered', size: null, files: [] };
  const { fixture, component, open } = await setup(content);
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
  vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('visible');
  open.mockClear().mockRejectedValue(new HistoryUnavailable());
  fixture.componentRef.setInput('row', { id: 'older' } as Message);
  fixture.detectChanges();
  await vi.advanceTimersByTimeAsync(100000);
  expect(open).toHaveBeenCalledTimes(4);
  open.mockResolvedValue(content);
  component.retryHistory();
  await vi.advanceTimersByTimeAsync(0);
  expect(component.copyableText()).toBe(content.text);
});

it('does not retry after identity invalidation or teardown', async () => {
  const { fixture, open, revision } = await setup({ text: 'protected', size: null, files: [] });
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
  open.mockClear().mockRejectedValue(new HistoryUnavailable());
  fixture.componentRef.setInput('row', { id: 'older' } as Message);
  fixture.detectChanges();
  await vi.advanceTimersByTimeAsync(10);
  revision.update((v) => v + 1);
  open.mockRejectedValue(new Error('Forgot keys'));
  fixture.detectChanges();
  await vi.advanceTimersByTimeAsync(20000);
  expect(open).toHaveBeenCalledTimes(2);
  fixture.destroy();
  await vi.advanceTimersByTimeAsync(60000);
  expect(open).toHaveBeenCalledTimes(2);
});

it('does not present a dead recovery action for an earlier message outside the audience', async () => {
  const { fixture, open, component } = await setup({ text: 'old', files: [], size: null });
  open.mockRejectedValueOnce(new MessageNotShared());
  fixture.componentRef.setInput('row', { id: 'not-mine' } as Message);
  fixture.detectChanges();
  await vi.waitFor(() => expect(component['notShared']()).toBe(true));
  fixture.detectChanges();
  expect(fixture.nativeElement.textContent).toContain('wasn’t shared with you');
  expect(fixture.nativeElement.querySelector('button')).toBeNull();
  open.mockRejectedValueOnce(new Error('needs keys'));
  fixture.componentRef.setInput('row', { id: 'missing-history' } as Message);
  fixture.detectChanges();
  await vi.waitFor(() => expect(component['locked']()).toBe(true));
  fixture.detectChanges();
  const button = (fixture.nativeElement as HTMLElement).querySelector('button');
  expect(button?.textContent).toContain('Unavailable on this device');
  expect(button?.getAttribute('aria-label')).toContain('Open chat backup and key verification');
  expect(button?.title).toBe(button?.getAttribute('aria-label'));
  const showKeys = vi.fn();
  component.keys.subscribe(showKeys);
  button?.click();
  expect(showKeys).toHaveBeenCalledOnce();
});
