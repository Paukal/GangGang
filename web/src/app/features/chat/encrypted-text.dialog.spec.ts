// @vitest-environment node
import { Injector, runInInjectionContext } from '@angular/core';
import { MAT_DIALOG_DATA, MatDialogRef } from '@angular/material/dialog';
import { vi } from 'vitest';
import type { Message } from './chat.data';
import { generateChatCode, importChatCode, encryptText } from './encrypted-text.crypto';
import { EncryptedTextDialog, type EncryptedTextData } from './encrypted-text.dialog';

async function setup() {
  const row = {
    channel_id: crypto.randomUUID(),
    client_id: crypto.randomUUID(),
    sender_id: crypto.randomUUID(),
  };
  const code = await generateChatCode(row.channel_id);
  const key = await importChatCode(row.channel_id, code);
  const body = await encryptText(key, row, 'earlier text');
  const data: EncryptedTextData = {
    name: 'Friends',
    message: { ...row, body } as Message,
    active: () => true,
  };
  const injector = Injector.create({
    providers: [
      { provide: MAT_DIALOG_DATA, useValue: data },
      { provide: MatDialogRef, useValue: { close: vi.fn() } },
    ],
  });
  const dialog = runInInjectionContext(injector, () => new EncryptedTextDialog());
  return { dialog, data, code };
}

it('reads an earlier shared-key message locally and clears the key after opening', async () => {
  const { dialog, code, data } = await setup();
  dialog['changeCode'](await generateChatCode(data.message.channel_id));
  await dialog['submit']();
  expect(dialog['error']()).toContain('Check the key');
  expect(dialog['opened']()).toBe('');
  dialog['changeCode'](code);
  await dialog['submit']();
  expect(dialog['opened']()).toBe('earlier text');
  expect(dialog['code']()).toBe('');
});

it('does not reveal a message after it expires or the account changes', async () => {
  const { dialog, code, data } = await setup();
  dialog['changeCode'](code);
  const pending = dialog['submit']();
  data.active = () => false;
  await pending;
  expect(dialog['opened']()).toBe('');
});
