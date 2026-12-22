// @vitest-environment node
import { Injector, runInInjectionContext } from '@angular/core';
import { MAT_DIALOG_DATA, MatDialogRef } from '@angular/material/dialog';
import { vi } from 'vitest';
import { ChatData, type Message } from './chat.data';
import {
  generateChatCode,
  decryptText,
  importChatCode,
  encryptText,
} from './encrypted-text.crypto';
import { EncryptedTextDialog, type EncryptedTextData } from './encrypted-text.dialog';

class DialogHarness extends EncryptedTextDialog {
  setInput(code: string, text = '') {
    this.changeCode(code);
    this.draft.set(text);
  }
  send() {
    return this.submit();
  }
  result() {
    return this.opened();
  }
  failure() {
    return this.error();
  }
  switchKey() {
    this.switchReadKey();
  }
}

function setup(
  channelId = crypto.randomUUID(),
  session: EncryptedTextData['session'] = { key: null, label: '' },
) {
  const close = vi.fn();
  const send = vi.fn();
  const data: EncryptedTextData = {
    userId: crypto.randomUUID(),
    channelId,
    name: 'Friends',
    active: () => true,
    session,
    timer: 60,
  };
  const injector = Injector.create({
    providers: [
      { provide: MAT_DIALOG_DATA, useValue: data },
      { provide: MatDialogRef, useValue: { close } },
      { provide: ChatData, useValue: { send } },
    ],
  });
  const dialog = runInInjectionContext(injector, () => new DialogHarness());
  return { dialog, data, send, close };
}

describe('encrypted text dialog', () => {
  it('only hands ciphertext to ChatData, preserves the timer and retries the same request', async () => {
    const { dialog, data, send, close } = setup();
    const code = await generateChatCode(data.channelId);
    const text = 'private text for the group';
    dialog.setInput(code, text);
    send.mockRejectedValueOnce(new Error('offline')).mockResolvedValueOnce({ id: 'saved' });
    await dialog.send();
    expect(close).not.toHaveBeenCalled();
    dialog.setInput('', text);
    dialog.setInput(code, text);
    await dialog.send();
    expect(close).toHaveBeenCalledWith({ id: 'saved' });
    expect(send.mock.calls).toHaveLength(2);
    expect(send.mock.calls[0]).toEqual(send.mock.calls[1]);
    const [sender, channel_id, body, client_id, ...args] = send.mock.calls[0];
    expect(sender).toBe(data.userId);
    expect(args).toEqual([[], [], false, null, 60, expect.any(Number)]);
    expect(JSON.stringify(send.mock.calls)).not.toContain(text);
    expect(JSON.stringify(send.mock.calls)).not.toContain(code);
    const key = await importChatCode(channel_id, code);
    expect(await decryptText(key, { channel_id, client_id, body, sender_id: data.userId })).toBe(
      text,
    );
    expect(data.session.key).toBeNull();
  });

  it('does not send on invalid keys or when the account changes while encrypting', async () => {
    const { dialog, data, send } = setup();
    dialog.setInput('bad-code', 'sensitive');
    await dialog.send();
    expect(dialog.failure()).toBeTruthy();
    dialog.setInput(await generateChatCode(data.channelId), 'sensitive');
    const pending = dialog.send();
    data.active = () => false;
    await pending;
    expect(send).not.toHaveBeenCalled();
  });

  it('does not reveal a message that expires while opening or remember its old key for sends', async () => {
    const { dialog, data } = setup();
    const code = await generateChatCode(data.channelId);
    const row = {
      channel_id: data.channelId,
      client_id: crypto.randomUUID(),
      sender_id: crypto.randomUUID(),
    };
    const body = await encryptText(await importChatCode(data.channelId, code), row, 'hello');
    data.message = { ...row, body } as Message;
    dialog.setInput(code);
    const pending = dialog.send();
    data.active = () => false;
    await pending;
    expect(dialog.result()).toBe('');
    data.active = () => true;
    await dialog.send();
    expect(dialog.result()).toBe('hello');
    expect(data.session.key).toBeNull();
  });

  it('lets the reader open an older message without replacing the saved send key', async () => {
    const channelId = crypto.randomUUID();
    const currentCode = await generateChatCode(channelId);
    const currentKey = await importChatCode(channelId, currentCode);
    const { dialog, data, send } = setup(channelId, { key: currentKey, label: 'current' });
    const oldCode = await generateChatCode(data.channelId);
    const oldKey = await importChatCode(data.channelId, oldCode);
    const row = {
      channel_id: data.channelId,
      client_id: crypto.randomUUID(),
      sender_id: crypto.randomUUID(),
    };
    data.message = { ...row, body: await encryptText(oldKey, row, 'older text') } as Message;

    await dialog.send();
    expect(dialog.failure()).toContain('Check the key');
    dialog.switchKey();
    expect(dialog.failure()).toBe('');
    dialog.setInput(oldCode);
    await dialog.send();

    expect(dialog.result()).toBe('older text');
    expect(data.session).toEqual({ key: currentKey, label: 'current' });
    expect(send).not.toHaveBeenCalled();
  });

  it('blocks oversized pastes instead of sending a partial message', async () => {
    const { dialog, data, send } = setup();
    const code = await generateChatCode(data.channelId);
    for (const text of ['a'.repeat(2701), '€'.repeat(901)]) {
      dialog.setInput(code, text);
      await dialog.send();
    }
    expect(send).not.toHaveBeenCalled();
  });

  it('does not republish a timed message after the retry window', async () => {
    const { dialog, data, send } = setup();
    const code = await generateChatCode(data.channelId);
    dialog.setInput(code, 'temporary');
    send.mockRejectedValueOnce(new Error('delivery unknown'));
    const clock = vi.spyOn(Date, 'now').mockReturnValue(1000);
    try {
      await dialog.send();
      clock.mockReturnValue(61000);
      dialog.setInput('', 'temporary');
      dialog.setInput(code, 'temporary');
      await dialog.send();
      expect(send).toHaveBeenCalledTimes(1);
      expect(dialog.failure()).toContain('Retry expired');
    } finally {
      clock.mockRestore();
    }
  });
});
