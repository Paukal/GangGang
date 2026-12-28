import {
  CompactEncrypt,
  CompactSign,
  GeneralEncrypt,
  base64url,
  compactDecrypt,
  compactVerify,
  exportJWK,
  generalDecrypt,
  generateKeyPair,
  importJWK,
  type GeneralJWE,
  type JWK,
} from 'jose';

type PublicKey = { kty: 'EC'; crv: 'P-256'; x: string; y: string };

export type PublicKeys = { enc: PublicKey; sig: PublicKey };
export type Roster = Record<string, PublicKeys>;

export interface Identity {
  keys: PublicKeys;
  encPrivate: CryptoKey;
  sigPrivate: CryptoKey;
  rotationSecret: string;
  archivePrivate?: CryptoKey;
}

export interface Binding {
  channel_id: string;
  client_id: string;
  sender_id: string;
  reply_to: string | null;
}

const RECOVERY_PREFIX = 'ggrestore1.';
const BACKUP_TYPE = 'ganggang-identity-backup-v2';
const FINGERPRINT_TYPE = 'ganggang-identity-fingerprint-v1';
const MESSAGE_TYPE = 'ganggang-sealed-message-v1';
const FILE_TYPE = 'ganggang-sealed-file-v1';
const WRAP = 'ECDH-ES+A256KW';
const SIGN = 'ES256';
const CONTENT = 'A256GCM';
const DIRECT = 'dir';
const verifyOptions = { algorithms: [SIGN] };
const wrappedOptions = {
  keyManagementAlgorithms: [WRAP],
  contentEncryptionAlgorithms: [CONTENT],
  maxDecompressedLength: 0,
};
const directOptions = { ...wrappedOptions, keyManagementAlgorithms: [DIRECT] };
const encoder = new TextEncoder();
const decoder = new TextDecoder('utf-8', { fatal: true });

function keyBytes(value: string): Uint8Array {
  if (!/^[A-Za-z0-9_-]{43}$/.test(value)) throw new Error('Invalid 256-bit key data');
  const bytes = base64url.decode(value);
  if (base64url.encode(bytes) !== value) throw new Error('Invalid 256-bit key data');
  return bytes;
}

function publicKey({ kty, crv, x, y }: JWK): PublicKey {
  if (kty !== 'EC' || crv !== 'P-256' || typeof x !== 'string' || typeof y !== 'string') {
    throw new Error('Invalid P-256 public key');
  }
  keyBytes(x);
  keyBytes(y);
  return { kty: 'EC', crv: 'P-256', x, y };
}

export async function createIdentity(
  user: string,
): Promise<{ identity: Identity; backup: string; code: string }> {
  const options = { crv: 'P-256', extractable: true };
  const [encPair, sigPair] = await Promise.all([
    generateKeyPair(WRAP, options),
    generateKeyPair(SIGN, options),
  ]);
  const [encJwk, sigJwk] = await Promise.all([
    exportJWK(encPair.privateKey),
    exportJWK(sigPair.privateKey),
  ]);
  const keys = { enc: publicKey(encJwk), sig: publicKey(sigJwk) };
  const [encPrivate, sigPrivate] = await Promise.all([
    importJWK({ ...keys.enc, d: encJwk.d }, WRAP, { extractable: false }),
    importJWK({ ...keys.sig, d: sigJwk.d }, SIGN, { extractable: false }),
  ]);

  const recoveryKey = crypto.getRandomValues(new Uint8Array(32));
  const code = RECOVERY_PREFIX + base64url.encode(recoveryKey);
  const rotationSecret = base64url.encode(crypto.getRandomValues(new Uint8Array(32)));
  const backup = await new CompactEncrypt(
    encoder.encode(JSON.stringify({ enc: encJwk.d, sig: sigJwk.d, rotationSecret })),
  )
    .setProtectedHeader({ alg: DIRECT, enc: CONTENT, typ: BACKUP_TYPE, sub: user })
    .encrypt(recoveryKey);
  return { identity: { keys, encPrivate, sigPrivate, rotationSecret }, backup, code };
}

export async function restoreIdentity(
  user: string,
  keys: PublicKeys,
  backup: string,
  code: string,
): Promise<Identity> {
  const recoveryCode = code.trim();
  if (!recoveryCode.startsWith(RECOVERY_PREFIX)) throw new Error('Invalid recovery code');
  const recoveryKey = keyBytes(recoveryCode.slice(RECOVERY_PREFIX.length));
  const { plaintext, protectedHeader: header } = await compactDecrypt(
    backup,
    recoveryKey,
    directOptions,
  );
  if (header.typ !== BACKUP_TYPE || header['sub'] !== user)
    throw new Error('Invalid backup context');

  const { enc, sig, rotationSecret } = JSON.parse(decoder.decode(plaintext)) as {
    enc: unknown;
    sig: unknown;
    rotationSecret: unknown;
  };
  const normalizedKeys = { enc: publicKey(keys.enc), sig: publicKey(keys.sig) };
  if (typeof enc !== 'string' || typeof sig !== 'string' || typeof rotationSecret !== 'string')
    throw new Error('Invalid backup key data');
  keyBytes(enc);
  keyBytes(sig);
  keyBytes(rotationSecret);
  const [encPrivate, sigPrivate] = await Promise.all([
    importJWK({ ...normalizedKeys.enc, d: enc }, WRAP, { extractable: false }),
    importJWK({ ...normalizedKeys.sig, d: sig }, SIGN, { extractable: false }),
  ]);

  // Verify that the imported keys work with the account's published public keys.
  const check = encoder.encode(BACKUP_TYPE);
  const [wrapped, signed] = await Promise.all([
    new CompactEncrypt(check)
      .setProtectedHeader({ alg: WRAP, enc: CONTENT })
      .encrypt(normalizedKeys.enc),
    new CompactSign(check).setProtectedHeader({ alg: SIGN, typ: BACKUP_TYPE }).sign(sigPrivate),
  ]);
  await Promise.all([
    compactDecrypt(wrapped, encPrivate, wrappedOptions),
    compactVerify(signed, normalizedKeys.sig, verifyOptions),
  ]);
  return { keys: normalizedKeys, encPrivate, sigPrivate, rotationSecret };
}

