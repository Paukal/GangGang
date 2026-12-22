# Encrypted chat

Starting with 8.1, the chat composer encrypts new text, photos, short videos and voice notes on the device. This applies to direct messages and group channels. There is no plaintext send option in this composer. Existing messages keep their original protection. To read a 7.9 encrypted text, open it with its original shared key.

## Getting started

1. Open a chat, select **Set up chat encryption**, then **Create chat key**. Save the recovery code privately in a password manager before registering. Keep it to yourself.
2. The browser remembers the first key the server provides for each member. Unverified keys can be used to send, with an **Unverified** label. To confirm who owns a key, compare the **entire fingerprint** in person or through a separately trusted channel, then select **Verify fingerprint**. One comparison per person and browser covers every chat. If a known key changes, verify the new fingerprint before sending in any chat that includes that member or opening messages signed with the new key. This prevents a different key from silently replacing a contact you know.
3. Group messages can be sent while some members lack keys. They go to enrolled members, including paused members who have enrolled. Members without keys cannot read those messages later. If nobody else in the group has a key, **Post to group** confirms that only you can read the message. Other members can see that you posted and may receive a generic alert. Both participants need keys in a direct chat.
4. On another browser, sign in and use **Restore chat key** with your recovery code. Verify contacts on that browser if you want to confirm their identities. Browser storage must be available. Sign-out alone leaves keys on the browser for the next sign-in. On a shared computer, use **Forget keys on this device** before signing out.

### Lost or changed keys

Secure the account if you lose a device or code. Use **Replace chat key** on a trusted device that still holds the current key. If you have the recovery code, you can restore the current key before replacing it. The server requires proof from that key even with a signed-in session. There is no self-serve or admin recovery if every device and the recovery code are lost.

Replacement updates the account’s key and encrypted backup. Save the new code and tell contacts to recheck your fingerprint. Reading previous messages requires the old private key and a matching public signing key. Earlier keys remain locally for history until forgotten. Their messages are labeled. Dates used to select historical keys come from the server. Replacement cannot recall copies already held by recipients.

The release uses v2 encrypted backups. A new random replacement secret lives in the local identity and inside the encrypted backup. The database stores its SHA-256 hash and checks the secret only when replacing the key. Unpublished v1 backups from prototype builds cannot be restored by this release.

## Channel encryption requirement

Older app versions can send unencrypted messages by default, including in direct chats. Sending an encrypted message leaves the channel setting alone. In a group, an active club admin can open **Chat keys** and select **Require encrypted messages**. This blocks new unencrypted messages and legacy chat uploads. Ongoing live locations can continue and stop normally.

An admin can select **Allow unencrypted messages** to restore legacy posting in that group. Earlier encrypted messages keep their protection. Keep the encrypted reader available during a rollback.

## Timers and earlier messages

Chat samples the server clock when opened or resumed to correct phone clock differences up to five minutes. If synchronization fails, chat uses its last sample or the phone clock. Retries keep the original deadline. To prevent a retry from reposting a message after a chat is cleared, the database remembers the sender, chat and message request IDs and acceptance time for three days, then removes them during cleanup. Check the chat before resending a message whose delivery could not be confirmed.

Startup clears earlier plaintext drafts that have no account identifier. If you have an older unencrypted draft, open the chat with your keys unlocked and choose **Restore earlier draft** in the empty composer. The app saves the text encrypted before removing the old copy. An existing encrypted draft stays separate. The app skips text that looks like a chat key. **Forget keys on this device** also removes your remaining unencrypted drafts from this browser.

## Scheduled messages and voice receipts

New scheduling is paused. Earlier scheduled messages are unencrypted. The server can deliver pending schedules where unencrypted posts are allowed. Review or remove them in each chat before changing the setting. Groups that require encryption reject new plaintext schedules. Any pending schedule that comes due while the setting is enabled fails. Turning the setting off does not retry failed messages. Authors can still read and remove them. Playback speed works for all voice notes. Only older unencrypted voice notes send play receipts.

