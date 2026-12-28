import { ChatHistoryData, HistoryUnavailable, MessageNotShared } from './history.data';
import type { HistoryBackup, PasskeyResult } from './history.crypto';
import type { HistoryAccess } from './delivery.crypto';
import { DeliveryService } from './delivery.service';
import { deliveryVault } from './delivery-vault';
import { closeOtherPreviews } from '../../core/preview-settings';
import { chatNow } from './chat-clock';
import { DestroyRef, Injectable, inject, signal } from '@angular/core';
import { SUPABASE } from '../../core/supabase';
import { AuthService } from '../../core/auth.service';
import type { Json } from '../../data/database.types';
import { ChatData, ChatRetryExpired, ChatSessionChanged, type Message } from './chat.data';
import type { Identity, PublicKeys, Roster, Binding } from './sealed.crypto';
import type { ShrunkPhoto } from './shrink-image';
import type { ShrunkVideo } from './shrink-video';
import type { VoiceClip } from './voice-recorder';
import type { GambleSetup } from './gamble.dialog';
import { containsChatKey, isEncryptedText } from './encrypted-text';
import {
  clearMatchingLegacyDraft,
  purgeAccountLegacyDrafts,
  readDraft as readLegacyDraft,
} from './chat-storage';

export class RecoveryKeyChanged extends Error {}

export interface KeyStatus {
  archiveUnlocked?: boolean;
  recoveryPending?: boolean;
  setupPending?: boolean;
  registered: boolean;
  expected: string | null;
  unlocked: boolean;
  fingerprint: string | null;
  peers: {
    user: string;
    fingerprint: string | null;
    verified: boolean;
    changed: boolean;
    needsDevice?: boolean;
  }[];
}

export function canReceive(peer: KeyStatus['peers'][number]): boolean {
  return !!peer.fingerprint && !peer.needsDevice;
}

export type DraftReaders = Readonly<Record<string, string>>;
export interface ComposerDraft {
  text: string;
  // Only for group drafts. An empty map means no other readers were ready.
  readers?: DraftReaders;
}

export interface MediaInput {
  photo?: ShrunkPhoto;
  video?: ShrunkVideo;
  audio?: VoiceClip;
}

interface FileInfo {
  path: string;
  key: string;
  mime: string;
  w: number;
  h: number;
  duration?: number;
  poster?: string;
  peaks?: string;
}
interface KeyVersion<T> {
  value: T;
  print: string;
  retired?: number;
}

export interface Spot {
  lat: number;
  lng: number;
  acc: number;
  at: string;
}
interface MessageOptions {
  viewOnce?: boolean;
  location?: Spot;
  forwarded?: boolean;
  mentions?: string[];
}
export interface Opened extends MessageOptions {
  version?: number;
  audience?: Record<string, string>;
  earlierKey?: boolean;
  historicalSender?: boolean;
  unverified?: boolean;
  text: string;
  files: FileInfo[];
  size: number | null;
}
export interface SealedPayload {
  sealed: string;
  paths: string[];
  roster: Directory;
  deadline: number;
  liveMinutes?: 15 | 60;
  visual?: boolean;
  photo?: boolean;
  /** A sender-only encrypted snapshot for the atomic scoring RPC, never shared with readers. */
  gamble?: string;
}
export function isSealed(row: Message): boolean {
  return (
    row.kind === 'user' && typeof (row.payload as { sealed?: unknown } | null)?.sealed === 'string'
  );
}

type Directory = Record<string, PublicKeys | null>;
type Backup = { keys: PublicKeys; backup: string };
type LocalRecovery = { print: string; wrapped: string };
type FirstKey = LocalRecovery & { identity: Identity; backup: string };
export interface LocalChatKeyState {
  generation: number;
  hasKeys: boolean;
  recoveryPending: boolean;
  setupPending: boolean;
  earlierKeys: boolean;
  backedUp?: boolean;
}
type SignedOutSession = { id: string; mayEnroll: boolean };

function readLocalKeyState(store: IDBObjectStore, user: string) {
  const generation = store.get(['generation', user]);
  const identities = store.get(['identity', user]);
  const setup = store.get(['enrollment', user]);
  const recovery = store.get(['recovery', user]);
  return {
    last: recovery,
    result: (): LocalChatKeyState => ({
      generation: generation.result ?? 0,
      hasKeys: !!identities.result?.length || !!setup.result,
      recoveryPending: !!recovery.result && !identities.result?.[0]?.value?.archivePrivate,
      ...(identities.result?.[0]?.value?.archivePrivate ? { backedUp: true } : {}),
      setupPending: !!setup.result,
      earlierKeys: (identities.result?.length ?? 0) > 1,
    }),
  };
}
// Identities belong to accounts. First use records continuity, never verification.
const pinId = (user: string, peer: string) => ['peer', user, peer];
const verifiedId = (user: string, peer: string) => ['verified', user, peer];
const filePath = (b: Binding, index: number) =>
  [b.channel_id, b.sender_id, b.client_id, index + '.bin'].join('/');
const mimePattern =
  /^(image\/(webp|jpeg)|video\/(mp4|webm|quicktime)|audio\/(mp4|webm|ogg|x-m4a))$/;

// IndexedDB can structured-clone nonextractable CryptoKeys. Never serialize private keys
// or the recovery code to the outbox, localStorage or application logs.
@Injectable({ providedIn: 'root' })
export class ChatKeyStore {
  private db?: Promise<IDBDatabase>;
  private database() {
    return (this.db ??= new Promise<IDBDatabase>((resolve, reject) => {
      const req = indexedDB.open('gg-chat-keys', 1);
      req.onupgradeneeded = () => req.result.createObjectStore('keys');
      req.onerror = () => reject(req.error);
      req.onsuccess = () => resolve(req.result);
    }));
  }

  private async request<T>(
    mode: IDBTransactionMode,
    run: (s: IDBObjectStore) => IDBRequest,
  ): Promise<T> {
    const db = await this.database();
    return new Promise<T>((resolve, reject) => {
      const tx = db.transaction('keys', mode);
      const req = run(tx.objectStore('keys'));
      tx.oncomplete = () => resolve(req.result);
      tx.onabort = () => reject(tx.error);
    });
  }

  // The winner is shared by every tab. Commit first, then read the keys back
  // from IndexedDB before registering anything on the server.
  async stageFirst(user: string, generation: number, candidate: FirstKey) {
    await this.request('readwrite', (store) => {
      const version = store.get(['generation', user]);
      const own = store.get(['identity', user]);
      const key = ['enrollment', user];
      const existing = store.get(key);
      existing.onsuccess = () => {
        if ((version.result ?? 0) !== generation || own.result || existing.result) return;
        try {
          store.add(candidate, key);
        } catch {
          store.transaction.abort();
        }
      };
      return existing;
    });
  }

  private async removeMatchingPrint(key: string[], print: string) {
    await this.request('readwrite', (store) => {
      const row = store.get(key);
      row.onsuccess = () => {
        if (row.result?.print === print) store.delete(key);
      };
      return row;
    });
  }
  discardSetup(user: string, print: string) {
    return this.removeMatchingPrint(['enrollment', user], print);
  }
  clearRecovery(user: string, print: string) {
    return this.removeMatchingPrint(['recovery', user], print);
  }

  // Keep old keys for reading history on this browser. Only the current
  // version may be used for sending. Rotation is atomic across tabs.
  async remember<T>(
    key: string[],
    value: T,
    print: string,
    generation?: number,
    recovery?: LocalRecovery,
  ) {
    const db = await this.database();
    return new Promise<void>((resolve, reject) => {
      const tx = db.transaction('keys', 'readwrite');
      const store = tx.objectStore('keys');
      const versionKey = ['generation', key[1]];
      const version = generation === undefined ? undefined : store.get(versionKey);
      const staged = recovery ? store.get(['enrollment', key[1]]) : undefined;
      const previous = store.get(key);
      previous.onsuccess = () => {
        if (generation !== undefined) {
          if (
            (version?.result ?? 0) !== generation ||
            (recovery && (previous.result || staged?.result?.print !== print))
          ) {
            reject(new Error('Local chat keys changed. Refresh first.'));
            tx.abort();
            return;
          }
          store.put(generation + 1, versionKey);
          store.delete(['enrollment', key[1]]);
          if (recovery) store.put(recovery, ['recovery', key[1]]);
          else store.delete(['recovery', key[1]]);
        }
        const versions: KeyVersion<T>[] = previous.result ?? [];
        if (versions[0]?.print === print) return;
        // Message creation times use the server clock, even on a slow phone.
        if (versions.length) versions[0].retired = chatNow();
        store.put([{ value, print }, ...versions.filter((v) => v.print !== print)], key);
      };
      tx.oncomplete = () => resolve();
      tx.onabort = () => reject(tx.error);
    });
  }

