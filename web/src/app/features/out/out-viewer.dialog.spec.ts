import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { MAT_DIALOG_DATA, MatDialogRef } from '@angular/material/dialog';
import { afterEach, vi } from 'vitest';
import { AuthService } from '../../core/auth.service';
import { NotifyService } from '../../core/notify.service';
import { ChatData } from '../chat/chat.data';
import { OutService } from './out.service';
import { OutViewerDialog } from './out-viewer.dialog';

afterEach(() => vi.restoreAllMocks());

async function setup() {
  const user = signal({ id: 'alice' });
  const row = {
    id: 'status',
    user_id: 'bob',
    until: new Date(Date.now() + 60000).toISOString(),
    photo: { bucket: 'out-photos', path: 'image' },
    responses: [] as { user_id: string; answer: string }[],
  };
  const byUser = signal(new Map([['bob', row]]));
  const close = vi.fn();
  const statusPhoto = vi.fn().mockResolvedValue(new Blob(['demo']));
  vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:demo');
  const revoke = vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => {});
  TestBed.configureTestingModule({
    providers: [
      { provide: MAT_DIALOG_DATA, useValue: { statuses: [row], index: 0 } },
      { provide: MatDialogRef, useValue: { close } },
      {
        provide: OutService,
        useValue: { active: () => [...byUser().values()], byUser, statusPhoto },
      },
      { provide: AuthService, useValue: { user } },
      { provide: NotifyService, useValue: {} },
      { provide: ChatData, useValue: {} },
    ],
  }).overrideComponent(OutViewerDialog, { set: { template: '', imports: [] } });
  const fixture = TestBed.createComponent(OutViewerDialog);
  fixture.detectChanges();
  await fixture.whenStable();
  expect(fixture.componentInstance['photoUrl']()).toBe('blob:demo');
  return { fixture, user, row, byUser, statusPhoto, close, revoke };
}

it('keeps the open status photo when responses change', async () => {
  const { fixture, row, byUser, statusPhoto, revoke } = await setup();
  const responses = [{ user_id: 'alice', answer: 'coming' }];
  byUser.set(new Map([['bob', { ...row, responses }]]));
  fixture.detectChanges();
  await fixture.whenStable();
  expect(fixture.componentInstance['status']()?.responses).toEqual(responses);
  expect(fixture.componentInstance['photoUrl']()).toBe('blob:demo');
  expect(statusPhoto).toHaveBeenCalledOnce();
  expect(revoke).not.toHaveBeenCalled();
});

it.each(['ended', 'account changed'])(
  'revokes an already open status image when %s',
  async (reason) => {
    const { fixture, user, byUser, close, revoke } = await setup();
    if (reason === 'ended') byUser.set(new Map());
    else user.set({ id: 'eve' });
    fixture.detectChanges();
    await fixture.whenStable();
    expect(fixture.componentInstance['photoUrl']()).toBeNull();
    expect(revoke).toHaveBeenCalledWith('blob:demo');
    if (reason === 'account changed') expect(close).toHaveBeenCalledOnce();
  },
);
