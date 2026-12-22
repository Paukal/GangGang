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
  type PublicKeys,
} from './sealed.crypto';

const alice = 'alice';
const room = 'room';
const injectors = new Set<DestroyableInjector>();

type Backup = { keys: PublicKeys; backup: string };
type Registration = { p_keys: PublicKeys; p_backup: string; p_rotation_hash: string };

afterEach(() => {
  for (const injector of injectors) injector.destroy();
  injectors.clear();
  vi.unstubAllGlobals();
});

function fixture(initial: Backup | null = null) {
  vi.stubGlobal('document', new EventTarget());
  vi.stubGlobal('localStorage', { length: 0 });
  vi.stubGlobal('BroadcastChannel', undefined);
  const local = new Map<string, unknown>();
  const user = vi.fn<() => { id: string } | null>().mockReturnValue({ id: alice });
  const chatSessionId = vi.fn().mockResolvedValue('first-login');
  let remote = initial;
  const backup = vi.fn(async () => ({ data: remote, error: null }));
  const committed = (args: Registration) => {
    remote = { keys: args.p_keys, backup: args.p_backup };
    return { error: null };
  };
  const write = vi.fn(async (args: Registration) =>
    remote ? { error: { code: 'P7503' } } : committed(args),
  );
  const assertGeneration = (id: string, generation: number) => {
    if ((local.get('generation/' + id) ?? 0) !== generation)
      throw new Error('Local chat keys changed');
  };
  const store = {
    get: async <T>(key: string[]) => local.get(key.join('/')) as T | undefined,
    put: async (key: string[], value: unknown) => void local.set(key.join('/'), value),
    delete: async (key: string[]) => void local.delete(key.join('/')),
    current: async (key: string[]) =>
      (local.get(key.join('/')) as { value: Identity }[] | undefined)?.[0]?.value,
    stageFirst: vi.fn(async (id: string, generation: number, candidate: unknown) => {
      assertGeneration(id, generation);
      const key = 'enrollment/' + id;
      if (!local.has(key) && !local.has('identity/' + id)) local.set(key, candidate);
    }),
    remember: vi.fn(
      async (
        key: string[],
        value: Identity,
        print: string,
        generation: number,
        recovery?: unknown,
      ) => {
        const id = key[1];
        assertGeneration(id, generation);
        local.set('generation/' + id, generation + 1);
        local.set(key.join('/'), [{ value, print }]);
        local.delete('enrollment/' + id);
        if (recovery) local.set('recovery/' + id, recovery);
        else local.delete('recovery/' + id);
      },
    ),
    forgetIdentity: async (id: string) => {
      const generation = (local.get('generation/' + id) as number | undefined) ?? 0;
      local.set('generation/' + id, generation + 1);
      for (const key of ['identity', 'enrollment', 'recovery']) local.delete(key + '/' + id);
    },
    discardSetup: async (id: string, print: string) => {
      const key = 'enrollment/' + id;
      if ((local.get(key) as { print: string } | undefined)?.print === print) local.delete(key);
    },
    clearRecovery: async (id: string, print: string) => {
      const key = 'recovery/' + id;
      if ((local.get(key) as { print: string } | undefined)?.print === print) local.delete(key);
    },
  };
  function openDevice() {
    const injector = Injector.create({
      providers: [
        DeliveryService,
        SealedChatService,
        { provide: AuthService, useValue: { user, chatSessionId } },
        {
          provide: ChatData,
          useValue: { senderAuthorization: async () => 'Bearer local-session' },
        },
        { provide: ChatKeyStore, useValue: store },
        {
          provide: SUPABASE,
          useValue: {
            rpc(name: string, args?: Registration) {
              const request = {
                abortSignal: () => request,
                setHeader: async () => {
                  if (name === 'chat_key_backup') return backup();
                  if (name === 'chat_key_set' && args) return write(args);
                  if (name === 'chat_key_roster')
                    return { data: { [alice]: remote?.keys ?? null }, error: null };
                  throw new Error('Unexpected request: ' + name);
                },
              };
              return request;
            },
          },
        },
      ],
    });
    injectors.add(injector);
    return injector.get(SealedChatService);
  }
  return {
    service: openDevice(),
    openDevice,
    local,
    store,
    user,
    chatSessionId,
    write,
    backup,
    committed,
    setRemote: (value: Backup) => (remote = value),
    getRemote: () => remote!,
  };
}