  async attachArchive(user: string, print: string, generation: number, archive: CryptoKey) {
    await this.request('readwrite', (store) => {
      const version = store.get(['generation', user]);
      const key = ['identity', user];
      const row = store.get(key);
      row.onsuccess = () => {
        const own = row.result?.[0];
        if ((version.result ?? 0) !== generation || own?.print !== print)
          return store.transaction.abort();
        own.value.archivePrivate = archive;
        store.put(row.result, key);
        store.put(generation + 1, ['generation', user]);
      };
      return row;
    });
  }

  async localKeyState(user: string): Promise<LocalChatKeyState> {
    let result!: () => LocalChatKeyState;
    await this.request('readonly', (store) => {
      const state = readLocalKeyState(store, user);
      result = state.result;
      return state.last;
    });
    return result();
  }

  // Advance the generation even when the key is absent. A pending restore
  // in another tab cannot put it back after Forget completes.
  async forgetIdentity(user: string, expected?: LocalChatKeyState, sessionId?: string | null) {
    let cleared = false;
    await this.request('readwrite', (store) => {
      const key = ['generation', user];
      const fenceKey = ['signed-out-session', user];
      const previousFence = store.get(fenceKey);
      const device = store.get(['delivery', user, 'device']);
      const state = readLocalKeyState(store, user);
      state.last.onsuccess = () => {
        const current = state.result();
        if (expected && JSON.stringify(current) !== JSON.stringify(expected)) return;
        store.put(current.generation + 1, key);
        store.delete(['identity', user]);
        store.delete(['enrollment', user]);
        store.delete(['recovery', user]);
        store.delete(IDBKeyRange.bound(['delivery', user], ['delivery', user, []]));
        // Retain only the public device ID to retry removal after an offline logout.
        if (device.result?.id) store.put(true, ['unregister', user, device.result.id]);
        if (sessionId)
          store.put(
            {
              id: sessionId,
              mayEnroll: current.generation === 0 || previousFence.result?.mayEnroll === true,
            } satisfies SignedOutSession,
            fenceKey,
          );
        else store.delete(fenceKey);
        cleared = true;
      };
      return state.last;
    });
    return cleared;
  }

  async deleteMatching(key: string[], expected: string) {
    await this.request('readwrite', (store) => {
      const current = store.get(key);
      current.onsuccess = () => {
        if (current.result === expected) store.delete(key);
      };
      return current;
    });
  }

  // Read and change ownership in one cross-tab transaction. A tab that
  // disappears leaves only a bounded lease, never reusable key material.
  async preparationLease(
    user: string,
    client: string,
    owner: string,
    operation: 'acquire' | 'renew' | 'release',
  ) {
    const key = ['delivery', user, 'preparing', client];
    let held = false;
    await this.request('readwrite', (store) => {
      const current = store.get(key);
      current.onsuccess = () => {
        if (
          operation === 'acquire'
            ? current.result?.expires > Date.now()
            : current.result?.owner !== owner
        )
          return;
        if (operation === 'release') store.delete(key);
        else store.put({ owner, expires: Date.now() + 60_000 }, key);
        held = true;
      };
      return current;
    });
    return held;
  }

  // Check the identity generation and fallback lease in the same transaction
  // as publication. An interrupted tab cannot publish after another takes over.
  async publishQueued(
    user: string,
    client: string,
    generation: number,
    sealed: string,
    owner?: string,
  ) {
    const key = ['delivery', user, 'queued', client];
    let winner: string | undefined;
    await this.request('readwrite', (store) => {
      const version = store.get(['generation', user]);
      const lease = owner ? store.get(['delivery', user, 'preparing', client]) : null;
      const current = store.get(key);
      current.onsuccess = () => {
        if ((version.result ?? 0) !== generation || (lease && lease.result?.owner !== owner))
          return;
        winner = current.result?.sealed ?? sealed;
        if (!current.result) store.add({ sealed, expires: Date.now() + 3 * 86400000 }, key);
      };
      return current;
    });
    if (!winner) throw new ChatSessionChanged();
    return winner;
  }

  async putIfMissing(key: string[], value: unknown, canInsert?: () => boolean) {
    await this.request('readwrite', (store) => {
      const current = store.get(key);
      current.onsuccess = () => {
        if (current.result === undefined && (canInsert?.() ?? true)) store.add(value, key);
      };
      return current;
    });
  }

  // Ciphertext from an uncommitted upload is unreadable from Storage by
  // design. Keep a bounded local copy beside the encrypted outbox.
  async pruneUploads() {
    await this.request('readwrite', (store) => {
      const cursor = store.openCursor(IDBKeyRange.bound(['upload'], ['upload', []]));
      cursor.onsuccess = () => {
        const item = cursor.result;
        if (!item) return;
        if (!(item.value.expires > Date.now())) item.delete();
        item.continue();
      };
      return cursor;
    });
  }

  async current<T>(key: string[]) {
    return (await this.get<KeyVersion<T>[]>(key))?.[0]?.value;
  }
  get<T>(key: string[]) {
    return this.request<T | undefined>('readonly', (s) => s.get(key));
  }
  put(key: string[], value: unknown) {
    return this.request<void>('readwrite', (s) => s.put(value, key));
  }
  delete(key: string[]) {
    return this.request<void>('readwrite', (s) => s.delete(key));
  }
}

@Injectable({ providedIn: 'root' })
export class SealedChatService {
  private readonly auth = inject(AuthService);
  private readonly data = inject(ChatData);
  private readonly db = inject(SUPABASE);
  private readonly store = inject(ChatKeyStore);
  private readonly delivery = inject(DeliveryService);
  readonly revision = signal(0);
  readonly recoveryRevision = signal(0);
  private readonly enrolling = new Map<string, Promise<void>>();
  // Readers can mount before the first roster lookup finishes.
  readonly readerRevision = signal(0);
  // A contact check changes trust labels, not access to our private keys.
  readonly verificationRevision = signal(0);
  private readonly snapshots = new WeakMap<
    KeyStatus,
    { user: string; channel: string; directory: Directory }
  >();
  private readonly directories = new Map<string, Directory>();

  // Other tabs may still have a decrypted file or an open viewer. Broadcast
  // only an invalidation, never key material. Frozen pages recheck on resume.
  private readonly changes =
    typeof BroadcastChannel === 'undefined' ? null : new BroadcastChannel('gg-chat-keys');
  private keyMarker(name = 'gg-chat-keys-version') {
    try {
      return localStorage.getItem(name);
    } catch {
      return undefined;
    }
  }
  private seen = this.keyMarker();
  private recoveryMarker = this.keyMarker('gg-chat-recovery-version');
  private verifiedMarker = this.keyMarker('gg-chat-checks-version');
  constructor() {
    if (typeof indexedDB !== 'undefined') void this.store.pruneUploads().catch(() => {});
    const invalidate = (event?: MessageEvent) => {
      if (event?.data === 'recovery') {
        this.recoveryMarker = this.keyMarker('gg-chat-recovery-version');
        this.recoveryRevision.update((v) => v + 1);
        return;
      }
      if (event?.data === 'verified') {
        this.verifiedMarker = this.keyMarker('gg-chat-checks-version');
        this.verificationRevision.update((v) => v + 1);
        return;
      }
      this.seen = this.keyMarker();
      this.revision.update((v) => v + 1);
    };
    const resume = () => {
      if (document.visibilityState !== 'visible') return;
      const marker = this.keyMarker();
      if (marker === undefined || marker !== this.seen) invalidate();
      const recovery = this.keyMarker('gg-chat-recovery-version');
      if (recovery !== this.recoveryMarker) {
        this.recoveryMarker = recovery;
        this.recoveryRevision.update((v) => v + 1);
      }
      const verified = this.keyMarker('gg-chat-checks-version');
      if (verified !== this.verifiedMarker) {
        this.verifiedMarker = verified;
        this.verificationRevision.update((v) => v + 1);
      }
    };
    this.changes?.addEventListener('message', invalidate);
    document.addEventListener('visibilitychange', resume);
    inject(DestroyRef).onDestroy(() => {
      this.changes?.close();
      document.removeEventListener('visibilitychange', resume);
    });
  }

