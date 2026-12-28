/** Only a routing hint. A matching prefix alone never authenticates a message. */
export const ENCRYPTED_PREFIX = 'ggenc1.';
export const KEY_PREFIX = 'ggkey1.';

export function isEncryptedText(body: string): boolean {
  // Match the compact JWE shape used by the preview and search migration.
  return /^ggenc1\.[A-Za-z0-9_-]+\.\.[A-Za-z0-9_-]{16}\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]{22}$/.test(
    body,
  );
}

/** Keep pasted transfer codes out of ordinary chat, drafts and remote search. */
export function containsChatKey(text: string): boolean {
  // Protect the secret portion even if the checksum was omitted.
  return text.includes('ggrestore1.') || /ggkey1\.[\w-]{43}/.test(text);
}
