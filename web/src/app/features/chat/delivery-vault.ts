import { chatNow } from './chat-clock';
import { previewStorage } from '../../core/preview-settings';
import type { DeliveryVault, PrivateDelivery } from './delivery.crypto';

const deviceKey = (user: string) => ['delivery', user, 'device'];
const privateKey = (user: string, id: string) => ['delivery', user, 'private', id];
const historyKey = (user: string, print: string, digest: string) => [
  'message-history',
  user,
  print,
  digest,
];

export const deliveryVault: DeliveryVault = {
  load(user, print, digest, ids) {
    return previewStorage('readonly', (store) => {
      const history = store.get(historyKey(user, print, digest));
      const keys = ids.map((id) => store.get(privateKey(user, id)));
      return () => ({
        history: history.result,
        delivery: keys.find((entry) => entry.result?.print === print)?.result,
      });
    });
  },
  shorten(user, print, digest, expires) {
    return previewStorage('readwrite', (store) => {
      const key = historyKey(user, print, digest);
      const old = store.get(key);
      old.onsuccess = () => {
        if (!old.result || old.result.expires <= expires) return;
        if (old.result.expires)
          store.delete(['history-expiry', old.result.expires, user, print, digest]);
        store.put({ ...old.result, expires }, key);
        store.put(key, ['history-expiry', expires, user, print, digest]);
      };
      return () => {};
    });
  },
  consume(user, print, digest, delivery, history) {
    return previewStorage('readwrite', (store) => {
      const local = privateKey(user, delivery.id);
      const row = historyKey(user, print, digest);
      const saved = store.get(row);
      const key = store.get(local);
      const identity = store.get(['identity', user]);
      identity.onsuccess = () => {
        // A preview, two tabs and an open conversation can race on the same
        // ciphertext. A different ciphertext can never reuse a consumed key.
        if (!identity.result?.some((v: { print: string }) => v.print === print))
          return store.transaction.abort();
        if (saved.result) return;
        if (key.result?.device !== delivery.device || key.result?.print !== print)
          return store.transaction.abort();
        store.add(history, row);
        store.delete(local);
        if (history.expires)
          store.put(row, ['history-expiry', history.expires, user, print, digest]);
      };
      return () => {};
    });
  },
};

export function currentDevice(user: string) {
  return previewStorage('readonly', (store) => {
    const row = store.get(deviceKey(user));
    return () => row.result as { id: string; print: string } | undefined;
  });
}

// Persist and read back private keys before their public half can leave the
// browser. Concurrent setup shares the first committed device identifier.
export function saveDeliveryKeys(
  user: string,
  print: string,
  generation: number,
  device: string,
  keys: PrivateDelivery[],
) {
  return previewStorage('readwrite', (store) => {
    const version = store.get(['generation', user]);
    const identity = store.get(['identity', user]);
    const row = store.get(deviceKey(user));
    let winner: string;
    row.onsuccess = () => {
      if ((version.result ?? 0) !== generation || identity.result?.[0]?.print !== print)
        return store.transaction.abort();
      winner = row.result?.print === print ? row.result.id : device;
      if (winner !== device) return;
      store.put({ id: device, print }, deviceKey(user));
      for (const delivery of keys) {
        const key = privateKey(user, delivery.id);
        store.add(delivery, key);
        const copy = store.get(key);
        copy.onsuccess = () => {
          if (copy.result?.key?.type !== 'private' || copy.result.key.extractable !== false)
            store.transaction.abort();
        };
      }
    };
    return () => winner;
  });
}

export function pruneDeliveries(user: string) {
  return previewStorage('readwrite', (store) => {
    const now = Date.now();
    const expired = store.openCursor(
      IDBKeyRange.bound(['history-expiry'], ['history-expiry', chatNow(), []]),
    );
    expired.onsuccess = () => {
      const row = expired.result;
      if (!row) return;
      store.delete(row.value);
      row.delete();
      row.continue();
    };
    for (const kind of ['private', 'queued', 'preparing']) {
      const prefix = ['delivery', user, kind];
      const cursor = store.openCursor(IDBKeyRange.bound(prefix, [...prefix, []]));
      cursor.onsuccess = () => {
        const row = cursor.result;
        if (!row) return;
        if (row.value.expires <= now) row.delete();
        row.continue();
      };
    }
    return () => {};
  });
}