  private changed() {
    try {
      this.seen = crypto.randomUUID();
      localStorage.setItem('gg-chat-keys-version', this.seen);
    } catch {
      /* BroadcastChannel also works when localStorage is unavailable. */
    }
    this.revision.update((v) => v + 1);
    this.changes?.postMessage('changed');
  }

  private check(user: string) {
    if (!user || this.auth.user()?.id !== user) throw new ChatSessionChanged();
  }
  private async authorization(user: string) {
    this.check(user);
    const token = await this.data.senderAuthorization(user);
    this.check(user);
    return token;
  }
  private identity(user: string) {
    this.check(user);
    return this.store.current<Identity>(['identity', user]);
  }
  private async backup(user: string): Promise<Backup | null> {
    const token = await this.authorization(user);
    const { data, error } = await this.db
      .rpc('chat_key_backup')
      .abortSignal(AbortSignal.timeout(15000))
      .setHeader('Authorization', token);
    if (error) throw error;
    this.check(user);
    if (data === null) return null;
    const saved = data as unknown as Backup;
    if (!saved?.keys || !saved.backup) throw new Error('Invalid chat key response');
    return saved;
  }

  private async identityGuard(user: string) {
    this.check(user);
    const revision = this.revision();
    const marker = this.keyMarker();
    const checkCurrent = () => {
      this.check(user);
      if (this.revision() !== revision || this.keyMarker() !== marker)
        throw new Error('Local chat keys changed. Refresh first.');
    };
    const generation = (await this.store.get<number>(['generation', user])) ?? 0;
    const fence = generation
      ? await this.store.get<SignedOutSession>(['signed-out-session', user])
      : undefined;
    if (fence && (await this.auth.chatSessionId()) === fence.id) throw new ChatSessionChanged();
    checkCurrent();
    return { generation, canEnroll: !generation || !!fence?.mayEnroll, checkCurrent };
  }

  /** First registration only. New devices must restore an existing account key. */
  ensureChatKey(user: string): Promise<void> {
    const current = this.enrolling.get(user);
    if (current) return current;
    const task = this.enroll(user).finally(() => this.enrolling.delete(user));
    this.enrolling.set(user, task);
    return task;
  }

  private async enroll(user: string) {
    const { generation, canEnroll, checkCurrent } = await this.identityGuard(user);
    // An explicit Forget is never an invitation to register another identity.
    if (!canEnroll || (await this.identity(user))) return;
    let published = await this.backup(user);
    let first = await this.store.get<FirstKey>(['enrollment', user]);
    checkCurrent();
    if (published && !first) return;
    const {
      createIdentity,
      fingerprint,
      protectRecovery,
      readRecovery,
      restoreIdentity,
      rotationHash,
    } = await import('./sealed.crypto');
    if (!first) {
      const { identity, backup, code } = await createIdentity(user);
      const print = await fingerprint(user, identity.keys);
      const wrapped = await protectRecovery(user, identity.keys, code);
      checkCurrent();
      await this.store.stageFirst(user, generation, { identity, backup, print, wrapped });
      first = await this.store.get<FirstKey>(['enrollment', user]);
      checkCurrent();
      if (!first) return;
    }
    const { identity, backup, print, wrapped } = first;
    if (!published) {
      // Check the persisted code and the actual backup together, including
      // both private keys. An unsupported browser must fail before publication.
      const code = await readRecovery(user, identity, wrapped);
      const restored = await restoreIdentity(user, identity.keys, backup, code);
      if (
        (await fingerprint(user, identity.keys)) !== print ||
        restored.rotationSecret !== identity.rotationSecret
      )
        throw new Error('Invalid local chat key');
      const hash = await rotationHash(identity.rotationSecret);
      const token = await this.authorization(user);
      checkCurrent();
      // No replacement proof or expected key is ever supplied on this path.
      // Another tab/device can win, and a lost response may have committed.
      try {
        await this.db
          .rpc('chat_key_set', {
            p_keys: identity.keys as unknown as Json,
            p_backup: backup,
            p_rotation_hash: hash,
          })
          .abortSignal(AbortSignal.timeout(15000))
          .setHeader('Authorization', token);
      } catch {
        // Only a matching account backup below authorizes installation.
      }
      checkCurrent();
      published = await this.backup(user);
      if (!published) throw new Error('Chat key setup could not be confirmed');
    }
    const registered = await fingerprint(user, published.keys);
    checkCurrent();
    if (registered !== print) {
      await this.store.discardSetup(user, print);
      return;
    }
    if (published.backup !== backup) throw new Error('Chat backup changed');
    await this.store.remember(['identity', user], identity, print, generation, { print, wrapped });
    this.changed();
  }

  async localRecoveryPrint(user: string): Promise<string | null> {
    this.check(user);
    const pending = await this.store.get<LocalRecovery>(['recovery', user]);
    if (!pending) return null;
    const identity = await this.identity(user);
    const { fingerprint } = await import('./sealed.crypto');
    const matches = identity && (await fingerprint(user, identity.keys)) === pending.print;
    this.check(user);
    return matches ? pending.print : null;
  }

  private async pendingCode(user: string, print: string) {
    const { checkCurrent } = await this.identityGuard(user);
    const identity = await this.identity(user);
    const pending = await this.store.get<LocalRecovery>(['recovery', user]);
    const { fingerprint } = await import('./sealed.crypto');
    if (
      !identity ||
      !pending ||
      pending.print !== print ||
      (await fingerprint(user, identity.keys)) !== print
    )
      throw new Error('Recovery code unavailable');
    // A replacement on another device invalidates this browser's original
    // recovery code. Check again at disclosure and at acknowledgement.
    const published = await this.backup(user);
    if (!published || (await fingerprint(user, published.keys)) !== print)
      throw new RecoveryKeyChanged();
    checkCurrent();
    return { identity, pending, checkCurrent };
  }

  async revealRecovery(user: string, print: string) {
    const revision = this.recoveryRevision();
    const { identity, pending, checkCurrent } = await this.pendingCode(user, print);
    const { readRecovery } = await import('./sealed.crypto');
    const code = await readRecovery(user, identity, pending.wrapped);
    const latest = await this.store.get<LocalRecovery>(['recovery', user]);
    checkCurrent();
    if (revision !== this.recoveryRevision() || latest?.wrapped !== pending.wrapped)
      throw new Error('Recovery code unavailable');
    return code;
  }

  async confirmRecovery(user: string, print: string) {
    const { checkCurrent } = await this.pendingCode(user, print);
    checkCurrent();
    await this.store.clearRecovery(user, print);
    this.recoveryRevision.update((v) => v + 1);
    try {
      this.recoveryMarker = crypto.randomUUID();
      localStorage.setItem('gg-chat-recovery-version', this.recoveryMarker);
    } catch {
      /* Other tabs also receive the broadcast. */
    }
    this.changes?.postMessage('recovery');
  }

  async prepare(user: string, expected: string | null) {
    const { generation, checkCurrent } = await this.identityGuard(user);
    const previous = await this.backup(user);
    const { createIdentity, fingerprint, rotationHash } = await import('./sealed.crypto');
    if ((previous ? await fingerprint(user, previous.keys) : null) !== expected)
      throw new Error('Keys changed. Refresh first.');
    const replacementSecret = async () => {
      if (!previous) return undefined;
      const current = await this.identity(user);
      if (!current?.rotationSecret || (await fingerprint(user, current.keys)) !== expected)
        throw new Error('Restore your current chat key or replace it from a device that has it.');
      return current.rotationSecret;
    };
    await replacementSecret();
    const { identity, backup, code } = await createIdentity(user);
    const [hash, print] = await Promise.all([
      rotationHash(identity.rotationSecret),
      fingerprint(user, identity.keys),
    ]);
    checkCurrent();
    return {
      code,
      save: async () => {
        checkCurrent();
        const token = await this.authorization(user);
        const proof = await replacementSecret();
        checkCurrent();
        const { error } = await this.db
          .rpc('chat_key_set', {
            p_keys: identity.keys as unknown as Json,
            p_backup: backup,
            p_rotation_hash: hash,
            ...(previous
              ? { p_expected: previous.keys as unknown as Json, p_rotation_secret: proof }
              : {}),
          })
          .setHeader('Authorization', token);
        if (error) throw error;
        checkCurrent();
        await this.store.remember(['identity', user], identity, print, generation);
        this.changed();
      },
    };
  }

