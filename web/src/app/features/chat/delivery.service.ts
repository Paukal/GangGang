import { chatNow } from './chat-clock';
import { inject, Injectable } from '@angular/core';
import { AuthService } from '../../core/auth.service';
import { SUPABASE } from '../../core/supabase';
import { previewStorage } from '../../core/preview-settings';
import type { Json } from '../../data/database.types';
import { ChatData, ChatSessionChanged } from './chat.data';
import type { Binding, Identity, PublicKeys, Roster } from './sealed.crypto';
import type { DeliveryPackage } from './delivery.crypto';
import { currentDevice, pruneDeliveries, saveDeliveryKeys } from './delivery-vault';

@Injectable({ providedIn: 'root' })
export class DeliveryService {
  private readonly auth = inject(AuthService);
  private readonly db = inject(SUPABASE);
  private readonly chat = inject(ChatData);
  private readonly refills = new Map<string, Promise<string>>();
  private ready?: { user: string; print: string; device: string; at: number; uses: number };
  private lastPrune = 0;
  private check(user: string) {
    if (!user || this.auth.user()?.id !== user) throw new ChatSessionChanged();
  }
  async availability(user: string, channel: string, token: string) {
    this.check(user);
    const { data, error, status } = await this.db
      .rpc('chat_delivery_status', { p_channel_id: channel })
      .abortSignal(AbortSignal.timeout(15000))
      .setHeader('Authorization', token);
    if (error) throw Object.assign(error, { status });
    this.check(user);
    if (!data || Array.isArray(data) || typeof data !== 'object')
      throw new Error('Invalid chat device status');
    return data;
  }

  async maintain(user: string) {
    this.check(user);
    await this.removeRetired(user).catch(() => {});
    const current = await previewStorage('readonly', (store) => {
      const own = store.get(['identity', user]);
      return () => own.result?.[0]?.value as Identity | undefined;
    });
    if (current) await this.ensure(user, current);
  }
  private async ensure(user: string, identity: Identity) {
    this.check(user);
    const { fingerprint } = await import('./sealed.crypto');
    const print = await fingerprint(user, identity.keys);
    const device = await currentDevice(user);
    const last = this.ready;
    if (
      last &&
      last.user === user &&
      last.print === print &&
      device?.id === last.device &&
      last.uses < 32 &&
      Date.now() - last.at < 60000
    )
      return last.device;
    const existing = this.refills.get(print);
    if (existing) return existing;
    const refill = async () => {
      const generation = await previewStorage('readonly', (store) => {
        const row = store.get(['generation', user]);
        return () => row.result ?? 0;
      });
      const id = await saveDeliveryKeys(user, print, generation, crypto.randomUUID(), []);
      const publish = async (packages: { id: string; signed: string }[]) => {
        const token = await this.chat.senderAuthorization(user);
        this.check(user);
        const local = await currentDevice(user);
        if (local?.id !== id || local.print !== print) throw new ChatSessionChanged();
        const { data, error, status } = await this.db
          .rpc('chat_device_keys', {
            p_device: id,
            p_keys: identity.keys as unknown as Json,
            p_packages: packages,
          })
          .abortSignal(AbortSignal.timeout(15000))
          .setHeader('Authorization', token);
        if (error) throw Object.assign(error, { status });
        const remaining = (data as { remaining: number })?.remaining;
        if (!Number.isInteger(remaining) || remaining < 0 || remaining > 256)
          throw new Error('Invalid delivery key count');
        return remaining;
      };
      let remaining = await publish([]);
      const { makeDeliveryKey } = await import('./delivery.crypto');
      if (remaining < 160) {
        const batch = [];
        for (let i = remaining; i < 256; i += 16) {
          this.check(user);
          batch.push(
            ...(await Promise.all(
              Array.from({ length: Math.min(16, 256 - i) }, () =>
                makeDeliveryKey(user, id, print, identity),
              ),
            )),
          );
        }
        await saveDeliveryKeys(
          user,
          print,
          generation,
          id,
          batch.map((p) => p.local),
        );
        remaining = await publish(batch.map((p) => p.published));
      }
      this.check(user);
      if (!remaining || (await currentDevice(user))?.id !== id) throw new ChatSessionChanged();
      this.ready = { user, print, device: id, at: Date.now(), uses: 0 };
      if (Date.now() - this.lastPrune > 3600000) {
        this.lastPrune = Date.now();
        void pruneDeliveries(user).catch(() => {});
      }
      return id;
    };
    const serial = async (): Promise<string> => {
      if (typeof navigator !== 'undefined' && navigator.locks)
        return await navigator.locks.request('gg-delivery-' + print, refill);
      return refill();
    };
    const task = serial().finally(() => this.refills.delete(print));
    this.refills.set(print, task);
    return task;
  }

