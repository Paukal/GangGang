import {
  CompactEncrypt,
  CompactSign,
  base64url,
  compactDecrypt,
  compactVerify,
  exportJWK,
  generateKeyPair,
  importJWK,
} from 'jose';
import { fingerprint, type Identity, type PublicKeys } from './sealed.crypto';

const encoder = new TextEncoder();
const decoder = new TextDecoder('utf-8', { fatal: true });
const enc = 'A256GCM';
const wrap = 'ECDH-ES+A256KW';
const consentType = 'ganggang-history-consent-v1';
const archiveType = 'ganggang-archive-key-v1';
const credentialType = 'ganggang-passkey-v1';
const entryType = 'ganggang-history-entry-v1';
const encrypted = { contentEncryptionAlgorithms: [enc], maxDecompressedLength: 0 };
const direct = { ...encrypted, keyManagementAlgorithms: ['dir'] };
const wrapped = { ...encrypted, keyManagementAlgorithms: [wrap] };

export type ArchiveKey = PublicKeys['enc'];
export interface HistoryBackup {
  version: 1;
  credential: string;
  wrapped: string;
  recovery: string;
  consent: string;
}
export interface PasskeyResult {
  credential: string;
  key: Uint8Array;
}
export class UnsupportedPasskey extends Error {}

export function passkeySupported() {
  return (
    globalThis.isSecureContext &&
    typeof PublicKeyCredential !== 'undefined' &&
    !!navigator.credentials?.create &&
    !!navigator.credentials?.get
  );
}

// This is local key derivation, not account authentication. Neither the assertion
// nor the PRF result is serialized into an RPC or sent to the relying party.
export async function usePasskey(
  user: string,
  print: string,
  credential?: string,
): Promise<PasskeyResult> {
  if (!passkeySupported()) throw new UnsupportedPasskey();
  const extensions = {
    prf: { eval: { first: encoder.encode(JSON.stringify([credentialType, user, print])) } },
  };
  const challenge = crypto.getRandomValues(new Uint8Array(32));
  const result = await (credential
    ? navigator.credentials.get({
        publicKey: {
          challenge,
          userVerification: 'required',
          allowCredentials: [
            { type: 'public-key', id: new Uint8Array(base64url.decode(credential)) },
          ],
          extensions,
        },
      })
    : navigator.credentials.create({
        publicKey: {
          challenge,
          rp: { name: 'GangGang' },
          user: {
            id: crypto.getRandomValues(new Uint8Array(32)),
            name: 'GangGang chats ' + print.slice(0, 8),
            displayName: 'GangGang encrypted chats',
          },
          pubKeyCredParams: [
            { type: 'public-key', alg: -7 },
            { type: 'public-key', alg: -257 },
          ],
          authenticatorSelection: { residentKey: 'required', userVerification: 'required' },
          attestation: 'none',
          extensions,
        },
      }));
  if (
    !(result instanceof PublicKeyCredential) ||
    !result.id ||
    (credential && result.id !== credential)
  )
    throw new UnsupportedPasskey();
  const prf = result.getClientExtensionResults().prf;
  const first = prf?.results?.first;
  // Some authenticators only evaluate the PRF in get(), even after successful creation.
  if (!credential && !first && prf?.enabled) return usePasskey(user, print, result.id);
  if (!first || first.byteLength !== 32) throw new UnsupportedPasskey();
  const key = ArrayBuffer.isView(first)
    ? new Uint8Array(first.buffer, first.byteOffset, first.byteLength)
    : new Uint8Array(first);
  return { credential: result.id, key };
}

async function recoveryKey(code: string, user: string, print: string) {
  const material = await crypto.subtle.importKey(
    'raw',
    encoder.encode(code.trim()),
    'HKDF',
    false,
    ['deriveKey'],
  );
  return crypto.subtle.deriveKey(
    {
      name: 'HKDF',
      hash: 'SHA-256',
      salt: encoder.encode(archiveType),
      info: encoder.encode(JSON.stringify([user, print])),
    },
    material,
    { name: 'AES-GCM', length: 256 },
    false,
    ['encrypt', 'decrypt'],
  );
}

