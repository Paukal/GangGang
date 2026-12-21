/** Only a routing hint. A matching prefix alone never authenticates a message. */
export const ENCRYPTED_PREFIX = 'ggenc1.';
export const KEY_PREFIX = 'ggkey1.';

export function isEncryptedText(body: string): boolean {
  return body.startsWith(ENCRYPTED_PREFIX);
}

/** Keep pasted transfer codes out of ordinary chat, drafts and remote search. */
export function containsChatKey(text: string): boolean {
  return text.includes(KEY_PREFIX);
}
