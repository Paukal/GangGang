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

it.each(['ended', 'account changed'])(
  'revokes an already open status image when %s',
  async (reason) => {
    const user = signal({ id: 'alice' });
    const row = {
      id: 'status',
      user_id: 'bob',
      until: new Date(Date.now() + 60000).toISOString(),
      photo: { bucket: 'out-photos', path: 'image' },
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
    if (reason === 'ended') byUser.set(new Map());
    else user.set({ id: 'eve' });
    fixture.detectChanges();
    await fixture.whenStable();
    expect(fixture.componentInstance['photoUrl']()).toBeNull();
    expect(revoke).toHaveBeenCalledWith('blob:demo');
    if (reason === 'account changed') expect(close).toHaveBeenCalledOnce();
  },
);
