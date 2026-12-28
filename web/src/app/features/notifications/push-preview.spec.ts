// @vitest-environment node
import { describe, expect, it, vi } from 'vitest';
import { closeOtherPreviews, showPreviewText } from '../../core/preview-settings';
import { createIdentity, sealMessage } from '../chat/sealed.crypto';
import { previewBody, readPreview } from './push-preview';

const request = { user: 'alice', message: 'one', token: 'preview' };
async function fixture(text = 'Hey\nthere', version = 0) {
  const { identity: a } = await createIdentity('alice');
  const { identity: b } = await createIdentity('bob');
  const binding = { client_id: 'out', channel_id: 'general', sender_id: 'bob', reply_to: null };
  const sealed = await sealMessage(b, { alice: a.keys, bob: b.keys }, binding, {
    text,
    ...(version && { version }),
  });
  const state = {
    enabled: true,
    session: { user: 'alice', expires: Date.now() + 60_000 },
    own: { value: a, print: 'mine' },
    peer: { value: b.keys, print: 'theirs' },
    generation: 1,
  };
  const row = { ...binding, id: 'one', sealed, version };
  return {
    state,
    row,
    read: vi.fn().mockResolvedValue(state),
    get: vi.fn().mockResolvedValue(row),
  };
}

describe('encrypted push previews', () => {
  it('defaults to visible only for a missing preference or an explicit opt-in', () => {
    expect(showPreviewText(undefined)).toBe(true);
    expect(showPreviewText(true)).toBe(true);
    for (const value of [false, null, 0, 'true', {}]) expect(showPreviewText(value)).toBe(false);
  });
  it('only displays text after local signature and recipient verification', async () => {
    const { read, get } = await fixture();
    expect(await readPreview(request, read, get)).toBe('Hey there');
    expect(get).toHaveBeenCalledWith(request.token);
    expect(read).toHaveBeenLastCalledWith('alice', 'bob');
  });
  it('does not request ciphertext when disabled, signed out, expired or on another account', async () => {
    const { read, get, state } = await fixture();
    for (const change of [
      { enabled: false },
      { session: undefined },
      { session: { user: 'alice', expires: 0 } },
      { session: { user: 'bob', expires: Date.now() + 60_000 } },
    ]) {
      read.mockResolvedValueOnce({ ...state, ...change });
      expect(await readPreview(request, read, get)).toBeNull();
    }
    expect(get).not.toHaveBeenCalled();
  });
  it('checks message ID, reply, channel, sender, and signed edit version', async () => {
    const { row, read, get } = await fixture('edited', 2);
    expect(await readPreview(request, read, get)).toBe('edited');
    for (const change of [
      { id: 'different' },
      { reply_to: 'different' },
      { channel_id: 'other' },
      { sender_id: 'other' },
      { version: 1 },
    ]) {
      get.mockResolvedValueOnce({ ...row, ...change });
      expect(await readPreview(request, read, get)).toBeNull();
    }
  });
  it('drops the text when keys, settings or the account change while opening', async () => {
    const { read, get, state } = await fixture();
    for (const change of [
      { generation: 2 },
      { own: undefined },
      { peer: undefined },
      { session: undefined },
      { enabled: false },
    ]) {
      read
        .mockResolvedValueOnce(state)
        .mockResolvedValueOnce(state)
        .mockResolvedValueOnce({ ...state, ...change });
      expect(await readPreview(request, read, get)).toBeNull();
    }
  });
  it('keeps generic text on network failure, missing peer key or sensitive pasted code', async () => {
    const { read, get, state } = await fixture('ggrestore1.do-not-show');
    expect(await readPreview(request, read, get)).toBeNull();
    get.mockRejectedValueOnce(new Error('offline'));
    expect(await readPreview(request, read, get)).toBeNull();
    read.mockResolvedValue({ ...state, peer: undefined });
    expect(await readPreview(request, read, get)).toBeNull();
  });
});

it('renders a locally decrypted preview over the private chat fallback', async () => {
  const { read, get } = await fixture('Meet at five');
  const snippet = await readPreview(request, read, get);
  expect(snippet && previewBody('Open the private chat to view the message.', snippet)).toBe(
    'Meet at five',
  );
});

it('keeps prior unread lines and the final sender label in a group', () => {
  const earlier = 'Tom: Encrypted message\nSam: A photo\n';
  expect(previewBody(earlier + 'Alex: Encrypted message', 'See you')).toBe(
    earlier + 'Alex: See you',
  );
  expect(previewBody('Encrypted message\nEncrypted message', 'Hello')).toBe(
    'Encrypted message\nHello',
  );
  expect(previewBody('Encrypted message', 'Hello')).toBe('Hello');
});
it('leaves a truncated or unrecognized final line generic', () => {
  expect(previewBody('Sam: Encrypted message\nAlex: Encryp', 'Hi')).toBeNull();
  expect(previewBody('Sam: Encrypted message'.padStart(650, 'x'), 'Hi')).toBeNull();
  expect(previewBody('Photo attachment', 'Hi')).toBeNull();
});

it('removes displayed previews on account change, sign-out, Forget and opt-out without clearing generic alerts', async () => {
  const alice = { data: { previewOwner: 'alice' }, close: vi.fn() };
  const bob = { data: { previewOwner: 'bob' }, close: vi.fn() };
  const generic = { data: {}, close: vi.fn() };
  vi.stubGlobal('navigator', {
    serviceWorker: {
      getRegistration: async () => ({ getNotifications: async () => [alice, bob, generic] }),
    },
  });
  try {
    await closeOtherPreviews('alice');
    expect(alice.close).not.toHaveBeenCalled();
    expect(bob.close).toHaveBeenCalledOnce();
    await closeOtherPreviews();
    expect(alice.close).toHaveBeenCalledOnce();
    expect(generic.close).not.toHaveBeenCalled();
  } finally {
    vi.unstubAllGlobals();
  }
});
