import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { MAT_DIALOG_DATA, MatDialogRef, MatDialogState } from '@angular/material/dialog';
import { vi } from 'vitest';
import { AuthService } from '../../core/auth.service';
import { NotifyService } from '../../core/notify.service';
import { SUPABASE } from '../../core/supabase';
import { ChatData } from './chat.data';
import { ScheduleDialog } from './schedule.dialog';
import { EncryptedSchedules, type ScheduleData } from './encrypted-schedules.service';
import { SealedChatService } from './sealed-chat.service';

const fixtureData: ScheduleData = {
  channelId: 'room',
  senderId: 'me',
  body: 'Hello @Pat',
  mentions: ['peer', 'absent'],
  status: {
    registered: true,
    unlocked: true,
    expected: 'me',
    fingerprint: 'me',
    peers: [
      { user: 'peer', fingerprint: 'known', changed: false, verified: true },
      { user: 'absent', fingerprint: null, changed: false, verified: false },
    ],
  },
};

function setup(data = fixtureData) {
  const ref = { getState: () => MatDialogState.OPEN, close: vi.fn(), disableClose: false };
  const chat = {
    senderAuthorization: vi.fn().mockResolvedValue('Bearer token'),
    cancelScheduled: vi.fn(),
  };
  const secure = {
    revision: signal(0),
    open: vi.fn().mockResolvedValue({ text: 'Encrypted draft' }),
    encrypt: vi.fn().mockResolvedValue({
      sealed: 'signed.body.encrypted',
      roster: { me: {}, peer: {}, absent: null },
    }),
  };
  const sent = vi.fn().mockResolvedValue({ data: 'saved', error: null });
  const rpc = vi.fn().mockReturnValue({ abortSignal: () => ({ setHeader: sent }) });
  const read = vi.fn().mockResolvedValue({ data: [], error: null });
  const from = {
    select: vi.fn().mockReturnThis(),
    eq: vi.fn().mockReturnThis(),
    in: vi.fn().mockReturnThis(),
    order: vi.fn().mockReturnThis(),
    abortSignal: vi.fn().mockReturnThis(),
    setHeader: read,
  };
  const user = signal({ id: 'me' });
  const notify = { success: vi.fn(), error: vi.fn() };
  TestBed.configureTestingModule({
    providers: [
      { provide: MAT_DIALOG_DATA, useValue: data },
      { provide: MatDialogRef, useValue: ref },
      { provide: SUPABASE, useValue: { rpc, from: () => from } },
      { provide: AuthService, useValue: { user } },
      { provide: ChatData, useValue: chat },
      { provide: SealedChatService, useValue: secure },
      { provide: NotifyService, useValue: notify },
    ],
  });
  return {
    ref,
    chat,
    secure,
    sent,
    rpc,
    read,
    user,
    notify,
    service: TestBed.inject(EncryptedSchedules),
  };
}

function dialogSetup() {
  const fixture = TestBed.createComponent(ScheduleDialog);
  const component = fixture.componentInstance;
  fixture.detectChanges();
  const pick = component['quick'][0];
  component['date'].set(pick.date);
  component['time'].set(pick.time);
  return { component, fixture };
}

it('sends only ciphertext, binds the client ID and limits mention alerts to enrolled peers', async () => {
  const { secure, sent, rpc, ref } = setup();
  const { component } = dialogSetup();
  await component['save']();
  const [op, request] = rpc.mock.calls[0];
  expect(op).toBe('schedule_sealed_message');
  expect(JSON.stringify(request)).not.toContain('Hello');
  expect(request).toMatchObject({
    p_channel_id: 'room',
    p_mentions: ['peer'],
    p_envelope: 'signed.body.encrypted',
  });
  expect(secure.encrypt).toHaveBeenCalledWith(
    { channel_id: 'room', sender_id: 'me', client_id: request.p_client_id, reply_to: null },
    'Hello @Pat',
    [],
    null,
    null,
    fixtureData.status,
    { mentions: ['peer'] },
  );
  expect(sent).toHaveBeenCalledWith('Authorization', 'Bearer token');
  expect(ref.close).toHaveBeenCalledWith(true);
});

it('reuses a saved request after a missing acknowledgement', async () => {
  const { sent, rpc, ref, secure } = setup();
  sent.mockResolvedValueOnce({ error: { code: 'timeout' } });
  const { component } = dialogSetup();
  await component['save']();
  expect(ref.close).not.toHaveBeenCalled();
  await component['save']();
  expect(secure.encrypt).toHaveBeenCalledOnce();
  expect(rpc.mock.calls[0][1]).toEqual(rpc.mock.calls[1][1]);
  expect(ref.close).toHaveBeenCalledWith(true);
});

