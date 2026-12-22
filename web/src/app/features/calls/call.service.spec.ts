import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { AuthService } from '../../core/auth.service';
import { ClubService } from '../../core/club.service';
import { NotifyService } from '../../core/notify.service';
import { ChatService } from '../chat/chat.service';
import { MembersData } from '../members/members.data';
import { CallData, type CallRow, type Signal } from './call.data';
import { CallService } from './call.service';

const call = {
  id: 'call',
  channel_id: 'room',
  started_by: 'bob',
  video: false,
} as CallRow;

function setup() {
  const user = signal<{ id: string } | null>({ id: 'alice' });
  const membership = signal({ user_id: 'alice', status: 'active' });
  const stop = vi.fn();
  const close = vi.fn();
  const addTrack = vi.fn();
  const replaceTrack = vi.fn().mockResolvedValue(undefined);
  class PeerConnection {
    addTrack = addTrack;
    close = close;
    getSenders = () => [{ track: { kind: 'video' }, replaceTrack }];
    addTransceiver = vi.fn();
    localDescription = { sdp: 'test description' };
    createOffer = async () => ({ type: 'offer', sdp: 'test description' });
    setLocalDescription = async () => {};
  }
  vi.stubGlobal('RTCPeerConnection', PeerConnection);
  const stream = {
    getTracks: () => [{ stop }],
    getVideoTracks: (): { stop: () => void }[] => [],
  };
  const getUserMedia = vi.fn<() => Promise<typeof stream>>().mockResolvedValue(stream);
  Object.defineProperty(navigator, 'mediaDevices', {
    configurable: true,
    value: { getUserMedia },
  });
  const rtcTopic = {};
  const data = {
    join: vi.fn().mockResolvedValue(call),
    leave: vi.fn().mockResolvedValue(undefined),
    close: vi.fn(),
    iceServers: vi.fn().mockResolvedValue([]),
    signals: vi.fn(
      (_callId, _user, _receive: (message: Signal) => void, _status: (ready: boolean) => void) =>
        rtcTopic,
    ),
    send: vi.fn().mockResolvedValue(undefined),
  };
  TestBed.configureTestingModule({
    providers: [
      { provide: AuthService, useValue: { user } },
      { provide: ClubService, useValue: { membership } },
      { provide: NotifyService, useValue: { success: vi.fn(), error: vi.fn() } },
      { provide: ChatService, useValue: { channels: () => [] } },
      { provide: MembersData, useValue: {} },
      { provide: CallData, useValue: data },
    ],
  });
  const calls = TestBed.inject(CallService);
  const begin = async () => {
    await calls.accept(call);
    const [, , receive, status] = data.signals.mock.calls[0];
    status(true);
    receive({ type: 'join', from: 'bob' });
  };
  return {
    calls,
    user,
    membership,
    data,
    stop,
    close,
    addTrack,
    replaceTrack,
    getUserMedia,
    stream,
    begin,
    rtcTopic,
  };
}

afterEach(() => {
  TestBed.inject(CallService).stopForSignOut();
  vi.unstubAllGlobals();
  Reflect.deleteProperty(navigator, 'mediaDevices');
});

it('subscribes only after admission and uses its own recipient topic', async () => {
  const { calls, data, stop, begin } = setup();
  data.join.mockRejectedValueOnce(new Error('Call is full'));
  await calls.accept(call);
  expect(data.signals).not.toHaveBeenCalled();
  expect(stop).toHaveBeenCalledOnce();
  await begin();
  expect(data.signals.mock.calls[0].slice(0, 2)).toEqual([call.id, 'alice']);
  expect(data.send).toHaveBeenCalledWith(call.id, { type: 'join' });
  expect(data.join.mock.invocationCallOrder[1]).toBeLessThan(
    data.signals.mock.invocationCallOrder[0],
  );
});

it('closes media and peers immediately while sign-out cleanup is pending', async () => {
  const { calls, data, stop, close, rtcTopic, begin } = setup();
  await begin();
  data.send.mockImplementationOnce(() => new Promise(() => {}));
  calls.stopForSignOut();
  expect(stop).toHaveBeenCalledOnce();
  expect(close).toHaveBeenCalledOnce();
  expect(data.close).toHaveBeenCalledWith(rtcTopic);
  expect(calls.local()).toBeNull();
  expect(calls.phase()).toBe('idle');
});

it.each(['account change', 'membership loss'])('closes active media on %s', async (cause) => {
  const { calls, user, membership, stop, close, addTrack, begin } = setup();
  await begin();
  expect(addTrack).toHaveBeenCalledOnce();
  TestBed.tick();
  if (cause === 'account change') user.set(null);
  else membership.set({ user_id: 'alice', status: 'former' });
  TestBed.tick();
  expect(stop).toHaveBeenCalledOnce();
  expect(close).toHaveBeenCalledOnce();
  expect(calls.local()).toBeNull();
});

it('stops a microphone that becomes available after sign-out', async () => {
  const { calls, data, getUserMedia, stop, stream } = setup();
  let resolve!: (value: typeof stream) => void;
  getUserMedia.mockImplementationOnce(() => new Promise((done) => (resolve = done)));
  const connecting = calls.accept(call);
  calls.stopForSignOut();
  resolve(stream);
  await connecting;
  expect(stop).toHaveBeenCalledOnce();
  expect(data.join).not.toHaveBeenCalled();
  expect(calls.local()).toBeNull();
});

it('stops both cameras during sign-out while a track replacement is pending', async () => {
  const { calls, stream, begin, stop, getUserMedia, replaceTrack } = setup();
  const oldCamera = { stop };
  vi.spyOn(stream, 'getVideoTracks').mockReturnValue([oldCamera]);
  await begin();

  const newCamera = { stop: vi.fn(), enabled: false };
  getUserMedia.mockResolvedValueOnce({
    getVideoTracks: () => [newCamera],
    getTracks: () => [newCamera],
  });
  let finish!: () => void;
  let replacing!: () => void;
  const started = new Promise<void>((resolve) => (replacing = resolve));
  replaceTrack.mockImplementationOnce(() => {
    replacing();
    return new Promise<void>((resolve) => (finish = resolve));
  });

  const flipping = calls.flipCam();
  await started;
  calls.stopForSignOut();
  expect(stop).toHaveBeenCalledOnce();
  expect(newCamera.stop).toHaveBeenCalledOnce();

  finish();
  await flipping;
  expect(newCamera.stop).toHaveBeenCalledOnce();
  expect(calls.local()).toBeNull();
});

it('stops capture when call admission stalls and ignores the late reply', async () => {
  const { calls, data, stop } = setup();
  vi.useFakeTimers();
  try {
    let finish!: (value: CallRow) => void;
    data.join.mockReturnValueOnce(new Promise<CallRow>((resolve) => (finish = resolve)));
    const joining = calls.accept(call);
    await vi.advanceTimersByTimeAsync(15001);
    expect(data.join).toHaveBeenCalledOnce();
    expect(stop).toHaveBeenCalledOnce();
    expect(calls.local()).toBeNull();
    finish(call);
    await joining;
    expect(data.signals).not.toHaveBeenCalled();
    expect(data.leave).toHaveBeenCalledWith(call.id);
  } finally {
    vi.useRealTimers();
  }
});