  readonly history = new ChatHistoryData(this.db, (user) => this.authorization(user));
  readonly progress = signal<{
    user: string;
    state: 'saving' | 'saved' | 'partial' | 'failed';
  } | null>(null);
  private historyTask?: { user: string; revision: number; at: number };

  async inspectRecovery(user: string): Promise<KeyStatus> {
    const own = await this.identity(user);
    const saved = await this.backup(user);
    const { fingerprint } = await import('./sealed.crypto');
    const expected = saved ? await fingerprint(user, saved.keys) : null;
    const unlocked = !!own && (await fingerprint(user, own.keys)) === expected;
    const pending = await this.store.get<FirstKey>(['enrollment', user]);
    const recoveryPending = unlocked && !!(await this.localRecoveryPrint(user));
    this.check(user);
    return {
      unlocked,
      registered: !!saved,
      expected,
      fingerprint: unlocked ? expected : null,
      peers: [],
      recoveryPending,
      setupPending: !own && !!pending,
      archiveUnlocked: unlocked && !!own?.archivePrivate,
    };
  }

  // Validate a manually supplied code before the user creates a credential.
  // The returned proof lives only in this dialog and expires with the identity.
  async validateHistoryCode(user: string, print: string, supplied: string) {
    const session = this.auth.generation();
    const guard = await this.identityGuard(user);
    const saved = await this.backup(user);
    const own = await this.identity(user);
    const { fingerprint, restoreIdentity } = await import('./sealed.crypto');
    if (
      !own ||
      !saved ||
      (await fingerprint(user, saved.keys)) !== print ||
      (await fingerprint(user, own.keys)) !== print
    )
      throw new RecoveryKeyChanged();
    const code = supplied.trim();
    const restored = await restoreIdentity(user, saved.keys, saved.backup, code);
    if (restored.rotationSecret !== own.rotationSecret) throw new RecoveryKeyChanged();
    guard.checkCurrent();
    return () => {
      guard.checkCurrent();
      if (session !== this.auth.generation()) throw new ChatSessionChanged();
      return code;
    };
  }

  async enableHistory(
    user: string,
    print: string,
    validated: (() => string) | null,
    credential: () => Promise<PasskeyResult>,
    active: () => boolean,
  ) {
    if (!active()) throw new ChatSessionChanged();
    const suppliedCode = validated?.();
    const guard = this.identityGuard(user);
    // Start the authenticator in the click's user activation. A changed
    // account, explicit Forget or concurrent registration invalidates this work.
    const session = this.auth.generation();
    const [context, passkey] = await Promise.all([guard, credential()]);
    const check = () => {
      if (!active() || this.auth.generation() !== session) throw new ChatSessionChanged();
      context.checkCurrent();
    };
    try {
      check();
      const own = await this.identity(user);
      const saved = await this.backup(user);
      const { fingerprint, restoreIdentity } = await import('./sealed.crypto');
      if (
        !own ||
        !saved ||
        (await fingerprint(user, saved.keys)) !== print ||
        (await fingerprint(user, own.keys)) !== print
      )
        throw new RecoveryKeyChanged();
      const code = suppliedCode ?? (await this.revealRecovery(user, print));
      const { createHistoryBackup, archivePrivate, passkeyCode } = await import('./history.crypto');
      const backup = await createHistoryBackup(user, own, code, passkey);
      const recovered = await passkeyCode(user, print, backup, passkey);
      const restored = await restoreIdentity(user, saved.keys, saved.backup, recovered);
      if (restored.rotationSecret !== own.rotationSecret) throw new RecoveryKeyChanged();
      const archive = await archivePrivate(user, saved.keys, backup, recovered);
      check();
      await this.history.enable(user, own, backup, check);
      check();
      await this.store.attachArchive(user, print, context.generation, archive);
      this.changed();
      void this.maintainHistory(user, true);
    } finally {
      passkey.key.fill(0);
    }
  }

  async restorePasskey(
    user: string,
    print: string,
    backup: HistoryBackup,
    credential: () => Promise<PasskeyResult>,
    active: () => boolean,
  ) {
    const session = this.auth.generation();
    const [guard, passkey] = await Promise.all([this.identityGuard(user), credential()]);
    try {
      const { passkeyCode } = await import('./history.crypto');
      const code = await passkeyCode(user, print, backup, passkey);
      const check = () => {
        if (!active() || this.auth.generation() !== session) throw new ChatSessionChanged();
        guard.checkCurrent();
      };
      check();
      await this.restore(user, code, backup, check);
    } finally {
      passkey.key.fill(0);
    }
  }

  async maintainHistory(user: string, force = false) {
    const revision = this.revision();
    const last = this.historyTask;
    if (
      last?.user === user &&
      last.revision === revision &&
      (last.at === Infinity || (!force && Date.now() - last.at < 3600000))
    )
      return;
    const task = { user, revision, at: Infinity };
    this.historyTask = task;
    const current = () =>
      this.auth.user()?.id === user && revision === this.revision() && this.historyTask === task;
    const check = () => {
      if (!current()) throw new ChatSessionChanged();
    };
    try {
      const identity = await this.identity(user);
      if (!identity) return;
      const backup = await this.history.status(user);
      check();
      if (!backup) return;
      this.progress.set({ user, state: 'saving' });
      const channels = new Set<string>();
      const missed = await this.history.backfill(
        user,
        identity,
        backup,
        check,
        async (row, access) => {
          if (row.sender_id !== user && !channels.has(row.channel_id)) {
            await this.inspect(user, row.channel_id);
            channels.add(row.channel_id);
          }
          check();
          const opened = await this.open(user, row, access);
          if (opened.earlierKey) throw new Error('Previous key');
        },
      );
      check();
      this.progress.set({ user, state: missed ? 'partial' : 'saved' });
    } catch {
      if (current()) this.progress.set({ user, state: 'failed' });
      task.at = Date.now() - 3500000;
    } finally {
      if (task.at === Infinity) task.at = Date.now();
    }
  }

  async restore(user: string, code: string, history?: HistoryBackup | null, active?: () => void) {
    const { generation, checkCurrent } = await this.identityGuard(user);
    const saved = await this.backup(user);
    if (!saved) throw new Error('No recovery available.');
    const { restoreIdentity, fingerprint } = await import('./sealed.crypto');
    const identity = await restoreIdentity(user, saved.keys, saved.backup, code.trim());
    const print = await fingerprint(user, identity.keys);
    if (history) {
      const { archivePrivate } = await import('./history.crypto');
      identity.archivePrivate = await archivePrivate(user, saved.keys, history, code);
    }
    const current = await this.identity(user);
    active?.();
    checkCurrent();
    if (current && (await fingerprint(user, current.keys)) === print && identity.archivePrivate) {
      active?.();
      checkCurrent();
      await this.store.attachArchive(user, print, generation, identity.archivePrivate);
    } else {
      active?.();
      checkCurrent();
      await this.store.remember(['identity', user], identity, print, generation);
    }
    this.changed();
  }

  async localKeyState(user: string) {
    this.check(user);
    const state = await this.store.localKeyState(user);
    this.check(user);
    return state;
  }

  async forget(user: string, expected?: LocalChatKeyState): Promise<boolean> {
    this.check(user);
    const sessionId = expected ? await this.auth.chatSessionId() : null;
    this.check(user);
    const cleared = await this.store.forgetIdentity(user, expected, sessionId);
    if (expected && !cleared) return false;
    const draftsCleared = purgeAccountLegacyDrafts(user);
    try {
      sessionStorage.removeItem('gg-live:' + user);
    } catch {
      /* Optional storage. */
    }
    this.changed();
    await closeOtherPreviews();
    // Always remove the private material, even if the device is offline.
    if (typeof indexedDB !== 'undefined') await this.delivery.removeRetired(user).catch(() => {});
    if (!draftsCleared)
      throw new Error('Could not clear earlier drafts. Clear site data in your browser settings.');
    return true;
  }

  async hasLocalKeys(user: string): Promise<boolean> {
    const identity = await this.identity(user);
    const present = !!identity || !!(await this.store.get<FirstKey>(['enrollment', user]));
    this.check(user);
    return present;
  }