## Scope and design

- The browser uses [jose](https://github.com/panva/jose) and Web Crypto. It generates separate P-256 encryption and signing keys per account. The private keys are nonextractable in IndexedDB after setup. A random 32-byte recovery secret encrypts the backup using compact JWE with A256GCM. Only public keys and an encrypted backup are registered. The SHA-256 fingerprint covers the account ID and both public keys.
- Each message uses a fresh [general JWE](https://www.rfc-editor.org/rfc/rfc7516#section-7.2.1) with A256GCM and ECDH-ES+A256KW for each enrolled recipient including the sender. An ES256 signature covers the serialized envelope including recipient headers. Readers check the signature against the sender’s public key, check the channel, sender, client ID and original reply ID, then display plain text. A deleted reply target does not break the original binding.
- Each new encrypted message also stores the sender’s public signing key from the server’s roster at send time. If the sender has left and this browser has no saved key for them, it can use that key for this message only. These messages show **Unverified sender key**. This does not add the sender to future messages or override a saved key.
- Each file has an independent random key and a path-bound compact JWE in private storage. The signed, encrypted message contains the file keys, media types, previews and waveform. Deleting a message queues its files for cleanup. Unattached uploads become eligible for cleanup after a day.
- New text drafts are encrypted for the author. The chat list opens draft previews on this device using the signed-in account’s local keys. A browser that retains an earlier key can reopen drafts saved with it. Voice recording requires an empty composer. The outbox holds encrypted content and routing data. On reload, it clears only the encrypted draft that matched the original send. Retries after an outage or gateway timeout reuse the envelope and client ID for up to 24 hours or until the message timer expires. If the retry window ends without confirmation, check whether the message arrived before sending another copy. The encrypted queue uses separate storage so an older tab cannot send its placeholders. Attachments need a connection for upload. The timer starts after upload. The browser keeps an encrypted copy of queued attachments for recovery.
- If the recipient list or keys change, the server refuses a queued send prepared with the earlier list. Recheck changed fingerprints, choose **Review**, then press **Send** to create a new message for the current group. **Cancel** keeps the original unsent copy. **Discard** removes it. Unsent items are eligible for removal after three days, or earlier for timed messages. Older plaintext queues can be reviewed locally and are never sent automatically.
- “I'm out” and “I'm free” are unencrypted club statuses. Members can see status photos and notes, and notes may appear in push notifications. The new client keeps statuses out of chat. Older clients need an update to post status photos once the destination channel requires encryption.
- The server sees membership, public keys, sender, recipient and message identifiers, replies, timing, file paths, sizes, reactions, typing and read activity. Previews use generic text. Remote search cannot find encrypted content. Chat wallpaper photos, polls, calls, reactions and system events are outside this protection. New location sharing, editing and forwarding are paused. Mentions in encrypted text do not trigger targeted notifications.
- This design trusts the installed client and device. An unverified first-use key is trusted as supplied by the server, which could substitute a key before that key has been checked against the member’s fingerprint. It does not provide forward secrecy, independent device revocation, key transparency, or protection against a modified client, a dishonest recipient or a server replaying or withholding messages. It uses one recoverable identity per account. It has not had an independent cryptographic audit.

## Release checklist

1. Apply the 8.0 migrations and then `20261222220000_sealed_chat.sql` and `20261222230000_club_status_photos.sql` on staging before releasing the client. Confirm both private buckets, cleanup worker, grants and notifications. Use disposable accounts and never capture real recovery codes or messages in logs.
2. Exercise setup, recovery, history, rotation, two tabs, member changes, retries, expiry and attachments with real Supabase Auth, Storage, Realtime and push on supported phones. Check that the backend sees ciphertext and generic previews. Review the design independently before production.
3. Get the club’s agreement before rollout. Discuss setup, missed messages for members without keys, generic alerts and the limits on editing, forwarding, new scheduling, live locations, mention alerts and text search. When older clients still need to post, keep unencrypted posts allowed. When the club is ready, decide which group channels should require encryption.
