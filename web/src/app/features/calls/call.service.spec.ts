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
  const connections: PeerConnection[] = [];
  class PeerConnection {
    constructor() {
      connections.push(this);
    }
    connectionState = 'connected';
    onconnectionstatechange?: () => void;
    addTrack = addTrack;
    close = close;
    getSenders = () => [{ track: { kind: 'video' }, replaceTrack, getParameters: () => ({}) }];
    addTransceiver = vi.fn();
    localDescription = { sdp: 'test description' };
    createOffer = async () => ({ type: 'offer', sdp: 'test description' });
    setLocalDescription = async () => {};
  }
  vi.stubGlobal('RTCPeerConnection', PeerConnection);
  const stream = {
    getAudioTracks: () => [{ enabled: true }],
    getTracks: () => [{ stop }],
    getVideoTracks: (): { stop: () => void }[] => [],
  };
  const getUserMedia = vi
    .fn<() => Promise<Pick<typeof stream, 'getTracks' | 'getVideoTracks'>>>()
    .mockResolvedValue(stream);
  Object.defineProperty(navigator, 'mediaDevices', {
    configurable: true,
    value: { getUserMedia },
  });
  const rtcTopic = {};
  const data = {
    start: vi.fn().mockResolvedValue(call),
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
    connections,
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
    expect(data.leave).toHaveBeenCalledWith(call.id, {
      admissionId: data.join.mock.calls[0][1],
    });
  } finally {
    vi.useRealTimers();
  }
});

it('waits for a timed-out admission before sending a replacement join', async () => {
  const { calls, data } = setup();
  vi.useFakeTimers();
  try {
    let finish!: (value: CallRow) => void;
    data.join.mockReturnValueOnce(new Promise<CallRow>((resolve) => (finish = resolve)));
    const first = calls.accept(call);
    await vi.advanceTimersByTimeAsync(15001);
    expect(calls.local()).toBeNull();
    expect(data.join).toHaveBeenCalledOnce();
    const originalAdmissionId = data.join.mock.calls[0][1];

    const replacement = calls.accept(call);
    await vi.advanceTimersByTimeAsync(0);
    expect(data.join).toHaveBeenCalledOnce();

    let finishLeave!: () => void;
    data.leave.mockReturnValueOnce(new Promise<void>((resolve) => (finishLeave = resolve)));
    finish(call);
    await first;
    await replacement;
    expect(data.leave).toHaveBeenCalledWith(call.id, { admissionId: originalAdmissionId });
    expect(data.join).toHaveBeenCalledTimes(2);
    expect(data.join.mock.calls[1][1]).not.toBe(originalAdmissionId);
    expect(calls.call()?.id).toBe(call.id);
    finishLeave();
  } finally {
    vi.useRealTimers();
  }
});

it.each(['start', 'accept'] as const)(
  'releases only the original admission when hang-up finishes after %s',
  async (rejoin) => {
    const { calls, data } = setup();
    await calls.accept(call);
    data.signals.mock.calls[0][3](true);
    const oldAdmissionId: string = data.join.mock.calls[0][1];
    let finish!: () => void;
    data.leave.mockReturnValueOnce(new Promise<void>((resolve) => (finish = resolve)));

    const leaving = calls.hangUp();
    expect(calls.local()).toBeNull();
    expect(data.leave).toHaveBeenCalledWith(call.id, {
      admissionId: oldAdmissionId,
      notifyPeers: true,
    });
    expect(data.send).not.toHaveBeenCalledWith(call.id, { type: 'bye' });

    if (rejoin === 'start') await calls.start(call.channel_id, false, 'Room');
    else await calls.accept(call);
    const newAdmissionId: string =
      rejoin === 'start' ? data.start.mock.calls[0][2] : data.join.mock.calls[1][1];
    expect(newAdmissionId).toBeTruthy();
    expect(newAdmissionId).not.toBe(oldAdmissionId);
    expect(calls.call()?.id).toBe(call.id);

    finish();
    await leaving;
    expect(calls.call()?.id).toBe(call.id);
    await calls.hangUp();
    expect(data.leave).toHaveBeenLastCalledWith(call.id, {
      admissionId: newAdmissionId,
      notifyPeers: false,
    });
  },
);