  async inspect(user: string, channel: string): Promise<KeyStatus> {
    const token = await this.authorization(user);
    const {
      data,
      error,
      status: responseStatus,
    } = await this.db
      .rpc('chat_key_roster', { p_channel_id: channel })
      .abortSignal(AbortSignal.timeout(30_000))
      .setHeader('Authorization', token);
    if (error) throw Object.assign(error, { status: responseStatus });
    const directory = data as unknown as Directory;
    if (!directory || !Object.hasOwn(directory, user)) throw new Error('Missing chat membership');
    const { fingerprint } = await import('./sealed.crypto');
    const own = await this.identity(user);
    const local = own ? await fingerprint(user, own.keys) : null;
    const registered = directory[user];
    const unlocked = !!registered && local === (await fingerprint(user, registered));
    // A public account key can outlive every enrolled browser. Surface
    // missing devices through the existing missing-recipient UI. A failed
    // lookup never permits silently omitting anyone from the audience.
    const availability =
      unlocked && Object.keys(directory).some((id) => id !== user && directory[id])
        ? await this.delivery.availability(user, channel, token).catch(() => null)
        : null;
    const previous = this.directories.get(user + ':' + channel);
    // A departed sender can be absent even on the first inspection.
    let learned = !previous || Object.keys(previous).some((id) => !Object.hasOwn(directory, id));
    const peers = await Promise.all(
      Object.keys(directory)
        .filter((id) => id !== user)
        .sort()
        .map(async (peer) => {
          const keys = directory[peer];
          const print = keys ? await fingerprint(peer, keys) : null;
          const id = pinId(user, peer);
          let pin = await this.store.current<PublicKeys>(id);
          if (unlocked && !pin && keys && print) {
            // Concurrent first reads must never replace a previously seen key.
            this.check(user);
            await this.store.putIfMissing(id, [{ value: keys, print }]);
            pin = await this.store.current<PublicKeys>(id);
            learned = true;
          }
          // Another tab may have saved the first pin while a reader was opening.
          if (pin && keys && !previous?.[peer]) learned = true;
          const changed = !!pin && !!print && (await fingerprint(peer, pin)) !== print;
          const verified =
            !!pin &&
            !!print &&
            !changed &&
            (await this.store.get<string>(verifiedId(user, peer))) === print;
          const needsDevice = !!print && availability?.[peer] === false;
          return {
            user: peer,
            fingerprint: print,
            verified,
            changed,
            ...(needsDevice ? { needsDevice } : {}),
          };
        }),
    );
    this.check(user);
    if (learned) this.readerRevision.update((v) => v + 1);
    this.directories.set(user + ':' + channel, directory);
    const setupPending = !own && !!(await this.store.get<FirstKey>(['enrollment', user]));
    const recoveryPending =
      unlocked && (await this.store.get<LocalRecovery>(['recovery', user]))?.print === local;
    this.check(user);
    const status = {
      ...(unlocked && own?.archivePrivate ? { archiveUnlocked: true } : {}),
      recoveryPending,
      setupPending,
      registered: !!registered,
      expected: registered ? await fingerprint(user, registered) : null,
      unlocked,
      fingerprint: unlocked ? local : null,
      peers,
    };
    this.snapshots.set(status, { user, channel, directory });
    return status;
  }

  async verify(user: string, peer: string, print: string, channel: string) {
    const dir = this.directories.get(user + ':' + channel);
    const keys = dir?.[peer];
    const { fingerprint } = await import('./sealed.crypto');
    if (!keys || peer === user || (await fingerprint(peer, keys)) !== print)
      throw new Error('Key changed');
    this.check(user);
    await this.store.remember(pinId(user, peer), keys, print);
    await this.store.put(verifiedId(user, peer), print);
    this.verificationRevision.update((v) => v + 1);
    try {
      this.verifiedMarker = crypto.randomUUID();
      localStorage.setItem('gg-chat-checks-version', this.verifiedMarker);
    } catch {
      /* BroadcastChannel still works without localStorage. */
    }
    this.changes?.postMessage('verified');
  }

  // The server compares the complete roster again at dispatch, including offline retries.
  private async recipients(user: string, channel: string, status: KeyStatus) {
    const identity = await this.identity(user);
    // A concurrent dialog or roster refresh must never expand a confirmed audience.
    const snapshot = this.snapshots.get(status);
    if (!snapshot || snapshot.user !== user || snapshot.channel !== channel)
      throw new Error('Refresh chat keys');
    const { directory } = snapshot;
    if (!identity || !directory?.[user]) throw new Error('Set up encryption first');
    const { fingerprint } = await import('./sealed.crypto');
    const roster: Roster = Object.create(null);
    for (const [id, keys] of Object.entries(directory)) {
      if (!keys || status.peers.some((p) => p.user === id && p.needsDevice)) continue;
      const pin =
        user === id ? identity.keys : await this.store.current<PublicKeys>(pinId(user, id));
      if (!pin || (await fingerprint(id, pin)) !== (await fingerprint(id, keys)))
        throw new Error('Check the chat keys');
      roster[id] = keys;
    }
    this.check(user);
    // The full snapshot travels to the RPC. A registration while sending
    // invalidates this envelope even when the member had no key at first.
    return { identity, roster, directory };
  }

  async encrypt(
    binding: Binding,
    text: string,
    media: MediaInput[],
    size: number | null,
    timer: number | null,
    status: KeyStatus,
    options: MessageOptions & { queueOffline?: boolean; gamble?: GambleSetup } = {},
  ): Promise<SealedPayload> {
    if (
      containsChatKey(text) ||
      (!text.trim() && !media.length && !options.location) ||
      media.length > 2
    )
      throw new Error('Invalid message');
    const user = binding.sender_id;
    const { identity, roster, directory } = await this.recipients(user, binding.channel_id, status);
    const { sealFile } = await import('./sealed.crypto');
    const files: FileInfo[] = [];
    const encrypted: Blob[] = [];
    for (const [index, pick] of media.entries()) {
      const input = pick.audio ?? pick.video ?? pick.photo!;
      const video = pick.video,
        audio = pick.audio;
      const mime = input.blob.type.split(';')[0].toLowerCase();
      if (!mimePattern.test(mime)) throw new Error('Unsupported media');
      const path = filePath(binding, index);
      const { key, blob } = await sealFile(input.blob, path);
      await this.authorization(user);
      encrypted.push(blob);
      // The storage SDK does not accept an abort signal for uploads. Stop
      // waiting after two minutes. Late, unattached files expire in cleanup.
      let timerId: ReturnType<typeof setTimeout> | undefined;
      try {
        const { error } = await Promise.race([
          this.db.storage.from('chat-sealed').upload(path, blob, {
            contentType: 'application/octet-stream',
            upsert: false,
          }),
          new Promise<never>((_, reject) => {
            timerId = setTimeout(() => reject(new Error('Attachment upload timed out')), 120_000);
          }),
        ]);
        if (error) throw error;
      } finally {
        clearTimeout(timerId);
      }
      files.push({
        path,
        key,
        mime,
        w: video?.width ?? pick.photo?.width ?? 0,
        h: video?.height ?? pick.photo?.height ?? 0,
        duration: audio?.duration ?? video?.duration,
        poster: video?.poster,
        peaks: audio?.peaks,
      });
    }
    this.check(user);
    const { fingerprint } = await import('./sealed.crypto');
    const audience = Object.fromEntries(
      await Promise.all(
        Object.entries(roster).map(
          async ([id, keys]) => [id, await fingerprint(id, keys)] as const,
        ),
      ),
    );
    const { queueOffline: _local, gamble, ...messageOptions } = options;
    const photo =
      !options.viewOnce &&
      !options.forwarded &&
      files.length > 0 &&
      files.every((file) => file.mime.startsWith('image/'));
    if (
      gamble &&
      (timer ||
        options.location ||
        options.viewOnce ||
        options.forwarded ||
        !files.length ||
        files.some((file) => file.mime.startsWith('audio/')) ||
        [gamble.question, gamble.option_a, gamble.option_b].some(
          (value) => containsChatKey(value) || isEncryptedText(value),
        ))
    )
      throw new Error('Invalid gamble');
    const scoring = gamble
      ? await this.encryptDraft(identity, user, this.gameBinding(binding), JSON.stringify(gamble))
      : undefined;
    const content = { ...messageOptions, text, files, size, audience };
    validateContent(content, binding);
    // During an outage, save a distinct self-only local draft. It is
    // converted to a delivery envelope before the send RPC, never uploaded.
    let sealed: string;
    try {
      sealed = await this.delivery.seal(identity, roster, directory, binding, content, timer);
    } catch (e) {
      const { status: responseStatus, code } = (e ?? {}) as { status?: number; code?: string };
      if (
        !options.queueOffline ||
        code ||
        !(
          responseStatus === 0 ||
          responseStatus === 408 ||
          (responseStatus ?? 0) >= 500 ||
          (typeof navigator !== 'undefined' && !navigator.onLine)
        )
      )
        throw e;
      const { sealMessage } = await import('./sealed.crypto');
      this.check(user);
      sealed =
        'local:' + (await sealMessage(identity, { [user]: identity.keys }, binding, content));
    }

    this.check(user);
    const expires = Date.now() + (timer ?? 3 * 86400) * 1000;
    await Promise.all(
      files.map((file, i) =>
        this.store.put(['upload', user, file.path], { blob: encrypted[i], expires }),
      ),
    );
    this.check(user);
    return {
      sealed,
      roster: directory,
      paths: files.map((f) => f.path),
      visual: files.some((f) => !f.mime.startsWith('audio/')),
      photo,
      ...(scoring ? { gamble: scoring } : {}),
      deadline: chatNow() + (timer ?? 86400) * 1000,
    };
  }

