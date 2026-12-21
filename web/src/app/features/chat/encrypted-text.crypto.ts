import { CompactEncrypt, base64url, compactDecrypt } from 'jose';
import type { Message } from './chat.data';
import { ENCRYPTED_PREFIX, KEY_PREFIX, isEncryptedText } from './encrypted-text';

const encoder = new TextEncoder();
const TYPE = 'ganggang-text-v1';
export const MAX_BYTES = 2700; // Compact JWE + the UUID header must fit chat_messages.body (4000).

type Context = Pick<Message, 'channel_id' | 'sender_id' | 'client_id'>;

// This checksum catches paste errors and keys from a different conversation.
// It is local to the transfer code. JWE provides message authentication.
async function checksum(channelId: string, value: string): Promise<string> {
  const input = encoder.encode(JSON.stringify([TYPE, channelId, value]));
  const hash = await crypto.subtle.digest('SHA-256', input);
  return base64url.encode(new Uint8Array(hash, 0, 8));
}

export async function generateChatCode(channelId: string): Promise<string> {
  const value = base64url.encode(crypto.getRandomValues(new Uint8Array(32)));
  return KEY_PREFIX + value + '.' + (await checksum(channelId, value));
}

export async function importChatCode(channelId: string, code: string): Promise<CryptoKey> {
  const match = /^ggkey1\.([\w-]{43})\.([\w-]{11})$/.exec(code.trim());
  if (!match || match[2] !== (await checksum(channelId, match[1]))) throw new Error('Invalid key');
  const bytes = base64url.decode(match[1]);
  if (bytes.length !== 32 || base64url.encode(bytes) !== match[1]) throw new Error('Invalid key');
  return crypto.subtle.importKey('raw', new Uint8Array(bytes), 'AES-GCM', false, [
    'encrypt',
    'decrypt',
  ]);
}

export async function encryptText(key: CryptoKey, row: Context, text: string): Promise<string> {
  const bytes = encoder.encode(text);
  if (
    !row.channel_id ||
    !row.sender_id ||
    !row.client_id ||
    !text.trim() ||
    bytes.length > MAX_BYTES
  )
    throw new Error('Invalid message');
  const jwe = await new CompactEncrypt(bytes)
    .setProtectedHeader({
      typ: TYPE,
      alg: 'dir',
      enc: 'A256GCM',
      channel: row.channel_id,
      sender: row.sender_id,
      client: row.client_id,
    })
    .encrypt(key);
  const body = ENCRYPTED_PREFIX + jwe;
  if (body.length > 4000) throw new Error('Message too long');
  return body;
}

export async function decryptText(
  key: CryptoKey,
  row: Context & Pick<Message, 'body'>,
): Promise<string> {
  if (
    !isEncryptedText(row.body) ||
    row.body.length > 4000 ||
    !row.sender_id ||
    !row.client_id ||
    !row.channel_id
  )
    throw new Error('Invalid message');
  const { plaintext, protectedHeader: header } = await compactDecrypt(
    row.body.slice(ENCRYPTED_PREFIX.length),
    key,
    {
      keyManagementAlgorithms: ['dir'],
      contentEncryptionAlgorithms: ['A256GCM'],
      maxDecompressedLength: 0,
    },
  );
  if (
    header.typ !== TYPE ||
    header['channel'] !== row.channel_id ||
    header['sender'] !== row.sender_id ||
    header['client'] !== row.client_id ||
    header.zip !== undefined ||
    plaintext.length > MAX_BYTES
  )
    throw new Error('Invalid message context');
  return new TextDecoder('utf-8', { fatal: true }).decode(plaintext);
}