it('blocks enrollment in a stale signed-out tab and permits it after a fresh login', async () => {
  const { service, local, chatSessionId, write } = fixture();
  local.set('generation/' + alice, 1);
  local.set('signed-out-session/' + alice, { id: 'first-login', mayEnroll: true });

  await expect(service.ensureChatKey(alice)).rejects.toThrow();
  expect(write).not.toHaveBeenCalled();

  chatSessionId.mockResolvedValue('second-login');
  await service.ensureChatKey(alice);
  expect(write).toHaveBeenCalledOnce();
});

it('sets up one account key automatically and offers a working recovery code until saved', async () => {
  const { service, write, local, getRemote } = fixture();
  await Promise.all([service.ensureChatKey(alice), service.ensureChatKey(alice)]);
  expect(write).toHaveBeenCalledOnce();
  const status = await service.inspect(alice, room);
  expect(status).toMatchObject({ registered: true, unlocked: true, recoveryPending: true });
  const print = status.fingerprint!;
  expect(await service.localRecoveryPrint(alice)).toBe(print);
  const code = await service.revealRecovery(alice, print);
  const { keys, backup } = getRemote();
  const restored = await restoreIdentity(alice, keys, backup, code);
  expect(await fingerprint(alice, restored.keys)).toBe(print);
  expect(write).toHaveBeenCalledWith({
    p_keys: keys,
    p_backup: backup,
    p_rotation_hash: await rotationHash(restored.rotationSecret),
  });
  expect(JSON.stringify(write.mock.calls)).not.toContain(code.split('.')[1]);
  expect(JSON.stringify(write.mock.calls)).not.toContain(restored.rotationSecret);
  expect(JSON.stringify(local.get('recovery/' + alice))).not.toContain(code);
  await expect(service.confirmRecovery(alice, 'older fingerprint')).rejects.toThrow();
  expect(await service.revealRecovery(alice, print)).toBe(code);
  await service.confirmRecovery(alice, print);
  expect(await service.localRecoveryPrint(alice)).toBeNull();
  expect((await service.inspect(alice, room)).recoveryPending).toBeFalsy();
  await expect(service.revealRecovery(alice, print)).rejects.toThrow();
  expect(await service.hasLocalKeys(alice)).toBe(true);
});

it('leaves a registered account on a fresh browser ready for recovery', async () => {
  const old = await createIdentity(alice);
  const { service, write } = fixture({ keys: old.identity.keys, backup: old.backup });
  await service.ensureChatKey(alice);
  expect(write).not.toHaveBeenCalled();
  expect(await service.inspect(alice, room)).toMatchObject({ registered: true, unlocked: false });
  await service.restore(alice, old.code);
  await service.ensureChatKey(alice);
  expect(write).not.toHaveBeenCalled();
  expect((await service.inspect(alice, room)).unlocked).toBe(true);
});

it('recovers a committed first registration after the response is lost', async () => {
  const { service, write, committed, openDevice, backup, local } = fixture();
  write.mockImplementationOnce(async (args) => {
    committed(args);
    backup.mockRejectedValueOnce(new Error('Offline'));
    throw new Error('Lost registration response');
  });
  await expect(service.ensureChatKey(alice)).rejects.toThrow('Offline');
  expect(local.has('enrollment/' + alice)).toBe(true);
  expect(await service.hasLocalKeys(alice)).toBe(true);
  expect(await service.inspect(alice, room)).toMatchObject({ unlocked: false, setupPending: true });
  const reloaded = openDevice();
  await reloaded.ensureChatKey(alice);
  expect(write).toHaveBeenCalledOnce();
  const status = await reloaded.inspect(alice, room);
  expect(status).toMatchObject({ registered: true, unlocked: true, recoveryPending: true });
  await expect(reloaded.revealRecovery(alice, status.fingerprint!)).resolves.toMatch(
    /^ggrestore1\./,
  );
});