  releaseUploads(row: Message) {
    if (!row.sender_id || !row.client_id || !isSealed(row)) return;
    void this.store.delete(['delivery', row.sender_id, 'queued', row.client_id]).catch(() => {});
    const paths = (row.payload as unknown as SealedPayload).paths;
    if (!Array.isArray(paths)) return;
    for (const path of paths) {
      void this.store.delete(['upload', row.sender_id, path]).catch(() => {
        /* Pruned on next startup. */
      });
    }
  }

  async recover(user: string, row: Message): Promise<{ text: string; media: MediaInput[] }> {
    if (user !== row.sender_id) throw new ChatSessionChanged();
    return this.copyMedia(user, await this.open(user, row));
  }

  async copyMedia(user: string, item: Opened): Promise<{ text: string; media: MediaInput[] }> {
    const media = await Promise.all(
      item.files.map(async (file): Promise<MediaInput> => {
        const blob = await this.download(user, file);
        if (file.mime.startsWith('audio/'))
          return {
            audio: {
              blob,
              duration: file.duration!,
              peaks: file.peaks!,
              ext: file.mime === 'audio/webm' ? 'webm' : file.mime === 'audio/ogg' ? 'ogg' : 'm4a',
            },
          };
        const dimensions = { blob, width: file.w, height: file.h };
        if (file.mime.startsWith('video/'))
          return {
            video: {
              ...dimensions,
              duration: file.duration!,
              poster: file.poster!,
              ext: file.mime === 'video/webm' ? 'webm' : 'mp4',
            },
          };
        return { photo: { ...dimensions, ext: file.mime === 'image/webp' ? 'webp' : 'jpg' } };
      }),
    );
    this.check(user);
    return { text: item.text, media };
  }

  // Serializing saves also prevents a slow encryption from restoring a sent draft.
  private drafts = Promise.resolve();
  private async encryptDraft(
    identity: Identity,
    user: string,
    channel: string,
    text: string,
    readers?: DraftReaders,
  ) {
    const { sealMessage } = await import('./sealed.crypto');
    return sealMessage(
      identity,
      { [user]: identity.keys },
      { sender_id: user, channel_id: channel, client_id: 'draft', reply_to: null },
      { text, readers },
    );
  }

  saveDraft(user: string, channel: string, text: string, readers?: DraftReaders) {
    const key = ['draft', user, channel];
    this.drafts = this.drafts
      .then(async () => {
        this.check(user);
        if (!text.trim() || containsChatKey(text)) {
          await this.store.delete(key);
        } else {
          const identity = await this.identity(user);
          if (!identity) return;
          const body = await this.encryptDraft(identity, user, channel, text, readers);
          this.check(user);
          await this.store.put(key, body);
        }
      })
      .catch(() => {
        /* Never fall back to a plaintext draft. */
      });
  }

  // Capture the exact ciphertext when Send is tapped. A later edit (even
  // from another tab) has fresh ciphertext and survives the atomic delete.
  submittedDraft(user: string, channel: string, text: string) {
    const key = ['draft', user, channel];
    return this.drafts
      .then(async () => {
        const body = await this.store.get<string>(key);
        if (body && (await this.decryptDraft(user, channel, body)).text === text) return body;
        return undefined;
      })
      .catch(() => undefined);
  }

  clearSubmittedDraft(user: string, channel: string, ciphertext: string) {
    this.drafts = this.drafts
      .then(() => this.store.deleteMatching(['draft', user, channel], ciphertext))
      .catch(() => {
        /* Draft persistence is optional. */
      });
    return this.drafts;
  }

  // A definite refusal returns ownership to the editor. Never replace a draft
  // another tab wrote while this request was pending.
  restoreRefusedDraft(user: string, channel: string, ciphertext: string) {
    this.drafts = this.drafts
      .then(() => this.store.putIfMissing(['draft', user, channel], ciphertext))
      .catch(() => {
        /* The editor retains the unsent text. */
      });
    return this.drafts;
  }

  async readDraft(user: string, channel: string, submitted?: ReadonlySet<string>): Promise<string> {
    return (await this.readComposerDraft(user, channel, submitted)).text;
  }

  async readComposerDraft(
    user: string,
    channel: string,
    submitted?: ReadonlySet<string>,
  ): Promise<ComposerDraft> {
    await this.drafts;
    const body = await this.store.get<string>(['draft', user, channel]);
    return body && !submitted?.has(body) ? this.decryptDraft(user, channel, body) : { text: '' };
  }

  hasLegacyDraft(user: string, channel: string): boolean {
    if (this.auth.user()?.id !== user) return false;
    const text = readLegacyDraft(user, channel);
    return !!text.trim() && !containsChatKey(text);
  }

  restoreLegacyDraft(
    user: string,
    channel: string,
    active = () => true,
    readers?: DraftReaders,
  ): Promise<string> {
    const read = this.drafts.then(async () => {
      const { checkCurrent } = await this.identityGuard(user);
      const key = ['draft', user, channel];
      const legacy = readLegacyDraft(user, channel);
      if (!active() || !legacy.trim() || containsChatKey(legacy)) return '';
      if ((await this.store.get<string>(key)) !== undefined) return '';
      const identity = await this.identity(user);
      if (!identity) return '';
      const encrypted = await this.encryptDraft(identity, user, channel, legacy, readers);
      await this.store.putIfMissing(key, encrypted, () => {
        try {
          checkCurrent();
          return active() && readLegacyDraft(user, channel) === legacy;
        } catch {
          return false;
        }
      });
      if ((await this.store.get<string>(key)) !== encrypted) return '';
      checkCurrent();
      if (!active()) return '';
      clearMatchingLegacyDraft(user, channel, legacy);
      return legacy;
    });
    this.drafts = read.then(
      () => {},
      () => {},
    );
    return read;
  }

  private async decryptDraft(user: string, channel: string, body: string) {
    this.check(user);
    const revision = this.revision();
    const marker = this.keyMarker();
    const identities = await this.store.get<KeyVersion<Identity>[]>(['identity', user]);
    if (!identities?.length) throw new Error('Restore your key');
    const binding = { sender_id: user, channel_id: channel, client_id: 'draft', reply_to: null };
    const { openMessage } = await import('./sealed.crypto');
    for (const { value: identity } of identities) {
      let value: ComposerDraft | null;
      try {
        value = (await openMessage(
          identity,
          user,
          identity.keys,
          binding,
          body,
        )) as ComposerDraft | null;
      } catch {
        continue;
      }
      this.check(user);
      if (revision !== this.revision() || marker !== this.keyMarker())
        throw new Error('Keys changed. Refresh first.');
      if (typeof value?.text === 'string') return value;
    }
    throw new Error('Cannot open this draft');
  }

  private async prepareQueued(
    row: Message,
    directory: Directory,
    stillQueued?: () => boolean | Promise<boolean>,
  ) {
    const user = row.sender_id!,
      client = row.client_id!;
    const { generation, checkCurrent } = await this.identityGuard(user);
    const key = ['delivery', user, 'queued', client];
    const checkDeadline = () => {
      if (chatNow() >= (row.payload as unknown as SealedPayload).deadline)
        throw new ChatRetryExpired();
    };
    const prepare = async (owner?: string) => {
      checkDeadline();
      checkCurrent();
      if (stillQueued && !(await stillQueued())) return null;
      checkCurrent();
      const current = await this.store.get<{ sealed: string }>(key);
      if (current) return current.sealed;
      const sealed = await this.sealQueued(row, directory, async () => {
        if (owner && !(await this.store.preparationLease(user, client, owner, 'renew')))
          throw new ChatSessionChanged();
        checkDeadline();
        checkCurrent();
        if (stillQueued && !(await stillQueued())) throw new ChatSessionChanged();
        checkCurrent();
        checkDeadline();
      });
      checkCurrent();
      const winner = await this.store.publishQueued(user, client, generation, sealed, owner);
      checkCurrent();
      return winner;
    };

    // Hold ownership from the winner check through publication. A second tab
    // must not spend another one-use allocation while the first is sealing.
    if (navigator.locks)
      return navigator.locks.request('gg-prepare:' + user + ':' + client, () => prepare());
    const owner = crypto.randomUUID();
    const lease = (op: 'acquire' | 'release') =>
      this.store.preparationLease(user, client, owner, op);
    while (!(await lease('acquire'))) {
      checkCurrent();
      if (stillQueued && !(await stillQueued())) return null;
      checkDeadline();
      await new Promise((resolve) => setTimeout(resolve, 200));
    }
    try {
      return await prepare(owner);
    } finally {
      await lease('release').catch(() => false);
    }
  }

