import { MessageNotShared } from './history.data';
import { archiveConsent, wrapHistory, unwrapHistory, type ArchiveKey } from './history.crypto';
import { chatNow } from './chat-clock';
import {
  CompactEncrypt,
  CompactSign,
  GeneralEncrypt,
  base64url,
  compactDecrypt,
  compactVerify,
  decodeProtectedHeader,
  exportJWK,
  generalDecrypt,
  generateKeyPair,
  type GeneralJWE,
} from 'jose';
import {
  fingerprint,
  type Binding,
  type Identity,
  type PublicKeys,
  type Roster,
} from './sealed.crypto';

const packageType = 'ganggang-delivery-key-v1';
const messageType = 'ganggang-sealed-message-v2';
const historyType = 'ganggang-local-history-v1';
const wrap = 'ECDH-ES+A256KW';
const enc = 'A256GCM';
const sign = 'ES256';
const utf8 = new TextEncoder();
const decode = new TextDecoder('utf-8', { fatal: true });
const wrapped = {
  keyManagementAlgorithms: [wrap],
  contentEncryptionAlgorithms: [enc],
  maxDecompressedLength: 0,
};
const direct = { ...wrapped, keyManagementAlgorithms: ['dir'] };
const day = 86400000;

export interface DeliveryPackage {
  user: string;
  device: string;
  id: string;
  signed: string;
  consent?: string;
}
export interface PrivateDelivery {
  id: string;
  device: string;
  print: string;
  key: CryptoKey;
  expires: number;
}
export interface History {
  wrapped: string;
  expires?: number;
}

export async function makeDeliveryKey(
  user: string,
  device: string,
  print: string,
  identity: Identity,
) {
  const pair = await generateKeyPair(wrap, { crv: 'P-256', extractable: false });
  const { x, y } = await exportJWK(pair.publicKey);
  const id = crypto.randomUUID();
  const expires = Date.now() + 46 * day;
  const signed = await new CompactSign(
    utf8.encode(
      JSON.stringify({
        user,
        device,
        id,
        print,
        expires,
        x,
        y,
      }),
    ),
  )
    .setProtectedHeader({ alg: sign, typ: packageType })
    .sign(identity.sigPrivate);
  // A package can be claimed on its last day, then scheduled up to 30 days out.
  const local: PrivateDelivery = {
    id,
    device,
    print,
    key: pair.privateKey,
    expires: expires + 60 * day,
  };
  return { local, published: { id, signed } };
}

export async function checkDeliveryKeys(packages: DeliveryPackage[], roster: Roster) {
  if (!Array.isArray(packages) || packages.length > 8 * Object.keys(roster).length)
    throw new Error('Invalid delivery key list');
  const users = new Set<string>();
  const devices = new Set<string>();
  const ids = new Set<string>();
  const recipients = await Promise.all(
    packages.map(async ({ user, device, id, signed, consent }) => {
      if (
        !Object.hasOwn(roster, user) ||
        !device ||
        !id ||
        devices.has(user + '/' + device) ||
        ids.has(id)
      )
        throw new Error('Unexpected delivery key');
      users.add(user);
      devices.add(user + '/' + device);
      ids.add(id);
      const keys = roster[user];
      const { payload, protectedHeader } = await compactVerify(signed, keys.sig, {
        algorithms: [sign],
      });
      const data = JSON.parse(decode.decode(payload));
      if (
        protectedHeader.typ !== packageType ||
        protectedHeader.b64 !== undefined ||
        data.user !== user ||
        data.device !== device ||
        data.id !== id ||
        data.print !== (await fingerprint(user, keys)) ||
        !Number.isSafeInteger(data.expires) ||
        data.expires <= Date.now() ||
        data.expires > Date.now() + 47 * day ||
        typeof data.x !== 'string' ||
        typeof data.y !== 'string'
      )
        throw new Error('Invalid delivery key');
      const key = { kty: 'EC', crv: 'P-256', x: data.x, y: data.y };
      if (data.x === keys.enc.x && data.y === keys.enc.y) throw new Error('Expected a one-use key');
      // Only the recipient's signature can opt them into recoverable history.
      // An unsupported or damaged optional backup must not stop ordinary delivery.
      const archive = consent
        ? await archiveConsent(user, keys, consent).catch(() => undefined)
        : undefined;
      return { user, device, id, key, archive };
    }),
  );
  if (!recipients.length || users.size !== Object.keys(roster).length)
    throw new Error('Missing delivery keys');
  return recipients;
}

