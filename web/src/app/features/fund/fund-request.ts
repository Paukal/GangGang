import { previewStorage } from '../../core/preview-settings';

export interface FundRequest {
  id: string;
  path: string | null;
  uploaded: boolean;
  createdAt: number;
}

export class FundJournalError extends Error {
  constructor() {
    super(
      'Could not save the retry information on this device. Check the ledger before trying again.',
    );
  }
}

const prefix = (user: string) => ['fund-request', user];

async function digest(bytes: BufferSource): Promise<string> {
  const hash = new Uint8Array(await crypto.subtle.digest('SHA-256', bytes));
  return Array.from(hash, (byte) => byte.toString(16).padStart(2, '0')).join('');
}

export async function fundRequestKey(
  user: string,
  values: readonly unknown[],
  file?: File | null,
): Promise<string[]> {
  const fileDigest = file ? await digest(await file.arrayBuffer()) : null;
  const inputDigest = await digest(new TextEncoder().encode(JSON.stringify([values, fileDigest])));
  return [...prefix(user), inputDigest];
}

async function journal<T>(run: (store: IDBObjectStore) => () => T): Promise<T> {
  try {
    return await previewStorage('readwrite', run);
  } catch {
    throw new FundJournalError();
  }
}

function newRequest(receiptClub: string | null): FundRequest {
  const id = crypto.randomUUID();
  return {
    id,
    path: receiptClub ? `${receiptClub}/${id}` : null,
    uploaded: false,
    createdAt: Date.now(),
  };
}

function accountRange(user: string): IDBKeyRange {
  const owner = prefix(user);
  return IDBKeyRange.bound(owner, [...owner, []]);
}

export type FundReservation =
  | { request: FundRequest; existing: boolean }
  | { full: string[] }
  | { changed: true; id: string | null }
  | null;

/** Read or reserve the same ID even when two tabs submit identical input simultaneously. */
export function reserveFundRequest(
  key: string[],
  receiptClub: string | null,
  active: () => boolean,
  expectedId?: string,
): Promise<FundReservation> {
  return journal<FundReservation>((store) => {
    let result: FundReservation = null;
    const existing = store.get(key);
    existing.onsuccess = () => {
      if (!active()) return;
      const previous = existing.result as FundRequest | undefined;
      if (expectedId && previous?.id !== expectedId) {
        result = { changed: true, id: previous?.id ?? null };
        return;
      }
      if (previous) {
        result = { request: previous, existing: true };
        return;
      }
      const account = store.getAll(accountRange(key[1]));
      account.onsuccess = () => {
        if (!active()) return;
        // Never expire unconfirmed entries into new IDs. Require explicit reconciliation.
        if (account.result.length >= 128) {
          result = { full: account.result.map((record: FundRequest) => record.id) };
          return;
        }
        const request = newRequest(receiptClub);
        store.add(request, key);
        result = { request, existing: false };
      };
    };
    return () => result;
  });
}

export function forgetUnresolvedFundRequests(
  user: string,
  reviewed: readonly string[],
  active: () => boolean,
): Promise<void> {
  return journal((store) => {
    const ids = new Set(reviewed);
    const read = store.openCursor(accountRange(user));
    read.onsuccess = () => {
      const cursor = read.result;
      if (!cursor || !active()) return;
      if (ids.has((cursor.value as FundRequest).id)) cursor.delete();
      cursor.continue();
    };
    return () => {};
  });
}

export function separateFundRequest(
  key: string[],
  priorId: string,
  receiptClub: string | null,
  active: () => boolean,
): Promise<FundRequest | null> {
  return journal<FundRequest | null>((store) => {
    let result: FundRequest | null = null;
    const existing = store.get(key);
    existing.onsuccess = () => {
      if (!active() || existing.result?.id !== priorId) return;
      result = newRequest(receiptClub);
      store.put(result, key);
    };
    return () => result;
  });
}

/** A server-confirmed missing object can be replaced only while the same request is pending. */
export function replaceFundReceipt(
  key: string[],
  prior: FundRequest,
  clubId: string,
  active: () => boolean,
): Promise<FundRequest | null> {
  return journal<FundRequest | null>((store) => {
    let result: FundRequest | null = null;
    const existing = store.get(key);
    existing.onsuccess = () => {
      const row = existing.result as FundRequest | undefined;
      if (!active() || row?.id !== prior.id) return;
      if (row.path === prior.path) {
        result = { ...row, path: `${clubId}/${crypto.randomUUID()}`, uploaded: false };
        store.put(result, key);
      } else {
        result = row;
      }
    };
    return () => result;
  });
}

export async function markFundReceiptUploaded(key: string[], request: FundRequest): Promise<void> {
  await journal((store) => {
    const existing = store.get(key);
    existing.onsuccess = () => {
      const row = existing.result as FundRequest | undefined;
      if (row?.id === request.id && row.path === request.path && !row.uploaded)
        store.put({ ...row, uploaded: true }, key);
    };
    return () => {};
  });
}

export async function finishFundRequest(key: string[], id: string): Promise<void> {
  await journal((store) => {
    const existing = store.get(key);
    existing.onsuccess = () => {
      if (existing.result?.id === id) store.delete(key);
    };
    return () => {};
  });
}