  private async sealQueued(row: Message, directory: Directory, beforeClaim: () => Promise<void>) {
    const user = row.sender_id!,
      client = row.client_id!;
    const identity = await this.identity(user);
    if (!identity) throw new ChatSessionChanged();
    const content = await this.open(user, row);
    const roster: Roster = Object.create(null);
    const { fingerprint } = await import('./sealed.crypto');
    for (const [id, keys] of Object.entries(directory)) {
      if (!keys || !Object.hasOwn(content.audience ?? {}, id)) continue;
      const pin =
        id === user ? identity.keys : await this.store.current<PublicKeys>(pinId(user, id));
      const print = await fingerprint(id, keys);
      if (!pin || (await fingerprint(id, pin)) !== print || content.audience?.[id] !== print)
        throw new Error('Review chat keys');
      roster[id] = keys;
    }
    if (!roster[user] || Object.keys(roster).length !== Object.keys(content.audience ?? {}).length)
      throw new Error('Review chat audience');
    const binding = {
      channel_id: row.channel_id,
      sender_id: user,
      client_id: client,
      reply_to: row.reply_to,
    };
    return this.delivery.seal(
      identity,
      roster,
      directory,
      binding,
      content,
      row.expires_at
        ? Math.max(1, (Date.parse(row.expires_at) - Date.parse(row.created_at)) / 1000)
        : null,
      beforeClaim,
    );
  }

  // Separate from both the ordinary composer draft and the signed chat contents.
  private gameBinding(row: Pick<Message, 'channel_id' | 'client_id' | 'reply_to'>) {
    return 'gamble:' + JSON.stringify([row.channel_id, row.client_id, row.reply_to]);
  }

  async queuedGamble(user: string, row: Message): Promise<GambleSetup | undefined> {
    const snapshot = (row.payload as unknown as SealedPayload)?.gamble;
    if (snapshot === undefined) return;
    if (!row.gift || row.sender_id !== user || !snapshot) throw new ChatSessionChanged();
    const { text } = await this.decryptDraft(user, this.gameBinding(row), snapshot);
    const { question, option_a, option_b, correct } = JSON.parse(text) as GambleSetup;
    if (!question || !option_a || !option_b || (correct !== 1 && correct !== 2))
      throw new Error('Invalid gamble');
    return { question, option_a, option_b, correct };
  }

  async deliver(
    row: Message,
    stillQueued?: () => boolean | Promise<boolean>,
  ): Promise<Message | null> {
    if (!isSealed(row) || !row.sender_id || !row.client_id)
      throw new Error('Expected encrypted message');
    const { sealed, roster, paths, deadline, photo } = row.payload as unknown as SealedPayload;
    if (!Number.isFinite(deadline) || chatNow() >= deadline) throw new ChatRetryExpired();
    const wire = sealed.startsWith('local:')
      ? await this.prepareQueued(row, roster, stillQueued)
      : sealed;
    if (wire === null) return null;
    const game = await this.queuedGamble(row.sender_id, row);
    const token = await this.authorization(row.sender_id);
    if (stillQueued && !(await stillQueued())) return null;
    this.check(row.sender_id);
    if (!Number.isFinite(deadline) || chatNow() >= deadline) throw new ChatRetryExpired();
    const { data, error, status } = await this.db
      .rpc('send_sealed_message', {
        p_channel_id: row.channel_id,
        p_client_id: row.client_id,
        p_envelope: wire,
        p_roster: roster as unknown as Json,
        p_deadline: new Date(deadline).toISOString(),
        p_paths: paths,
        p_view_once: !!row.view_once,
        p_gift: !!row.gift,
        p_visual: !!(row.payload as unknown as SealedPayload).visual,
        p_photo: !!photo,
        p_gamble: game ? { ...game } : undefined,
        p_mentions: row.mentions?.length ? row.mentions : undefined,
        p_live_minutes: (row.payload as unknown as SealedPayload).liveMinutes,
        p_reply_to: row.reply_to ?? undefined,
        p_expires_in: row.expires_at
          ? Math.round((Date.parse(row.expires_at) - Date.parse(row.created_at)) / 1000)
          : undefined,
      })
      .abortSignal(AbortSignal.timeout(30_000))
      .setHeader('Authorization', token);
    if (error?.code === 'P7501') throw new ChatRetryExpired();
    if (error) throw Object.assign(error, { status });
    return data as Message;
  }

  async open(user: string, row: Message, backfill?: HistoryAccess): Promise<Opened> {
    const { sender_id, client_id, channel_id, reply_to } = row;
    if (!sender_id || !client_id || row.deleted_at || !isSealed(row))
      throw new Error('Unavailable');
    this.check(user);
    const identities = await this.store.get<KeyVersion<Identity>[]>(['identity', user]);
    if (!identities?.length) throw new Error('Restore your key');
    const pins =
      sender_id === user
        ? undefined
        : await this.store.get<KeyVersion<PublicKeys>[]>(pinId(user, sender_id));
    // Never use historical metadata in place of a saved key, or for a
    // current member. This key is for this row only and never enters a roster.
    const directory = this.directories.get(user + ':' + channel_id);
    const historical =
      sender_id !== user && !pins?.length && directory && !Object.hasOwn(directory, sender_id)
        ? (row.payload as unknown as { sender_sig?: PublicKeys['sig'] }).sender_sig
        : undefined;
    if (sender_id !== user && !pins?.length && !historical) throw new Error('Check chat keys');
    const verifiedPrint = pins
      ? await this.store.get<string>(verifiedId(user, sender_id))
      : undefined;
    const { sealed } = row.payload as unknown as SealedPayload;
    // Timed targets are hard-deleted. ON DELETE SET NULL clears the live FK,
    // while the signed original reply ID must remain usable for decryption.
    const original = (row.payload as { reply_to?: string | null }).reply_to ?? reply_to;
    if (reply_to && original !== reply_to) throw new Error('Reply mismatch');
    const binding = { sender_id, client_id, channel_id, reply_to: original };
    const { openMessage } = await import('./sealed.crypto');
    const { openDelivery, usesDeliveryKeys } = await import('./delivery.crypto');
    const pending = sender_id === user && sealed.startsWith('local:');
    // Never present a message verified under a retired key as a current one.
    // created_at is server metadata. The previous-key warning is essential.
    const created = Date.parse(row.created_at);
    let content: Opened | undefined;
    let pendingHistory = false;
    const revision = this.revision();
    verification: for (const own of identities) {
      if (own.retired && !(created <= own.retired)) continue;
      const senders = historical
        ? [{ value: { sig: historical }, retired: undefined, print: undefined }]
        : (pins ?? [{ value: own.value.keys, retired: own.retired }]);
      for (const pin of senders) {
        if (pin.retired && !(created <= pin.retired)) continue;
        try {
          const opened = (await (!pending && usesDeliveryKeys(sealed)
            ? openDelivery(
                own.value,
                user,
                pin.value,
                binding,
                sealed,
                deliveryVault,
                row.expires_at && row.id !== client_id ? Date.parse(row.expires_at) : undefined,
                !row.view_once && !row.expires_at && !row.sealed_live_until && !own.retired
                  ? (backfill ?? {
                      fetch: (digest: string) => this.history.get(user, row, revision, digest),
                    })
                  : undefined,
              )
            : openMessage(
                own.value,
                user,
                pin.value,
                binding,
                pending ? sealed.slice(6) : sealed,
              ))) as Opened;
          content = {
            ...opened,
            earlierKey: !!(own.retired || pin.retired),
            historicalSender: !!historical,
            unverified:
              !!historical ||
              (!!pins && (!verifiedPrint || !('print' in pin) || pin.print !== verifiedPrint)),
          };
          break verification;
        } catch (error) {
          if (error instanceof MessageNotShared) throw error;
          if (error instanceof HistoryUnavailable) pendingHistory = true;
          /* Try the next locally verified historical key. */
        }
      }
    }
    if (!content && pendingHistory) throw new HistoryUnavailable();
    if (!content) throw new Error('Cannot open this message');
    if ((content.version ?? 0) !== ((row.payload as { version?: number }).version ?? 0))
      throw new Error('Wrong message version');
    validateContent(content, binding);
    // Opening policy is part of the signed content. Never render a
    // disappearing photo inline if a stale row lost its view-once flag.
    if (!!content.viewOnce !== !!row.view_once) throw new Error('Photo policy changed');
    this.check(user);
    return content;
  }