export function usesDeliveryKeys(envelope: string) {
  return decodeProtectedHeader(envelope).typ === messageType;
}

async function hash(bytes: Uint8Array) {
  return base64url.encode(
    new Uint8Array(await crypto.subtle.digest('SHA-256', new Uint8Array(bytes))),
  );
}

// All devices keep one-use delivery. Only a signed opt-in adds a separate
// archive box, encrypted to a key independent of the recoverable identity.
export async function sealDelivery(
  identity: Identity,
  recipients: Awaited<ReturnType<typeof checkDeliveryKeys>>,
  binding: Binding,
  content: unknown,
  requestId: string = crypto.randomUUID(),
  timed = false,
) {
  const secret = crypto.getRandomValues(new Uint8Array(32));
  const { channel_id, client_id, sender_id, reply_to } = binding;
  try {
    const body = await new CompactEncrypt(utf8.encode(JSON.stringify(content)))
      .setProtectedHeader({
        alg: 'dir',
        enc,
        typ: messageType,
        channel_id,
        client_id,
        sender_id,
        reply_to,
      })
      .encrypt(secret);
    const boxes = new GeneralEncrypt(secret).setProtectedHeader({
      alg: wrap,
      enc,
      typ: messageType,
    });
    for (const { user, device, id, key } of recipients) {
      boxes.addRecipient(key).setUnprotectedHeader({ kid: id, user, device });
    }
    const delivery = { body, boxes: await boxes.encrypt() };
    const options = content as { viewOnce?: boolean; location?: unknown };
    const recipientsByUser = new Map<string, ArchiveKey>();
    if (!timed && !options?.viewOnce && !options?.location) {
      for (const { user, archive } of recipients) if (archive) recipientsByUser.set(user, archive);
    }
    const history: Record<string, string> = Object.create(null);
    if (recipientsByUser.size) {
      const digest = await hash(utf8.encode(JSON.stringify(delivery)));
      await Promise.all(
        [...recipientsByUser].map(async ([user, key]) => {
          history[user] = await wrapHistory(user, digest, secret, key);
        }),
      );
    }
    const bytes = utf8.encode(
      JSON.stringify(recipientsByUser.size ? { ...delivery, history } : delivery),
    );
    return await new CompactSign(bytes)
      .setProtectedHeader({ alg: sign, typ: messageType, request_id: requestId })
      .sign(identity.sigPrivate);
  } finally {
    secret.fill(0);
  }
}

export interface DeliveryVault {
  load(
    user: string,
    print: string,
    digest: string,
    ids: string[],
  ): Promise<{ history?: History; delivery?: PrivateDelivery }>;
  shorten(user: string, print: string, digest: string, expires: number): Promise<void>;
  consume(
    user: string,
    print: string,
    digest: string,
    delivery: PrivateDelivery,
    history: History,
  ): Promise<void>;
}

// An explicit backup supplements the local vault. Callers must opt in to
// archive access only for eligible server messages, never notification previews.
export interface HistoryAccess {
  fetch?: (digest: string) => Promise<string | null>;
  archive?: { key: ArchiveKey; save: (digest: string, wrapped: string) => void };
}

