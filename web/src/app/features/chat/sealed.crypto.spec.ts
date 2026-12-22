// @vitest-environment node
import {
  CompactSign,
  CompactEncrypt,
  GeneralEncrypt,
  base64url,
  compactDecrypt,
  compactVerify,
  decodeProtectedHeader,
  type GeneralJWE,
} from 'jose';
import {
  createIdentity,
  fingerprint,
  openFile,
  openMessage,
  restoreIdentity,
  rotationHash,
  sealFile,
  sealMessage,
  type Binding,
  type Identity,
} from './sealed.crypto';

const alice = crypto.randomUUID();
const bob = crypto.randomUUID();
const charlie = crypto.randomUUID();
const binding: Binding = {
  channel_id: crypto.randomUUID(),
  client_id: crypto.randomUUID(),
  sender_id: alice,
  reply_to: null,
};
const content = { text: 'Šeštadienį 18:30 🥳\n<no markup>' };

function damage(token: string): string {
  const index = token.lastIndexOf('.') + 1;
  const replacement = token[index] === 'A' ? 'B' : 'A';
  return token.slice(0, index) + replacement + token.slice(index + 1);
}

describe('sealed chat', () => {
  let sender: Identity;
  let recipient: Identity;
  let outsider: Identity;
  let backup: string;
  let code: string;

  beforeAll(async () => {
    const [senderSetup, recipientSetup, outsiderSetup] = await Promise.all([
      createIdentity(alice),
      createIdentity(bob),
      createIdentity(charlie),
    ]);
    ({ identity: sender, backup, code } = senderSetup);
    recipient = recipientSetup.identity;
    outsider = outsiderSetup.identity;
  });

  it('encrypts to every listed recipient for both single- and multi-recipient envelopes', async () => {
    const replied = { ...binding, reply_to: crypto.randomUUID() };
    const { keys } = sender;
    const roster = { [alice]: keys, [bob]: recipient.keys };
    const envelope = await sealMessage(sender, roster, replied, content);
    expect(envelope).not.toContain(content.text);
    expect(envelope).not.toBe(await sealMessage(sender, roster, replied, content));
    expect(decodeProtectedHeader(envelope).alg).toBe('ES256');

    const { payload } = await compactVerify(envelope, keys.sig);
    const jwe: GeneralJWE = JSON.parse(new TextDecoder().decode(payload));
    expect(jwe.recipients.map(({ header }) => header?.kid)).toEqual([alice, bob]);

    await expect(openMessage(sender, alice, keys, replied, envelope)).resolves.toEqual(content);
    await expect(openMessage(recipient, bob, keys, replied, envelope)).resolves.toEqual(content);
    const single = await sealMessage(sender, { [bob]: recipient.keys }, binding, content);
    await expect(openMessage(recipient, bob, keys, binding, single)).resolves.toEqual(content);
    await expect(openMessage(sender, alice, keys, binding, single)).rejects.toThrow();
  });

  it('rejects incorrect recipients, author keys, and every changed row field', async () => {
    const roster = { [alice]: sender.keys, [bob]: recipient.keys };
    const envelope = await sealMessage(sender, roster, binding, content);
    await expect(openMessage(outsider, charlie, sender.keys, binding, envelope)).rejects.toThrow();
    await expect(openMessage(outsider, bob, sender.keys, binding, envelope)).rejects.toThrow();
    await expect(openMessage(recipient, charlie, sender.keys, binding, envelope)).rejects.toThrow();
    await expect(openMessage(recipient, bob, outsider.keys, binding, envelope)).rejects.toThrow();
    await expect(
      openMessage(recipient, bob, sender.keys, binding, damage(envelope)),
    ).rejects.toThrow();
    for (const field of Object.keys(binding)) {
      await expect(
        openMessage(
          recipient,
          bob,
          sender.keys,
          { ...binding, [field]: crypto.randomUUID() },
          envelope,
        ),
      ).rejects.toThrow();
    }
    await expect(sealMessage(sender, {}, binding, content)).rejects.toThrow();
  });

  it('rejects a modified recipient header even if the corresponding private key is supplied', async () => {
    const envelope = await sealMessage(sender, { [bob]: recipient.keys }, binding, content);
    const [header, payload, signature] = envelope.split('.');
    const jwe: GeneralJWE = JSON.parse(new TextDecoder().decode(base64url.decode(payload)));
    jwe.recipients[0].header!.kid = charlie;
    const changed = [header, base64url.encode(JSON.stringify(jwe)), signature].join('.');
    await expect(openMessage(recipient, charlie, sender.keys, binding, changed)).rejects.toThrow();
  });

  it('rejects a valid signature over a different key wrapping algorithm', async () => {
    const roster = { [bob]: recipient.keys };
    const original = await sealMessage(sender, roster, binding, content);
    const { typ } = decodeProtectedHeader(original);
    const encoder = new TextEncoder();
    const jwe = await new GeneralEncrypt(encoder.encode(JSON.stringify(content)))
      .setProtectedHeader({ alg: 'ECDH-ES+A128KW', enc: 'A256GCM', typ, ...binding })
      .addRecipient(recipient.keys.enc)
      .setUnprotectedHeader({ kid: bob })
      .encrypt();
    const signed = await new CompactSign(encoder.encode(JSON.stringify(jwe)))
      .setProtectedHeader({ alg: 'ES256', typ })
      .sign(sender.sigPrivate);
    await expect(openMessage(recipient, bob, sender.keys, binding, signed)).rejects.toThrow();
  });

  it('restores both identities with nonextractable keys that survive structured cloning', async () => {
    expect(code).toMatch(/^ggrestore1\.[A-Za-z0-9_-]{43}$/);
    expect(decodeProtectedHeader(backup)).toMatchObject({ alg: 'dir', enc: 'A256GCM' });
    expect(backup).not.toContain(code.split('.')[1]);
    expect(Object.keys(sender.keys.enc)).toEqual(['kty', 'crv', 'x', 'y']);
    expect(sender.keys.enc).not.toEqual(sender.keys.sig);
    const restored = structuredClone(
      await restoreIdentity(alice, sender.keys, backup, ` ${code}\n`),
    );
    expect(restored.keys).toEqual(sender.keys);
    expect(restored.rotationSecret).toBe(sender.rotationSecret);
    expect(restored.rotationSecret).not.toBe(code.split('.')[1]);
    expect(JSON.stringify(sender.keys)).not.toContain(sender.rotationSecret);
    expect(JSON.stringify(decodeProtectedHeader(backup))).not.toContain(sender.rotationSecret);
    for (const { encPrivate, sigPrivate } of [sender, restored]) {
      expect(encPrivate.extractable).toBe(false);
      expect(sigPrivate.extractable).toBe(false);
      await expect(crypto.subtle.exportKey('jwk', encPrivate)).rejects.toThrow();
      await expect(crypto.subtle.exportKey('jwk', sigPrivate)).rejects.toThrow();
    }

    const old = await sealMessage(sender, { [alice]: sender.keys }, binding, content);
    const next = await sealMessage(restored, { [alice]: sender.keys }, binding, content);
    await expect(openMessage(restored, alice, sender.keys, binding, old)).resolves.toEqual(content);
    await expect(openMessage(sender, alice, sender.keys, binding, next)).resolves.toEqual(content);
  });

  it('requires a valid rotation secret inside the authenticated backup', async () => {
    const recoveryKey = base64url.decode(code.split('.')[1]);
    const { plaintext, protectedHeader } = await compactDecrypt(backup, recoveryKey);
    const saved = JSON.parse(new TextDecoder().decode(plaintext));
    for (const rotationSecret of [undefined, 'short', 'A'.repeat(42) + 'B']) {
      const invalid = await new CompactEncrypt(
        new TextEncoder().encode(JSON.stringify({ ...saved, rotationSecret })),
      )
        .setProtectedHeader(protectedHeader)
        .encrypt(recoveryKey);
      await expect(restoreIdentity(alice, sender.keys, invalid, code)).rejects.toThrow();
    }
  });

  it('produces the same rotation verifier as the database digests from UTF-8 text', async () => {
    expect(await rotationHash('A'.repeat(43))).toBe(
      '0f007385b6f9d4b7eeb2748605afe1a984a0a3bfa3f014d09e2a784ce9e5cd1a',
    );
    expect(await rotationHash(sender.rotationSecret)).not.toBe(
      await rotationHash(recipient.rotationSecret),
    );
  });

  it('rejects incorrect recovery codes, accounts, backup integrity, and either changed public key', async () => {
    const other = await createIdentity(alice);
    await expect(restoreIdentity(alice, sender.keys, backup, other.code)).rejects.toThrow();
    await expect(restoreIdentity(alice, sender.keys, backup, 'password')).rejects.toThrow();
    await expect(restoreIdentity(bob, sender.keys, backup, code)).rejects.toThrow();
    await expect(restoreIdentity(alice, sender.keys, damage(backup), code)).rejects.toThrow();
    for (const changed of [
      { enc: recipient.keys.enc, sig: sender.keys.sig },
      { enc: sender.keys.enc, sig: recipient.keys.sig },
    ]) {
      await expect(restoreIdentity(alice, changed, backup, code)).rejects.toThrow();
    }
  });

  it('fingerprints the account and both key roles with all 32 digest bytes', async () => {
    const { enc, sig } = sender.keys;
    const original = await fingerprint(alice, sender.keys);
    const reordered = { sig, enc: { y: enc.y, x: enc.x, crv: enc.crv, kty: enc.kty } };
    expect(base64url.decode(original)).toHaveLength(32);
    expect(await fingerprint(alice, reordered)).toBe(original);
    expect(await fingerprint(bob, sender.keys)).not.toBe(original);
    expect(await fingerprint(alice, { enc: sig, sig: enc })).not.toBe(original);
  });
});

describe('sealed attachments', () => {
  it('recovers binary data and authenticates the exact storage path with a fresh file key', async () => {
    const path = `${alice}/${binding.client_id}/attachment`;
    const data = new Uint8Array([0, 0xff, 0x80, 0, 0x42]);
    const source = new Blob([data], { type: 'image/png' });
    const sealed = await sealFile(source, path);
    const another = await sealFile(source, path);
    expect(sealed.blob.type).toBe('application/octet-stream');
    expect(another.key).not.toBe(sealed.key);
    expect(await sealed.blob.text()).not.toBe(await another.blob.text());

    const opened = await openFile(sealed.blob, path, sealed.key, source.type);
    expect(opened.type).toBe(source.type);
    expect(new Uint8Array(await opened.arrayBuffer())).toEqual(data);
    await expect(openFile(sealed.blob, path + '2', sealed.key, source.type)).rejects.toThrow();
    await expect(openFile(sealed.blob, path, another.key, source.type)).rejects.toThrow();
    const damaged = new Blob([damage(await sealed.blob.text())]);
    await expect(openFile(damaged, path, sealed.key, source.type)).rejects.toThrow();
  });
});
