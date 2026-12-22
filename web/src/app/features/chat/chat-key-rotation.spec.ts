// @vitest-environment node
import { DeliveryService } from './delivery.service';
import { Injector, type DestroyableInjector } from '@angular/core';
import { afterEach, vi } from 'vitest';
import { AuthService } from '../../core/auth.service';
import { SUPABASE } from '../../core/supabase';
import { ChatData } from './chat.data';
import { ChatKeyStore, SealedChatService } from './sealed-chat.service';
import {
  createIdentity,
  fingerprint,
  restoreIdentity,
  rotationHash,
  type Identity,
} from './sealed.crypto';

const userId = 'alice';
let injector: DestroyableInjector | undefined;

afterEach(() => {
  injector?.destroy();
  vi.unstubAllGlobals();
});

function setup(
  existing: { identity: Identity; backup: string; code: string } | null,
  initialIdentity?: Identity,
) {
  vi.stubGlobal('document', new EventTarget());
  vi.stubGlobal('localStorage', { length: 0 });
  let local = initialIdentity;
  const user = vi.fn<() => { id: string } | null>().mockReturnValue({ id: userId });
  const write = vi.fn().mockResolvedValue({ error: null });
  const db = {
    rpc(name: string, args?: unknown) {
      return {
        abortSignal() {
          return this;
        },
        setHeader: (header: string, token: string) =>
          name === 'chat_key_backup'
            ? Promise.resolve({
                data: existing ? { keys: existing.identity.keys, backup: existing.backup } : null,
                error: null,
              })
            : write(name, args, header, token),
      };
    },
  };
  injector = Injector.create({
    providers: [
      DeliveryService,
      SealedChatService,
      { provide: AuthService, useValue: { user } },
      { provide: ChatData, useValue: { senderAuthorization: async () => 'Bearer local-session' } },
      { provide: SUPABASE, useValue: db },
      {
        provide: ChatKeyStore,
        useValue: {
          get: async () => 0,
          current: async () => local,
          remember: async (_key: string[], identity: Identity) => (local = identity),
          forgetIdentity: async () => (local = undefined),
        },
      },
    ],
  });
  return { service: injector.get(SealedChatService), write, user, identity: () => local };
}

it('registers a verifier without sending the rotation secret or recovery code', async () => {
  const { service, write, identity } = setup(null);
  const registered = await service.prepare(userId, null);
  await registered.save();

  const saved = identity()!;
  const args = write.mock.calls[0][1];
  expect(args).toEqual({
    p_keys: saved.keys,
    p_backup: expect.any(String),
    p_rotation_hash: await rotationHash(saved.rotationSecret),
  });
  expect(JSON.stringify(args)).not.toContain(saved.rotationSecret);
  expect(JSON.stringify(args)).not.toContain(registered.code.split('.')[1]);
});

it('requires a current local identity and sends its proof when replacing via recovery', async () => {
  const old = await createIdentity(userId);
  const expected = await fingerprint(userId, old.identity.keys);
  const { service, write, identity } = setup(old);
  await expect(service.prepare(userId, expected)).rejects.toThrow('Restore your current chat key');
  expect(write).not.toHaveBeenCalled();

  await service.restore(userId, old.code);
  const next = await service.prepare(userId, expected);
  await next.save();
  const args = write.mock.calls[0][1];
  const restored = await restoreIdentity(userId, args.p_keys, args.p_backup, next.code);
  expect(args).toMatchObject({
    p_keys: identity()?.keys,
    p_rotation_hash: await rotationHash(restored.rotationSecret),
    p_expected: old.identity.keys,
    p_rotation_secret: old.identity.rotationSecret,
  });
  expect(restored.rotationSecret).not.toBe(old.identity.rotationSecret);
  expect(JSON.stringify(args)).not.toContain(restored.rotationSecret);
});

it.each(['account switch', 'forget key'] as const)(
  'refuses a prepared replacement after %s',
  async (change) => {
    const old = await createIdentity(userId);
    const { service, write, user } = setup(old, old.identity);
    const prepared = await service.prepare(userId, await fingerprint(userId, old.identity.keys));
    if (change === 'forget key') await service.forget(userId);
    else user.mockReturnValue(null);
    await expect(prepared.save()).rejects.toThrow();
    expect(write).not.toHaveBeenCalled();
  },
);

it('keeps local keys forgotten if the RPC succeeds after a local forget', async () => {
  const old = await createIdentity(userId);
  const { service, write, identity } = setup(old, old.identity);
  const prepared = await service.prepare(userId, await fingerprint(userId, old.identity.keys));
  write.mockImplementationOnce(async () => {
    await service.forget(userId);
    return { error: null };
  });
  await expect(prepared.save()).rejects.toThrow('Local chat keys changed');
  expect(write).toHaveBeenCalledOnce();
  expect(identity()).toBeUndefined();
});

it('does not re-install a key after Forget while fetching a backup', async () => {
  const old = await createIdentity(userId);
  const { service, identity } = setup(old, old.identity);
  const restoring = service.restore(userId, old.code);
  await service.forget(userId);
  await expect(restoring).rejects.toThrow('Local chat keys changed');
  expect(identity()).toBeUndefined();
});
