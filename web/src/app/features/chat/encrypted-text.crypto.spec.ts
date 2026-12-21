// @vitest-environment node
import {
  generateChatCode,
  importChatCode,
  encryptText,
  decryptText,
  MAX_BYTES,
} from './encrypted-text.crypto';
import { containsChatKey, isEncryptedText } from './encrypted-text';

describe('encrypted text', () => {
  const row = {
    channel_id: crypto.randomUUID(),
    sender_id: crypto.randomUUID(),
    client_id: crypto.randomUUID(),
  };
  const secret = 'Šeštadienį 18:30 🥳\n<no markup>';
  it('round-trips between independent imports with a fresh IV for each send', async () => {
    const code = await generateChatCode(row.channel_id);
    expect(containsChatKey('here ' + code)).toBe(true);
    const sender = await importChatCode(row.channel_id, code);
    const reader = await importChatCode(row.channel_id, ' ' + code + '\n');
    expect(reader.extractable).toBe(false);
    const body = await encryptText(sender, row, secret);
    expect(isEncryptedText(body)).toBe(true);
    expect(body).not.toContain(secret);
    expect(body).not.toContain(code.split('.')[1]);
    expect(body).not.toBe(await encryptText(sender, row, secret));
    expect(await decryptText(reader, { ...row, body })).toBe(secret);
  });

  it('keeps literal prefix references readable and blocks a key even without a checksum', () => {
    expect(isEncryptedText('ggenc1. is ordinary text')).toBe(false);
    expect(containsChatKey('ggkey1. is ordinary text')).toBe(false);
    expect(containsChatKey('ggkey1.' + 'a'.repeat(43))).toBe(true);
  });

  it('rejects passwords, paste errors, and codes for a different chat', async () => {
    const code = await generateChatCode(row.channel_id);
    await expect(importChatCode(row.channel_id, 'password')).rejects.toThrow();
    await expect(importChatCode(row.channel_id, code.slice(0, -1) + '!')).rejects.toThrow();
    await expect(importChatCode(crypto.randomUUID(), code)).rejects.toThrow();
  });

  it('never displays modified, misattributed or unverified content', async () => {
    const key = await importChatCode(row.channel_id, await generateChatCode(row.channel_id));
    const other = await importChatCode(row.channel_id, await generateChatCode(row.channel_id));
    const body = await encryptText(key, row, secret);
    await expect(decryptText(other, { ...row, body })).rejects.toThrow();
    for (const field of Object.keys(row)) {
      await expect(
        decryptText(key, { ...row, body, [field]: crypto.randomUUID() }),
      ).rejects.toThrow();
    }
    const parts = body.split('.');
    parts[4] = (parts[4][0] === 'A' ? 'B' : 'A') + parts[4].slice(1);
    for (const invalid of [secret, 'ggenc1.' + secret, body.slice(0, -5), parts.join('.')]) {
      await expect(decryptText(key, { ...row, body: invalid })).rejects.toThrow();
    }
  });

  it('respects the database size limit including multibyte text', async () => {
    const key = await importChatCode(row.channel_id, await generateChatCode(row.channel_id));
    const full = '€'.repeat(MAX_BYTES / 3);
    expect((await encryptText(key, row, full)).length).toBeLessThanOrEqual(4000);
    for (const text of [' ', full + 'x'])
      await expect(encryptText(key, row, text)).rejects.toThrow();
  });
});
