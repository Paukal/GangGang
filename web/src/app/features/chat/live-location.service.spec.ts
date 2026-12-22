import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AuthService } from '../../core/auth.service';
import { ChatData, type Message } from './chat.data';
import { LiveLocationService, type Position } from './live-location.service';
import { SealedChatService } from './sealed-chat.service';

const now = new Date('2026-12-22T13:00:00Z');
const owner = 'alice';
const resumeKey = 'gg-live:' + owner;
const location = { lat: 54.7, lng: 25.3, acc: 10 };

function pin(id = 'live-share'): Message {
  return {
    id,
    sender_id: owner,
    channel_id: 'chat',
    client_id: id,
    club_id: 'club',
    kind: 'user',
    payload: { sealed: 'opaque' },
    body: 'Encrypted message',
    created_at: now.toISOString(),
    updated_at: now.toISOString(),
    deleted_at: null,
    edited_at: null,
    emoji_size: null,
    expires_at: null,
    forwarded: false,
    location: null,
    live_until: null,
    sealed_live_until: new Date(now.getTime() + 60_000).toISOString(),
    mentions: [],
    photos: [],
    pinned_at: null,
    pinned_by: null,
    reply_to: null,
  };
}

function setup(row = pin()) {
  const callbacks: PositionCallback[] = [];
  const geolocation = {
    watchPosition: vi.fn((success: PositionCallback) => callbacks.push(success)),
    clearWatch: vi.fn(),
  };
  vi.stubGlobal('navigator', { geolocation });

  const user = signal<{ id: string } | null>({ id: owner });
  const generation = signal(0);
  const revision = signal(0);
  const revise = vi.fn(
    async (_user: string, previous: Message, _position: Position, _current: () => boolean) =>
      previous,
  );
  const data = {
    myLiveShares: vi.fn(async () => [row]),
    stopLiveLocation: vi.fn(async () => {}),
    updateLiveLocation: vi.fn(),
  };
  TestBed.configureTestingModule({
    providers: [
      { provide: AuthService, useValue: { user, generation } },
      { provide: ChatData, useValue: data },
      { provide: SealedChatService, useValue: { revision, revise } },
    ],
  });
  const service = TestBed.inject(LiveLocationService);

  async function reportPosition(index = callbacks.length - 1) {
    callbacks[index]({
      coords: { latitude: location.lat, longitude: location.lng, accuracy: location.acc },
      timestamp: Date.now(),
    } as GeolocationPosition);
    await vi.advanceTimersByTimeAsync(0);
  }

  return { service, row, user, generation, revision, revise, data, geolocation, reportPosition };
}

function legacyPin(): Message {
  const row = pin('legacy-pin');
  return {
    ...row,
    body: '',
    payload: {},
    location,
    live_until: row.sealed_live_until,
    sealed_live_until: null,
  };
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(now);
});