it('requires confirmation when no other member can read the message', async () => {
  const { rpc } = setup({
    ...fixtureData,
    status: { ...fixtureData.status!, peers: [fixtureData.status!.peers[1]] },
  });
  const { component } = dialogSetup();
  await component['save']();
  expect(rpc).not.toHaveBeenCalled();
  component['confirmed'].set(true);
  await component['save']();
  expect(rpc).toHaveBeenCalledOnce();
});

it('edits the selected schedule without clearing the unrelated composer or sending stale mentions', async () => {
  const { rpc, ref } = setup();
  const { component } = dialogSetup();
  component['edit']({
    id: 'original',
    status: 'pending',
    encrypted: true,
    send_at: component['sendAt']()!,
    text: 'Hello @Pat',
    mentions: ['peer'],
    changed: false,
  });
  component['text'].set('Different message');
  await component['save']();
  expect(rpc.mock.calls[0][1]).toMatchObject({ p_replace_id: 'original', p_mentions: [] });
  expect(ref.close).not.toHaveBeenCalledWith(true);
  expect(component['text']()).toBe('Hello @Pat');
});

it('keeps older schedules and locked messages removable when one key is missing', async () => {
  const { read, secure, service } = setup();
  const row = {
    body: 'Encrypted message',
    sealed_envelope: 'sealed',
    sealed_client_id: 'client',
    id: 'item',
    status: 'failed',
    error: 'P7502',
    mentions: [],
  };
  read.mockResolvedValueOnce({
    data: [row, { ...row, body: 'Earlier draft', sealed_envelope: null, sealed_client_id: null }],
    error: null,
  });
  secure.open.mockRejectedValueOnce(new Error('Restore keys'));
  const list = await service.list(fixtureData);
  expect(list[0]).toMatchObject({ text: null, encrypted: true, changed: true });
  expect(list[1]).toMatchObject({ text: 'Earlier draft', encrypted: false });
  expect(secure.open).toHaveBeenCalledWith(
    'me',
    expect.objectContaining({
      client_id: 'client',
      channel_id: 'room',
      sender_id: 'me',
      kind: 'user',
    }),
  );
});

it('closes on Forget and never submits a request after a key change', async () => {
  const { secure, rpc, ref } = setup();
  const { component, fixture } = dialogSetup();
  secure.encrypt.mockImplementationOnce(async () => {
    secure.revision.set(1);
    return { sealed: 'value', roster: {} };
  });
  await component['save']();
  fixture.detectChanges();
  expect(ref.close).toHaveBeenCalled();
  expect(component['text']()).toBe('');
  expect(rpc).not.toHaveBeenCalled();
});

it('refuses to schedule recovery codes without calling the server', async () => {
  const { rpc } = setup({ ...fixtureData, body: 'ggrestore1.example' });
  const { component } = dialogSetup();
  await component['save']();
  expect(rpc).not.toHaveBeenCalled();
});

it('drops pending schedule text when another account signs in before the list returns', async () => {
  const { read, user, ref } = setup();
  let resolve!: (value: unknown) => void;
  read.mockReturnValueOnce(new Promise((done) => (resolve = done)));
  const { component, fixture } = dialogSetup();
  await vi.waitFor(() => expect(read).toHaveBeenCalledOnce());
  user.set({ id: 'another' });
  fixture.detectChanges();
  resolve({
    data: [{ id: 'one', body: 'private text', sealed_envelope: null, mentions: [] }],
    error: null,
  });
  await vi.waitFor(() => expect(component['loading']()).toBe(false));
  expect(ref.close).toHaveBeenCalled();
  expect(component['list']()).toEqual([]);
  expect(component['text']()).toBe('');
});

it('requires confirmation when only part of the group has ready devices', async () => {
  const { rpc } = setup({
    ...fixtureData,
    status: {
      ...fixtureData.status!,
      peers: [
        fixtureData.status!.peers[0],
        {
          ...fixtureData.status!.peers[1],
          fingerprint: 'known but unavailable',
          needsDevice: true,
        },
      ],
    },
  });
  const { component } = dialogSetup();
  await component['save']();
  expect(rpc).not.toHaveBeenCalled();
  component['confirmed'].set(true);
  await component['save']();
  expect(rpc).toHaveBeenCalledOnce();
});