export async function openDelivery(
  identity: Identity,
  user: string,
  sender: Pick<PublicKeys, 'sig'>,
  binding: Binding,
  envelope: string,
  vault: DeliveryVault,
  expires?: number,
  access?: HistoryAccess,
) {
  const checkDeadline = (at?: number) => {
    if (at !== undefined && !(at > chatNow())) throw new Error('Expired history');
  };
  checkDeadline(expires);
  const { payload, protectedHeader } = await compactVerify(envelope, sender.sig, {
    algorithms: [sign],
  });
  if (protectedHeader.typ !== messageType || protectedHeader.b64 !== undefined)
    throw new Error('Invalid delivery signature');
  const {
    body,
    boxes,
    history: archiveBoxes,
  } = JSON.parse(decode.decode(payload)) as {
    body: string;
    boxes: GeneralJWE;
    history?: Record<string, string>;
  };
  if (!Array.isArray(boxes?.recipients) || typeof body !== 'string')
    throw new Error('Invalid delivery');
  const recipients = boxes.recipients.filter((r) => r?.header?.['user'] === user);
  // Only a verified sender's recipient list can establish that this message
  // was never addressed to the member. A different browser is recoverable.
  if (
    !recipients.length &&
    boxes.recipients.length &&
    boxes.recipients.every((r) => typeof r?.header?.['user'] === 'string')
  )
    throw new MessageNotShared();
  const ids = recipients.map((r) => r.header!.kid!);
  if (
    !ids.length ||
    ids.length > 8 ||
    ids.some((id) => typeof id !== 'string') ||
    new Set(ids).size !== ids.length
  )
    throw new Error('Invalid delivery recipients');
  const print = await fingerprint(user, identity.keys);
  const digest = await hash(payload);
  const { history, delivery } = await vault.load(user, print, digest, ids);
  let secret: Uint8Array;
  let fromArchive = false;
  if (history) {
    checkDeadline(history.expires);
    const entry = await compactDecrypt(history.wrapped, identity.encPrivate, wrapped);
    if (
      entry.protectedHeader.typ !== historyType ||
      entry.protectedHeader['digest'] !== digest ||
      entry.protectedHeader['sub'] !== user ||
      entry.protectedHeader['print'] !== print
    )
      throw new Error('Invalid history');
    secret = entry.plaintext;
  } else if (
    (!delivery || delivery.expires <= Date.now()) &&
    identity.archivePrivate &&
    !expires &&
    access?.fetch
  ) {
    const inline = archiveBoxes?.[user];
    const archived = inline ?? (await access.fetch(digest));
    if (!archived) throw new Error('Message unavailable on this device');
    const context = inline ? await hash(utf8.encode(JSON.stringify({ body, boxes }))) : digest;
    secret = await unwrapHistory(user, context, archived, identity.archivePrivate);
    fromArchive = true;
  } else {
    if (!delivery || delivery.print !== print || delivery.expires <= Date.now())
      throw new Error('Message unavailable on this device');
    const matches = recipients.filter(
      (r) => r.header?.kid === delivery.id && r.header['device'] === delivery.device,
    );
    if (matches.length !== 1) throw new Error('Wrong device');
    const entry = await generalDecrypt({ ...boxes, recipients: matches }, delivery.key, wrapped);
    if (entry.protectedHeader?.typ !== messageType) throw new Error('Invalid box');
    secret = entry.plaintext;
  }
  try {
    const { plaintext, protectedHeader: header } = await compactDecrypt(body, secret, direct);
    if (
      header.typ !== messageType ||
      header['channel_id'] !== binding.channel_id ||
      header['sender_id'] !== binding.sender_id ||
      header['client_id'] !== binding.client_id ||
      header['reply_to'] !== binding.reply_to
    )
      throw new Error('Wrong delivery context');
    const value: unknown = JSON.parse(decode.decode(plaintext));
    checkDeadline(expires);
    if (history && expires !== undefined && (history.expires ?? Infinity) > expires) {
      await vault.shorten(user, print, digest, expires);
    }
    const options = value as { viewOnce?: boolean; location?: unknown };
    const eligible = !expires && !options?.location && !options?.viewOnce;
    if (fromArchive && !eligible) throw new Error('Ineligible message');
    if (eligible && access?.archive && !archiveBoxes?.[user]) {
      access.archive.save(digest, await wrapHistory(user, digest, secret, access.archive.key));
    }
    if (!fromArchive && !history && delivery) {
      const wrapped = await new CompactEncrypt(secret)
        .setProtectedHeader({ alg: wrap, enc, typ: historyType, digest, sub: user, print })
        .encrypt(identity.keys.enc);
      await vault.consume(user, print, digest, delivery, { wrapped, expires });
    }
    checkDeadline(expires);
    checkDeadline(history?.expires);
    return value;
  } finally {
    secret.fill(0);
  }
}