it('keeps early media state without creating a peer and resends local state on connection', async () => {
  const { calls, connections, data } = setup();
  await calls.accept(call);
  const [, , receive, status] = data.signals.mock.calls[0];
  status(true);
  receive({ type: 'media', from: 'bob', mic: false, cam: true });
  expect(connections).toHaveLength(0);
  receive({ type: 'join', from: 'bob' });
  expect(calls.peers()[0]).toMatchObject({ mic: false, cam: true });
  await vi.waitFor(() =>
    expect(data.send).toHaveBeenCalledWith(call.id, expect.objectContaining({ type: 'offer' })),
  );
  data.send.mockClear();
  connections[0].onconnectionstatechange!();
  await vi.waitFor(() =>
    expect(data.send).toHaveBeenCalledWith(call.id, { type: 'media', mic: true, cam: false }),
  );
});

it('serializes media announcements and discards queued changes on hang-up', async () => {
  const { calls, data } = setup();
  await calls.accept(call);
  const [, , , status] = data.signals.mock.calls[0];
  let release!: () => void;
  data.send
    .mockResolvedValueOnce(undefined)
    .mockReturnValueOnce(new Promise<void>((resolve) => (release = resolve)));
  status(true);
  calls.toggleMic();
  const updates = () => data.send.mock.calls.filter(([, signal]) => signal.type === 'media');
  expect(updates()).toHaveLength(1);
  let finish!: () => void;
  data.send.mockReturnValueOnce(new Promise<void>((resolve) => (finish = resolve)));
  release();
  await vi.waitFor(() => expect(updates()).toHaveLength(2));
  expect(updates()[1][1]).toMatchObject({ mic: false });
  calls.toggleMic();
  calls.stopForSignOut();
  finish();
  await new Promise((resolve) => setTimeout(resolve, 0));
  expect(updates()).toHaveLength(2);
});

it('keeps the replacement camera muted if the user switches it off mid-flip', async () => {
  const { calls, data, getUserMedia, replaceTrack } = setup();
  const old = { stop: vi.fn(), enabled: true, readyState: 'live' };
  const replacement = { stop: vi.fn(), enabled: true, readyState: 'live' };
  const tracks = [old];
  const local = {
    getTracks: () => tracks,
    getVideoTracks: () => tracks,
    removeTrack: (track: typeof old) => tracks.splice(tracks.indexOf(track), 1),
    addTrack: (track: typeof old) => tracks.push(track),
  };
  vi.stubGlobal(
    'MediaStream',
    class {
      getTracks = () => tracks;
      getVideoTracks = () => tracks;
    },
  );
  getUserMedia.mockResolvedValueOnce(local).mockResolvedValueOnce({
    getVideoTracks: () => [replacement],
    getTracks: () => [replacement],
  });
  await calls.accept({ ...call, video: true });
  const [, , receive, status] = data.signals.mock.calls[0];
  status(true);
  receive({ type: 'join', from: 'bob' });
  let finish!: () => void;
  replaceTrack.mockReturnValueOnce(new Promise<void>((resolve) => (finish = resolve)));
  const flipping = calls.flipCam();
  await vi.waitFor(() => expect(replaceTrack).toHaveBeenCalledOnce());
  await calls.toggleCam();
  expect(old.enabled).toBe(false);
  expect(replacement.enabled).toBe(false);
  finish();
  await flipping;
  expect(calls.local()?.getVideoTracks()[0]).toBe(replacement);
  expect(replacement.enabled).toBe(false);
  expect(calls.camOn()).toBe(false);
  expect(old.stop).toHaveBeenCalledOnce();
});

it('allows just one camera switch while the browser is acquiring a camera', async () => {
  const { calls, stream, begin, getUserMedia } = setup();
  vi.spyOn(stream, 'getVideoTracks').mockReturnValue([{ stop: vi.fn() }]);
  await begin();
  let resolve!: (value: typeof stream) => void;
  getUserMedia.mockReturnValue(new Promise((done) => (resolve = done)));
  const first = calls.flipCam();
  const second = calls.flipCam();
  calls.stopForSignOut();
  resolve(stream);
  await Promise.all([first, second]);
  expect(getUserMedia).toHaveBeenCalledTimes(2);
});