export async function archiveConsent(
  user: string,
  keys: PublicKeys,
  consent: string,
): Promise<ArchiveKey> {
  const { payload, protectedHeader } = await compactVerify(consent, keys.sig, {
    algorithms: ['ES256'],
  });
  const data = JSON.parse(decoder.decode(payload));
  if (
    protectedHeader.typ !== consentType ||
    protectedHeader.b64 !== undefined ||
    data.user !== user ||
    data.print !== (await fingerprint(user, keys)) ||
    typeof data.x !== 'string' ||
    typeof data.y !== 'string'
  )
    throw new Error('Invalid history consent');
  const key: ArchiveKey = { kty: 'EC', crv: 'P-256', x: data.x, y: data.y };
  if ([keys.enc, keys.sig].some((existing) => existing.x === key.x && existing.y === key.y))
    throw new Error('Archive requires a separate key');
  await importJWK(key, wrap);
  return key;
}

export async function createHistoryBackup(
  user: string,
  identity: Identity,
  code: string,
  passkey: PasskeyResult,
): Promise<HistoryBackup> {
  const print = await fingerprint(user, identity.keys);
  const { privateKey } = await generateKeyPair(wrap, { crv: 'P-256', extractable: true });
  const { x, y, d } = await exportJWK(privateKey);
  const consent = await new CompactSign(encoder.encode(JSON.stringify({ user, print, x, y })))
    .setProtectedHeader({ alg: 'ES256', typ: consentType })
    .sign(identity.sigPrivate);
  const credential = passkey.credential;
  const recovery = await new CompactEncrypt(encoder.encode(d))
    .setProtectedHeader({ alg: 'dir', enc, typ: archiveType, sub: user, print })
    .encrypt(await recoveryKey(code, user, print));
  const sealed = await new CompactEncrypt(encoder.encode(code))
    .setProtectedHeader({ alg: 'dir', enc, typ: credentialType, sub: user, print, kid: credential })
    .encrypt(passkey.key);
  return { version: 1, credential, wrapped: sealed, consent, recovery };
}

export async function passkeyCode(
  user: string,
  print: string,
  backup: HistoryBackup,
  passkey: PasskeyResult,
) {
  const { protectedHeader: h, plaintext } = await compactDecrypt(
    backup.wrapped,
    passkey.key,
    direct,
  );
  if (
    backup.version !== 1 ||
    h.typ !== credentialType ||
    h['sub'] !== user ||
    h['print'] !== print ||
    h.kid !== passkey.credential ||
    backup.credential !== passkey.credential
  )
    throw new Error('Wrong passkey');
  return decoder.decode(plaintext);
}

export async function archivePrivate(
  user: string,
  keys: PublicKeys,
  backup: HistoryBackup,
  code: string,
) {
  const print = await fingerprint(user, keys);
  const key = await archiveConsent(user, keys, backup.consent);
  const { protectedHeader: h, plaintext } = await compactDecrypt(
    backup.recovery,
    await recoveryKey(code, user, print),
    direct,
  );
  if (backup.version !== 1 || h.typ !== archiveType || h['sub'] !== user || h['print'] !== print)
    throw new Error('Wrong archive');
  const privateKey = await importJWK({ ...key, d: decoder.decode(plaintext) }, wrap, {
    extractable: false,
  });
  if (!(privateKey instanceof CryptoKey)) throw new Error('Invalid archive key');
  const check = await wrapHistory(user, 'check', new Uint8Array(32), key);
  await unwrapHistory(user, 'check', check, privateKey);
  return privateKey;
}

export async function wrapHistory(
  user: string,
  digest: string,
  secret: Uint8Array,
  key: ArchiveKey,
) {
  return new CompactEncrypt(secret)
    .setProtectedHeader({ alg: wrap, enc, typ: entryType, sub: user, digest })
    .encrypt(key);
}

export async function unwrapHistory(user: string, digest: string, entry: string, key: CryptoKey) {
  const { protectedHeader: h, plaintext } = await compactDecrypt(entry, key, wrapped);
  if (h.typ !== entryType || h['sub'] !== user || h['digest'] !== digest || plaintext.length !== 32)
    throw new Error('Wrong message archive');
  return plaintext;
}

export async function historyProof(secret: string) {
  const bytes = await crypto.subtle.digest(
    'SHA-256',
    encoder.encode('ganggang-history-write-v1:' + secret),
  );
  return Array.from(new Uint8Array(bytes), (b) => b.toString(16).padStart(2, '0')).join('');
}