  async removeRetired(user: string) {
    const keys = await previewStorage('readonly', (store) => {
      const req = store.getAllKeys(
        IDBKeyRange.bound(['unregister', user], ['unregister', user, []]),
      );
      return () => req.result as string[][];
    });
    await Promise.all(
      keys.map(async (key) => {
        await this.unregister(user, key[2]);
        await previewStorage('readwrite', (store) => {
          store.delete(key);
          return () => {};
        });
      }),
    );
  }

  private async unregister(user: string, device: string) {
    this.ready = undefined;
    this.check(user);
    const token = await this.chat.senderAuthorization(user);
    this.check(user);
    const { error } = await this.db
      .rpc('chat_remove_device', { p_device: device })
      .abortSignal(AbortSignal.timeout(3500))
      .setHeader('Authorization', token);
    if (error) throw error;
  }

  async seal(
    identity: Identity,
    roster: Roster,
    directory: Record<string, PublicKeys | null>,
    binding: Binding,
    content: unknown,
    timer: number | null = null,
    beforeClaim?: () => Promise<void>,
  ) {
    const user = binding.sender_id;
    const device = await this.ensure(user, identity);
    const token = await this.chat.senderAuthorization(user);
    this.check(user);
    // A transport retry belongs to this single encryption attempt. A later
    // edit or a second tab must never reuse its one-time packages.
    const requestId = crypto.randomUUID();
    const claim = () =>
      this.db
        .rpc('chat_claim_keys', {
          p_channel_id: binding.channel_id,
          p_roster: directory as unknown as Json,
          p_users: Object.keys(roster),
          p_request_id: requestId,
          p_client_id: binding.client_id,
        })
        .abortSignal(AbortSignal.timeout(15000))
        .setHeader('Authorization', token);
    await beforeClaim?.();
    let response = await claim();
    this.check(user);
    if (
      response.error &&
      (response.status === 0 || response.status >= 500) &&
      navigator.onLine !== false
    ) {
      response = await claim();
      this.check(user);
    }
    const { data, error, status } = response;
    if (error) {
      if (error.code === 'P7505') this.ready = undefined;
      throw Object.assign(error, { status });
    }
    if (this.ready) this.ready.uses++;
    const { checkDeliveryKeys, sealDelivery, openDelivery } = await import('./delivery.crypto');
    const recipients = await checkDeliveryKeys(data as unknown as DeliveryPackage[], roster);
    if (!recipients.some((r) => r.user === user && r.device === device))
      throw new Error('Missing local device');
    const envelope = await sealDelivery(
      identity,
      recipients,
      binding,
      content,
      requestId,
      timer !== null,
    );
    const { deliveryVault } = await import('./delivery-vault');
    // Also archive the sender's key before handing the ciphertext to an
    // outbox, schedule or edit. Failure must leave the composer intact.
    await openDelivery(
      identity,
      user,
      identity.keys,
      binding,
      envelope,
      deliveryVault,
      // Allow one timer interval for a retry, then one for the delivered
      // message. The first server read shortens this to its actual deadline.
      timer ? chatNow() + timer * 2000 : undefined,
    );
    this.check(user);
    return envelope;
  }
}