  // Location shares and forwards are separate actions and never consume
  // the current editor, its draft or a pending reply.
  async post(
    user: string,
    channel: string,
    status: KeyStatus,
    text: string,
    media: MediaInput[],
    options: MessageOptions,
    liveMinutes?: 15 | 60,
    active = () => true,
  ): Promise<Message> {
    const binding = {
      sender_id: user,
      channel_id: channel,
      reply_to: null,
      client_id: crypto.randomUUID(),
    };
    const revision = this.revision();
    const payload = await this.encrypt(binding, text, media, null, null, status, options);
    if (liveMinutes) payload.liveMinutes = liveMinutes;
    const row = { ...binding, kind: 'user', payload } as unknown as Message;
    try {
      if (!active() || revision !== this.revision()) throw new ChatSessionChanged();
      const saved = await this.deliver(row, () => active() && revision === this.revision());
      if (!saved) throw new ChatSessionChanged();
      return saved;
    } finally {
      this.releaseUploads(row);
    }
  }

  // Keep the original encrypted audience inside the signed message. Revisions
  // can lose recipients but never disclose old text/files to a newcomer.
  async revise(
    user: string,
    row: Message,
    change: string | Spot,
    active = () => true,
  ): Promise<Message> {
    if (user !== row.sender_id || !row.client_id || !isSealed(row)) throw new ChatSessionChanged();
    const revision = this.revision();
    const prior = await this.open(user, row);
    const live = typeof change !== 'string';
    if (
      !prior.audience ||
      prior.earlierKey ||
      !!prior.location !== live ||
      !!row.sealed_live_until !== live
    )
      throw new Error('This message cannot be updated.');
    if (
      typeof change === 'string' &&
      (containsChatKey(change) || (!change.trim() && !prior.files.length))
    )
      throw new Error('Invalid message');
    const status = await this.inspect(user, row.channel_id);
    const { identity, roster, directory } = await this.recipients(user, row.channel_id, status);
    const { fingerprint } = await import('./sealed.crypto');
    const audience: Record<string, string> = Object.create(null);
    for (const [id, keys] of Object.entries(roster)) {
      if (!Object.hasOwn(prior.audience, id)) {
        delete roster[id];
        continue;
      }
      const print = await fingerprint(id, keys);
      if (print !== prior.audience[id])
        throw new Error('A recipient changed keys. Send a new message.');
      audience[id] = print;
    }
    if (!roster[user]) throw new Error('Check your chat key.');
    if (status.peers.some((p) => p.needsDevice && Object.hasOwn(prior.audience!, p.user)))
      throw Object.assign(new Error('Wait for a recipient to refresh their keys.'), {
        code: 'P7505',
      });
    const version = prior.version ?? 0;
    const binding = {
      sender_id: user,
      channel_id: row.channel_id,
      client_id: row.client_id,
      reply_to: (row.payload as { reply_to?: string | null }).reply_to ?? row.reply_to,
    };
    const content: Opened = {
      text: live ? '' : change.trim(),
      files: prior.files,
      size: null,
      forwarded: prior.forwarded,
      mentions: prior.mentions,
      audience,
      version: version + 1,
      location: live ? change : undefined,
    };
    validateContent(content, binding);
    const sealed = await this.delivery.seal(
      identity,
      roster,
      directory,
      binding,
      content,
      row.expires_at ? Math.max(1, (Date.parse(row.expires_at) - chatNow()) / 1000) : null,
    );
    const token = await this.authorization(user);
    if (!active() || revision !== this.revision()) throw new ChatSessionChanged();
    const {
      data,
      error,
      status: responseStatus,
    } = await this.db
      .rpc('revise_sealed_message', {
        p_message_id: row.id,
        p_version: version,
        p_envelope: sealed,
        p_roster: directory as unknown as Json,
        p_live: live,
      })
      .abortSignal(AbortSignal.timeout(30_000))
      .setHeader('Authorization', token);
    if (error) throw Object.assign(error, { status: responseStatus });
    return data as Message;
  }

  async download(user: string, file: FileInfo) {
    if (!(await this.identity(user))) throw new Error('Restore your key');
    const pending = await this.store.get<{ blob: Blob; expires: number }>([
      'upload',
      user,
      file.path,
    ]);
    let data: Blob;
    if (pending && pending.expires > Date.now()) data = pending.blob;
    else {
      await this.authorization(user);
      const downloaded = await this.db.storage.from('chat-sealed').download(file.path);
      if (downloaded.error) throw downloaded.error;
      data = downloaded.data;
    }
    const { openFile } = await import('./sealed.crypto');
    const blob = await openFile(data, file.path, file.key, file.mime);
    if (!(await this.identity(user))) throw new Error('Restore your key');
    this.check(user);
    return blob;
  }
}

function validateContent(content: Opened, binding: Binding) {
  if (
    typeof content.text !== 'string' ||
    content.text.length > 4000 ||
    !Array.isArray(content.files) ||
    content.files.length > 2 ||
    ![null, 1, 2, 3].includes(content.size)
  )
    throw new Error('Invalid message');
  if (
    content.viewOnce !== undefined &&
    (content.viewOnce !== true ||
      content.text ||
      !content.files.length ||
      content.files.some((file) => !file.mime.startsWith('image/')))
  )
    throw new Error('Invalid disappearing photo');
  const spot = content.location;
  if (
    spot !== undefined &&
    (!spot ||
      content.files.length ||
      content.text ||
      !Number.isFinite(spot.lat) ||
      Math.abs(spot.lat) > 90 ||
      !Number.isFinite(spot.lng) ||
      Math.abs(spot.lng) > 180 ||
      !Number.isFinite(spot.acc) ||
      spot.acc < 0 ||
      spot.acc > 100000 ||
      typeof spot.at !== 'string' ||
      !Number.isFinite(Date.parse(spot.at)))
  )
    throw new Error('Invalid location');
  if (
    content.mentions !== undefined &&
    (!Array.isArray(content.mentions) ||
      content.mentions.length > 20 ||
      content.mentions.some((id) => typeof id !== 'string'))
  )
    throw new Error('Invalid mentions');
  if (
    content.version !== undefined &&
    (!Number.isSafeInteger(content.version) || content.version < 0)
  )
    throw new Error('Invalid version');
  let videos = 0;
  for (const [index, file] of content.files.entries()) {
    if (
      file.path !== filePath(binding, index) ||
      typeof file.mime !== 'string' ||
      !mimePattern.test(file.mime) ||
      typeof file.key !== 'string' ||
      !/^[A-Za-z0-9_-]{43}$/.test(file.key)
    )
      throw new Error('Invalid attachment');
    const audio = file.mime.startsWith('audio/'),
      video = file.mime.startsWith('video/');
    if (!audio && ![file.w, file.h].every((n) => Number.isInteger(n) && n > 0 && n <= 10000))
      throw new Error('Invalid size');
    if (
      (audio || video) &&
      (typeof file.duration !== 'number' ||
        !Number.isFinite(file.duration) ||
        file.duration < 0 ||
        file.duration > (audio ? 125 : 6))
    )
      throw new Error('Invalid duration');
    if (
      audio &&
      (content.files.length !== 1 ||
        typeof file.peaks !== 'string' ||
        !/^\d{0,64}$/.test(file.peaks))
    )
      throw new Error('Invalid voice note');
    if (video) {
      if (
        ++videos > 1 ||
        typeof file.poster !== 'string' ||
        file.poster.length > 40000 ||
        !/^data:image\/(jpeg|webp);base64,[A-Za-z0-9+/]+=*$/.test(file.poster)
      )
        throw new Error('Invalid poster');
    } else if (file.poster !== undefined) throw new Error('Unexpected image preview');
  }
}
