// @vitest-environment node
import { afterEach, vi } from 'vitest';
import { base64url } from 'jose';
import { createIdentity, fingerprint, restoreIdentity } from './sealed.crypto';
import {
  archiveConsent,
  archivePrivate,
  createHistoryBackup,
  passkeyCode,
  usePasskey,
  UnsupportedPasskey,
} from './history.crypto';

afterEach(() => vi.unstubAllGlobals());

function mockPasskey(enabled: boolean, output?: Uint8Array) {
  class Credential {
    id = 'Y3JlZA';
    constructor(private creation: boolean) {}
    getClientExtensionResults() {
      return {
        prf: this.creation ? { enabled } : { results: output ? { first: output } : undefined },
      };
    }
  }
  const create = vi.fn().mockResolvedValue(new Credential(true));
  const get = vi.fn().mockResolvedValue(new Credential(false));
  vi.stubGlobal('PublicKeyCredential', Credential);
  vi.stubGlobal('isSecureContext', true);
  vi.stubGlobal('navigator', { credentials: { create, get } });
  return { create, get };
}

it('requests user verification and reads PRF from the same credential if create only reports support', async () => {
  const output = crypto.getRandomValues(new Uint8Array(32));
  const { create, get } = mockPasskey(true, output);
  const result = await usePasskey('bob', 'fingerprint');
  expect(result.key).toEqual(output);
  const a = create.mock.calls[0][0].publicKey;
  const b = get.mock.calls[0][0].publicKey;
  expect(a.authenticatorSelection).toEqual({
    residentKey: 'required',
    userVerification: 'required',
  });
  expect(b.userVerification).toBe('required');
  expect(b.allowCredentials[0].id).toEqual(base64url.decode(result.credential));
  expect(a.extensions.prf.eval.first).toEqual(b.extensions.prf.eval.first);
  expect(a.challenge).not.toEqual(b.challenge);
});

it('does not simulate a passkey after unsupported registration, missing output, or cancellation', async () => {
  const { get, create } = mockPasskey(false);
  await expect(usePasskey('bob', 'fp')).rejects.toThrow(UnsupportedPasskey);
  expect(get).not.toHaveBeenCalled();
  await expect(usePasskey('bob', 'fp', 'Y3JlZA')).rejects.toThrow(UnsupportedPasskey);
  create.mockRejectedValueOnce(new DOMException('Canceled', 'NotAllowedError'));
  await expect(usePasskey('bob', 'fp')).rejects.toMatchObject({ name: 'NotAllowedError' });
});

it('authenticates both recovery routes and keeps the independent archive key nonextractable', async () => {
  const user = 'bob';
  const { identity, backup, code } = await createIdentity(user);
  const print = await fingerprint(user, identity.keys);
  const credential = { credential: 'Y3JlZA', key: crypto.getRandomValues(new Uint8Array(32)) };
  const record = await createHistoryBackup(user, identity, code, credential);
  const serialized = JSON.stringify(record);
  for (const secret of [code, identity.rotationSecret, base64url.encode(credential.key)])
    expect(serialized).not.toContain(secret);
  const recovered = await passkeyCode(user, print, record, credential);
  expect(recovered).toBe(code);
  const restored = await restoreIdentity(user, identity.keys, backup, recovered);
  const archive = await archivePrivate(user, restored.keys, record, code);
  expect(archive.extractable).toBe(false);
  const publicKey = await archiveConsent(user, restored.keys, record.consent);
  expect(publicKey).not.toEqual(restored.keys.enc);
  await expect(
    passkeyCode(user, print, record, { ...credential, key: new Uint8Array(32) }),
  ).rejects.toThrow();
  await expect(
    passkeyCode(user, print, record, { ...credential, credential: 'different' }),
  ).rejects.toThrow();
  await expect(passkeyCode('other', print, record, credential)).rejects.toThrow();
  await expect(archivePrivate(user, restored.keys, record, 'wrong')).rejects.toThrow();
  await expect(archiveConsent('other', restored.keys, record.consent)).rejects.toThrow();
});