it('leaves the first key from another device in place if backup belongs to that device', async () => {
  const other = await createIdentity(alice);
  const { service, write, setRemote, openDevice, local } = fixture();
  write.mockImplementationOnce(async () => {
    setRemote({ keys: other.identity.keys, backup: other.backup });
    return { error: { code: 'P7503' } };
  });
  await service.ensureChatKey(alice);
  expect(local.has('enrollment/' + alice)).toBe(false);
  const reloaded = openDevice();
  await reloaded.ensureChatKey(alice);
  expect(write).toHaveBeenCalledOnce();
  expect(await reloaded.inspect(alice, room)).toMatchObject({ registered: true, unlocked: false });
  expect(await reloaded.hasLocalKeys(alice)).toBe(false);
});

it('sends no registration if storing the candidate fails', async () => {
  const { service, write, store } = fixture();
  store.stageFirst.mockRejectedValueOnce(new Error('Storage unavailable'));
  await service.ensureChatKey(alice).catch(() => undefined);
  expect(write).not.toHaveBeenCalled();
  expect(await service.hasLocalKeys(alice)).toBe(false);
});

it('does not publish a key after the signed-in account changes during lookup', async () => {
  const { service, user, backup, write } = fixture();
  backup.mockImplementationOnce(async () => {
    user.mockReturnValue({ id: 'bob' });
    return { data: null, error: null };
  });
  await service.ensureChatKey(alice).catch(() => undefined);
  expect(write).not.toHaveBeenCalled();
});

it('does not restore forgotten keys when an in-flight registration commits', async () => {
  const { service, write, committed, local } = fixture();
  write.mockImplementationOnce(async (args) => {
    await service.forget(alice);
    return committed(args);
  });
  await service.ensureChatKey(alice).catch(() => undefined);
  expect(write).toHaveBeenCalledOnce();
  expect(await service.hasLocalKeys(alice)).toBe(false);
  expect(local.has('enrollment/' + alice)).toBe(false);
  expect(local.has('recovery/' + alice)).toBe(false);
  expect(await service.inspect(alice, room)).toMatchObject({ registered: true, unlocked: false });
});

it('shares a single staged key across two tabs before either can publish it', async () => {
  const { service, openDevice, store, write, getRemote } = fixture();
  const another = openDevice();
  const stage = store.stageFirst.getMockImplementation()!;
  let bothStaged!: () => void;
  const staged = new Promise<void>((resolve) => (bothStaged = resolve));
  let callers = 0;
  store.stageFirst.mockImplementation(async (...args) => {
    await stage(...args);
    if (++callers === 2) bothStaged();
    await staged;
  });
  await Promise.allSettled([service.ensureChatKey(alice), another.ensureChatKey(alice)]);
  expect(store.stageFirst).toHaveBeenCalledTimes(2);
  expect(write).toHaveBeenCalled();
  expect(new Set(write.mock.calls.map(([args]) => args.p_backup))).toEqual(
    new Set([getRemote().backup]),
  );
  for (const tab of [service, another])
    expect(await tab.inspect(alice, room)).toMatchObject({ unlocked: true, recoveryPending: true });
});

it('refuses an obsolete code when another device replaced the key', async () => {
  const { service, setRemote } = fixture();
  await service.ensureChatKey(alice);
  const print = (await service.localRecoveryPrint(alice))!;
  await expect(service.revealRecovery(alice, print)).resolves.toMatch(/^ggrestore1\./);
  const replacement = await createIdentity(alice);
  setRemote({ keys: replacement.identity.keys, backup: replacement.backup });
  await expect(service.revealRecovery(alice, print)).rejects.toThrow();
  await expect(service.confirmRecovery(alice, print)).rejects.toThrow();
});
