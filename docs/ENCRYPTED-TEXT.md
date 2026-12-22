# Encrypted text

Use **+ → Encrypted text** before typing a private message. The regular composer stores drafts locally and sends text the backend can read. A private channel, a lock next to a channel name, and a deletion timer all have different meanings from encryption.

## Sharing a key

1. One member creates a new key in the encrypted text dialog. Keep a copy in a password manager. GangGang cannot recover a lost key.
2. Share the complete code with the intended readers in person or over a separate, verified encrypted channel. Anyone with the key and a copy of the messages can read them. Take care with synced clipboards and clipboard history.
3. Write the text in the dialog and choose **Send encrypted**. To read it, tap **Open encrypted text**, paste the key and choose **Decrypt**. Only trust text after decryption succeeds.
4. Senders can opt to reuse the key while this chat stays open. **Forget key** clears that selection. Choose **Use a different key** when reading older messages. This keeps your saved sending key.
5. Create and distribute a fresh key whenever membership changes or a key may have leaked. Tell every sender to switch. A new member given the old key can read old ciphertext. Removing a member cannot revoke copies they already hold.

## What this protects

The app encrypts the text before calling Supabase. A database export, push queue or realtime event contains no plaintext from that dialog. It sends no draft, mention list, attachments or typing event. Decrypted text is displayed as plain text in the dialog. Edits, forwarding, inline replies and remote full-text search are unavailable for these texts. The server still sees participants, chat and message identifiers, timestamps, approximate size, timers, reactions and read activity.

Ordinary messages, past history, attachments, locations, calls and other features get no additional encryption from this option. Ordinary drafts and queued text still live in local storage. Startup removes older drafts that have no account identifier. Account-specific keys prevent accidental reuse by a different signed-in user through the app. Anyone with access to browser storage can still read ordinary drafts. Older drafts with no recorded author are ignored. Legacy queued messages are restored only for their recorded sender. Before sending, the app checks the persisted account and binds the request to that session so another tab cannot silently change its sender. Queued texts with an expired timer are discarded.

## Design and limits

- The browser generates 32 random bytes. The transfer code carries the key and a short channel-specific checksum for detecting mistakes. The checksum neither proves who shared the code nor replaces independent identity verification.
- The [jose library](https://github.com/panva/jose) uses [compact JWE](https://www.rfc-editor.org/rfc/rfc7516#section-3.1) with [direct encryption](https://www.rfc-editor.org/rfc/rfc7518#section-4.5) and [AES-256-GCM](https://www.rfc-editor.org/rfc/rfc7518#section-5.3). The protected header binds the format, channel, sender and client message UUID. After an unconfirmed send the dialog locks the text and key. Retry reuses the original envelope, client ID and deadline. The dialog stops retrying after the selected timer or 24 hours, whichever comes first, because a deleted row can no longer prevent duplicates. The 2,700-byte UTF-8 limit leaves room for the envelope in the 4,000-character database column.
- The `ggenc1.` prefix and compact envelope shape are display hints. The reader verifies the authenticated envelope and checks the identifiers against the row. A shared key authenticates membership in the set of key holders, **not an individual author**. This mode provides no forward secrecy, automatic membership rekeying, replay detection against a malicious server, or protection from a compromised device or modified web client. A later key leak can expose all retained messages encrypted with it.
- Treat this as an opt-in feature pending independent security review. A default encrypted messenger needs authenticated device enrollment, key verification, recovery and revocation, key rotation on group changes and encrypted media. Evaluate a maintained implementation of a group protocol such as [Messaging Layer Security](https://www.rfc-editor.org/rfc/rfc9420) before expanding the scope.

## Release checks

Apply all four migrations for previews, notification dismissal, send deadlines and clock synchronization before releasing the web client. Timed messages and encrypted text use the new RPC, which checks the device-supplied retry deadline against the database clock. When opening a chat, the client samples the server clock to correct up to five minutes of skew. If the time check fails, the last server clock sample or the device clock is used. Retrying never extends the original deadline. The deletion timer starts on delivery. Older clients may show the encrypted envelope as text. Use two test accounts with separate browsers and disposable keys. Confirm the recipient can decrypt, a different key fails, the chat list and pushes hide the envelope, ordinary search skips encrypted rows, and switching chats or accounts forgets the key. Test a timer with the reader open. Check that the ordinary composer still sends ordinary messages and that encrypted sends pass only ciphertext to the RPC. Never put real keys or private messages in test fixtures, logs or screenshots.