/** Matches chat_key_set's SHA-256 digest of the base64url text. */
export async function rotationHash(secret: string): Promise<string> {
  keyBytes(secret);
  const hash = new Uint8Array(await crypto.subtle.digest('SHA-256', encoder.encode(secret)));
  return Array.from(hash, (byte) => byte.toString(16).padStart(2, '0')).join('');
}

export async function fingerprint(user: string, keys: PublicKeys): Promise<string> {
  const material = JSON.stringify([
    FINGERPRINT_TYPE,
    user,
    publicKey(keys.enc),
    publicKey(keys.sig),
  ]);
  const hash = await crypto.subtle.digest('SHA-256', encoder.encode(material));
  return base64url.encode(new Uint8Array(hash));
}

// A first-use recovery code stays encrypted for this device's chat identity until
// the member saves it. It is never a chat message or part of the server backup.
const RECOVERY_TYPE = 'ganggang-local-recovery-v1';
export async function protectRecovery(user: string, keys: PublicKeys, code: string) {
  return new CompactEncrypt(encoder.encode(code))
    .setProtectedHeader({ alg: WRAP, enc: CONTENT, typ: RECOVERY_TYPE, sub: user })
    .encrypt(publicKey(keys.enc));
}

export async function readRecovery(user: string, identity: Identity, wrapped: string) {
  const { plaintext, protectedHeader: header } = await compactDecrypt(
    wrapped,
    identity.encPrivate,
    wrappedOptions,
  );
  if (header.typ !== RECOVERY_TYPE || header['sub'] !== user)
    throw new Error('Invalid recovery context');
  const code = decoder.decode(plaintext);
  if (!code.startsWith(RECOVERY_PREFIX)) throw new Error('Invalid recovery code');
  keyBytes(code.slice(RECOVERY_PREFIX.length));
  return code;
}

export async function sealMessage(
  identity: Identity,
  roster: Roster,
  binding: Binding,
  content: unknown,
): Promise<string> {
  const payload = JSON.stringify(content);
  if (payload === undefined) throw new Error('Message content must be JSON');
  const { channel_id, client_id, sender_id, reply_to } = binding;
  const encrypt = new GeneralEncrypt(encoder.encode(payload)).setProtectedHeader({
    alg: WRAP,
    enc: CONTENT,
    typ: MESSAGE_TYPE,
    channel_id,
    client_id,
    sender_id,
    reply_to,
  });
  for (const [user, keys] of Object.entries(roster)) {
    encrypt.addRecipient(publicKey(keys.enc)).setUnprotectedHeader({ kid: user });
  }
  const jwe = await encrypt.encrypt();
  return new CompactSign(encoder.encode(JSON.stringify(jwe)))
    .setProtectedHeader({ alg: SIGN, typ: MESSAGE_TYPE })
    .sign(identity.sigPrivate);
}

export async function openMessage(
  identity: Identity,
  user: string,
  sender: Pick<PublicKeys, 'sig'>,
  binding: Binding,
  envelope: string,
): Promise<unknown> {
  const { payload, protectedHeader } = await compactVerify(
    envelope,
    publicKey(sender.sig),
    verifyOptions,
  );
  if (protectedHeader.typ !== MESSAGE_TYPE || protectedHeader.b64 !== undefined) {
    throw new Error('Invalid message signature type');
  }
  const jwe: GeneralJWE = JSON.parse(decoder.decode(payload));
  if (!Array.isArray(jwe?.recipients)) throw new Error('Invalid message recipients');
  // The outer signature authenticates the recipient headers as well as the ciphertext.
  const recipients = jwe.recipients.filter((recipient) => recipient?.header?.kid === user);
  if (recipients.length !== 1) throw new Error('Invalid message recipient');
  const { plaintext, protectedHeader: header } = await generalDecrypt(
    { ...jwe, recipients },
    identity.encPrivate,
    wrappedOptions,
  );
  if (
    header?.typ !== MESSAGE_TYPE ||
    header.alg !== WRAP ||
    header.enc !== CONTENT ||
    header['channel_id'] !== binding.channel_id ||
    header['client_id'] !== binding.client_id ||
    header['sender_id'] !== binding.sender_id ||
    header['reply_to'] !== binding.reply_to
  ) {
    throw new Error('Invalid message context');
  }
  return JSON.parse(decoder.decode(plaintext));
}

export async function sealFile(blob: Blob, path: string): Promise<{ blob: Blob; key: string }> {
  const key = crypto.getRandomValues(new Uint8Array(32));
  const jwe = await new CompactEncrypt(new Uint8Array(await blob.arrayBuffer()))
    .setProtectedHeader({ alg: DIRECT, enc: CONTENT, typ: FILE_TYPE, path })
    .encrypt(key);
  return {
    blob: new Blob([jwe], { type: 'application/octet-stream' }),
    key: base64url.encode(key),
  };
}

export async function openFile(blob: Blob, path: string, key: string, mime: string): Promise<Blob> {
  const { plaintext, protectedHeader: header } = await compactDecrypt(
    await blob.text(),
    keyBytes(key),
    directOptions,
  );
  if (header.typ !== FILE_TYPE || header['path'] !== path) throw new Error('Invalid file context');
  return new Blob([new Uint8Array(plaintext)], { type: mime });
}