afterEach(() => {
  TestBed.resetTestingModule();
  sessionStorage.removeItem(resumeKey);
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe('legacy live location', () => {
  it.each([undefined, 'different-share'])(
    'does not move the pin in a tab without consent for this share (%s)',
    async (rememberedShare) => {
      if (rememberedShare) sessionStorage.setItem(resumeKey, rememberedShare);
      const { service, geolocation, data } = setup(legacyPin());
      await service.resume(owner);
      TestBed.tick();

      expect(service.active()).toBeNull();
      expect(geolocation.watchPosition).not.toHaveBeenCalled();
      expect(data.updateLiveLocation).not.toHaveBeenCalled();
    },
  );

  it('resumes when the tab remembers the legacy share it chose to transmit', async () => {
    const { service, row, data, reportPosition, geolocation } = setup(legacyPin());
    sessionStorage.setItem(resumeKey, row.id);
    await service.resume(owner);
    TestBed.tick();

    expect(geolocation.watchPosition).toHaveBeenCalledOnce();
    await reportPosition();
    expect(data.updateLiveLocation).toHaveBeenCalledExactlyOnceWith(
      owner,
      row.id,
      location,
      expect.any(Function),
    );
  });

  it('discards pending resumption if the same account has since started a different session', async () => {
    const { service, row, generation, data, geolocation } = setup(legacyPin());
    sessionStorage.setItem(resumeKey, row.id);
    let resolve!: (rows: Message[]) => void;
    data.myLiveShares.mockReturnValueOnce(new Promise<Message[]>((done) => (resolve = done)));
    const resume = service.resume(owner);
    generation.update((value) => value + 1);
    resolve([row]);
    await resume;

    expect(geolocation.watchPosition).not.toHaveBeenCalled();
  });

  it('remembers explicit continuation and stops on a permanent server rejection', async () => {
    const { service, row, data, reportPosition, geolocation } = setup(legacyPin());
    TestBed.tick();
    service.start(row);
    expect(sessionStorage.getItem(resumeKey)).toBe(row.id);

    data.updateLiveLocation.mockRejectedValueOnce({ code: 'P0001' });
    await reportPosition();

    expect(service.active()).toBeNull();
    expect(sessionStorage.getItem(resumeKey)).toBeNull();
    expect(geolocation.clearWatch).toHaveBeenCalledExactlyOnceWith(1);
    await reportPosition();
    expect(data.updateLiveLocation).toHaveBeenCalledOnce();
  });
});

describe('encrypted live location', () => {
  it.each([undefined, 'different-share'])(
    'does not watch location for a tab without consent for this share (%s)',
    async (rememberedShare) => {
      if (rememberedShare) sessionStorage.setItem(resumeKey, rememberedShare);
      const { service, geolocation } = setup();
      await service.resume(owner);
      TestBed.tick();
      expect(service.active()).toBeNull();
      expect(geolocation.watchPosition).not.toHaveBeenCalled();
    },
  );

  it('resumes the matching share in the initiating tab', async () => {
    const { service, row, revise, data, reportPosition, geolocation } = setup();
    sessionStorage.setItem(resumeKey, row.id);
    // App startup can resume a share before the first effects run.
    await service.resume(owner);
    TestBed.tick();

    expect(geolocation.watchPosition).toHaveBeenCalledOnce();
    await reportPosition();
    expect(revise).toHaveBeenCalledExactlyOnceWith(
      owner,
      row,
      { ...location, at: now.toISOString() },
      expect.any(Function),
    );
    expect(data.updateLiveLocation).not.toHaveBeenCalled();
  });

  it('ends a share and ignores late fixes from its watch after a new share starts', async () => {
    const { service, row, revise, data, geolocation, reportPosition } = setup();
    TestBed.tick();
    service.start(row);
    expect(sessionStorage.getItem(resumeKey)).toBe(row.id);
    await service.stop();
    expect(sessionStorage.getItem(resumeKey)).toBeNull();
    expect(data.stopLiveLocation).toHaveBeenCalledExactlyOnceWith(row.id);
    expect(geolocation.clearWatch).toHaveBeenCalledExactlyOnceWith(1);

    const next = pin('next-share');
    service.start(next);
    await reportPosition(0);
    expect(revise).not.toHaveBeenCalled();
    await reportPosition(1);
    expect(revise.mock.calls[0][1]).toBe(next);
  });

  it('invalidates an in-flight fix and clears the local resume marker when keys are forgotten', async () => {
    const { service, row, revision, revise, geolocation, reportPosition } = setup();
    TestBed.tick();
    service.start(row);
    let resolve!: (row: Message) => void;
    revise.mockReturnValueOnce(new Promise<Message>((done) => (resolve = done)));
    await reportPosition();
    const current = revise.mock.calls[0][3];
    expect(current()).toBe(true);

    revision.update((value) => value + 1);
    TestBed.tick();
    expect(current()).toBe(false);
    expect(geolocation.clearWatch).toHaveBeenCalledExactlyOnceWith(1);
    expect(sessionStorage.getItem(resumeKey)).toBeNull();
    resolve(row);

    await reportPosition();
    expect(service.active()).toBeNull();
    expect(revise).toHaveBeenCalledOnce();
  });

  it('stops collecting when the live window expires', async () => {
    const { service, row, geolocation, revise, reportPosition } = setup();
    TestBed.tick();
    service.start(row);
    await vi.advanceTimersByTimeAsync(60_000);

    expect(service.active()).toBeNull();
    expect(sessionStorage.getItem(resumeKey)).toBeNull();
    expect(geolocation.clearWatch).toHaveBeenCalledOnce();
    await reportPosition();
    expect(revise).not.toHaveBeenCalled();
  });

  it('retries a transient failure through the encrypted API and never falls back to plaintext', async () => {
    const { service, row, revise, data, reportPosition } = setup();
    TestBed.tick();
    service.start(row);
    revise.mockRejectedValueOnce({ status: 503 });
    await reportPosition();
    expect(service.active()?.row).toBe(row);

    await reportPosition();
    expect(revise).toHaveBeenCalledTimes(2);
    expect(data.updateLiveLocation).not.toHaveBeenCalled();
  });

  it.each(['P7505', 'P7507'])(
    'keeps the live share and Stop control during key limits (%s)',
    async (code) => {
      const { service, row, revise, data, reportPosition } = setup();
      TestBed.tick();
      service.start(row);
      revise.mockRejectedValueOnce({ code });
      await reportPosition();
      expect(service.active()?.row).toBe(row);
      expect(data.updateLiveLocation).not.toHaveBeenCalled();
    },
  );

  it('stops a share when its encryption keys are no longer available', async () => {
    const { service, row, revise, data, reportPosition } = setup();
    TestBed.tick();
    service.start(row);
    revise.mockRejectedValueOnce(new Error('Restore your key'));
    await reportPosition();

    expect(service.active()).toBeNull();
    expect(sessionStorage.getItem(resumeKey)).toBeNull();
    expect(data.updateLiveLocation).not.toHaveBeenCalled();
  });

  it('uses the refreshed envelope after a previous update committed despite a timeout', async () => {
    const { service, row, revise, data, reportPosition } = setup();
    TestBed.tick();
    service.start(row);
    revise.mockRejectedValueOnce({ code: 'P7503' });
    const saved = { ...row, payload: { sealed: 'updated-ciphertext' } };
    data.myLiveShares.mockResolvedValueOnce([pin('another-share'), saved]);
    await reportPosition();

    expect(data.myLiveShares).toHaveBeenCalledExactlyOnceWith(owner);
    expect(service.active()?.row).toBe(saved);
    await reportPosition();
    expect(revise.mock.calls[1][1]).toBe(saved);
    expect(data.updateLiveLocation).not.toHaveBeenCalled();
  });
});
