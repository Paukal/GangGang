import { Injectable, computed, inject, signal } from '@angular/core';
import type { RealtimeChannel } from '@supabase/supabase-js';
import { AuthService } from '../../core/auth.service';
import { displayName, shortName } from '../../core/club.service';
import { NotifyService } from '../../core/notify.service';
import { ChatService } from '../chat/chat.service';
import { MembersData, type MemberRow } from '../members/members.data';
import { CallData, type CallRow, type Signal } from './call.data';
import { Ringer } from './ringer';

/** Video works for the whole call (8 people at most); quality steps down as people join. */
export const MAX_VIDEO_PEOPLE = 8;

/**
 * Video sent to each person, by call size. Everyone sends to everyone, so with more people
 * each copy gets smaller to keep a phone's upload around 1–1.5 Mbit/s.
 */
function videoQuality(people: number): { scale: number; bitrate: number; fps: number } {
  if (people <= 2) return { scale: 1, bitrate: 800_000, fps: 24 };
  if (people <= 4) return { scale: 1.5, bitrate: 500_000, fps: 20 };
  if (people <= 6) return { scale: 2.5, bitrate: 260_000, fps: 15 };
  return { scale: 4, bitrate: 120_000, fps: 12 };
}
const HEARTBEAT_MS = 20_000;
/** An unanswered outgoing private call gives up after this long. */
const RING_TIMEOUT_MS = 45_000;

export interface CallPerson {
  userId: string;
  name: string;
  short: string;
  avatarPath: string | null;
  avatarUrl: string | null;
}

/** Someone else in my call, as the screen shows them. */
export interface PeerView extends CallPerson {
  stream: MediaStream | null;
  mic: boolean;
  cam: boolean;
  state: 'connecting' | 'connected' | 'reconnecting';
}

/** An emoji floating up the call screen. */
export interface Floater {
  id: number;
  emoji: string;
  /** Horizontal start, 0–1 across the screen. */
  x: number;
  from: string;
}

export interface Incoming {
  call: CallRow;
  caller: CallPerson;
  /** Channel name for group calls; null for a private call. */
  channelName: string | null;
}

interface Peer {
  pc: RTCPeerConnection;
  stream: MediaStream | null;
  mic: boolean;
  cam: boolean;
  state: PeerView['state'];
  pendingIce: RTCIceCandidateInit[];
  makingOffer: boolean;
}

/**
 * Voice and video calls, browser to browser (WebRTC "mesh": everyone connects to everyone,
 * fine for a few people). The database tracks who's in the call and rings people; connection
 * details go over the call's private Realtime topic.
 */
@Injectable({ providedIn: 'root' })
export class CallService {
  private readonly data = inject(CallData);
  private readonly auth = inject(AuthService);
  private readonly chat = inject(ChatService);
  private readonly membersData = inject(MembersData);
  private readonly notify = inject(NotifyService);
  private readonly ringer = new Ringer();

  /** My current call. */
  readonly call = signal<CallRow | null>(null);
  readonly phase = signal<'idle' | 'outgoing' | 'connecting' | 'in-call'>('idle');
  readonly peers = signal<PeerView[]>([]);
  readonly local = signal<MediaStream | null>(null);
  readonly micOn = signal(true);
  readonly camOn = signal(false);
  readonly facing = signal<'user' | 'environment'>('user');
  readonly connectedAt = signal<number | null>(null);
  /** A call ringing for me (or a group call I can join). */
  readonly incoming = signal<Incoming | null>(null);
  /** Calls running in my chats, by chat id ("Join call" in the chat header). */
  readonly active = signal<ReadonlyMap<string, CallRow>>(new Map());
  readonly chatName = signal('');
  /** Emoji reactions floating up the screen right now. */
  readonly floaters = signal<Floater[]>([]);
  private floaterId = 0;
  private lastReactions: number[] = [];
  /** More people than video allows: everyone is voice-only. */
  readonly videoBlocked = computed(() => this.peers().length + 1 > MAX_VIDEO_PEOPLE);

  private clubId: string | null = null;
  private members = new Map<string, MemberRow>();
  private stopWatch: (() => void) | null = null;
  private topic: RealtimeChannel | null = null;
  private readonly conns = new Map<string, Peer>();
  private ice: RTCIceServer[] = [];
  private heartbeat: ReturnType<typeof setInterval> | null = null;
  private ringTimeout: ReturnType<typeof setTimeout> | null = null;
  private wakeLock: { release(): Promise<void> } | null = null;

  private get me(): string | null {
    return this.auth.user()?.id ?? null;
  }

  // -- Club-wide watching ----------------------------------------------------------------------

  /** Starts listening for calls in the club (shell, once signed in). */
  async watch(clubId: string): Promise<void> {
    if (this.clubId === clubId) return;
    this.stopWatch?.();
    this.clubId = clubId;
    void this.loadMembers();
    this.stopWatch = this.data.watch(clubId, (c) => this.onCallChange(c));
    try {
      const list = await this.data.active(clubId);
      this.active.set(new Map(list.map((c) => [c.channel_id, c])));
    } catch (e) {
      console.warn(e);
    }
    addEventListener('pagehide', () => this.leaveQuietly());
  }

  person(userId: string | null): CallPerson {
    const m = userId ? this.members.get(userId) : undefined;
    const p = m?.profile;
    return {
      userId: userId ?? '',
      name: p ? displayName(p) : 'Member',
      short: p ? shortName(p) : 'Member',
      avatarPath: p?.avatar_path ?? null,
      avatarUrl: p?.avatar_url ?? null,
    };
  }

  private async loadMembers(): Promise<void> {
    if (!this.clubId) return;
    try {
      const list = await this.membersData.list(this.clubId, ['active', 'paused']);
      this.members = new Map(list.map((m) => [m.user_id, m]));
      // Names arrive after the first view was built.
      this.peers.update((v) => v.map((p) => ({ ...p, ...this.person(p.userId) })));
    } catch (e) {
      console.warn(e);
    }
  }

  private onCallChange(c: CallRow): void {
    this.active.update((m) => {
      const next = new Map(m);
      if (c.ended_at) {
        if (next.get(c.channel_id)?.id === c.id) next.delete(c.channel_id);
      } else next.set(c.channel_id, c);
      return next;
    });
    const mine = this.call();
    if (mine?.id === c.id) {
      this.call.set(c);
      if (c.ended_at) this.cleanup('Call ended');
      return;
    }
    if (this.incoming()?.call.id === c.id) {
      if (c.ended_at) this.dismissIncoming();
      else if (c.answered_at && this.chatKind(c.channel_id) === 'direct') this.dismissIncoming();
      return;
    }
    if (!c.ended_at && !c.answered_at && c.started_by !== this.me) void this.ring(c);
  }

  private chatKind(channelId: string): string | null {
    return this.chat.channels()?.find((ch) => ch.id === channelId)?.kind ?? null;
  }

  /** Shows the incoming call (with ringtone for private calls). */
  private async ring(c: CallRow): Promise<void> {
    if (this.call() || this.incoming()) return;
    const channel = this.chat.channels()?.find((ch) => ch.id === c.channel_id);
    if (channel?.muted && channel.kind !== 'direct') return;
    const direct = (channel?.kind ?? 'direct') === 'direct';
    this.incoming.set({
      call: c,
      caller: this.person(c.started_by),
      channelName: direct ? null : (channel?.name ?? 'a channel'),
    });
    if (direct) this.ringer.incoming();
    if (!this.members.size) await this.loadMembers();
    this.incoming.update((i) =>
      i && i.call.id === c.id ? { ...i, caller: this.person(c.started_by) } : i,
    );
  }

  /** Opened from a notification link (`?call=`). */
  async openFromLink(callId: string): Promise<void> {
    if (this.call()?.id === callId) return;
    try {
      const c = await this.data.get(callId);
      if (!c || c.ended_at) {
        this.notify.success('That call has ended.');
        return;
      }
      if (this.chatKind(c.channel_id) === 'direct' && !c.answered_at) {
        this.dismissIncoming();
        await this.ring(c);
      } else {
        await this.accept(c);
      }
    } catch (e) {
      this.notify.error(e, 'Could not open the call.');
    }
  }

  dismissIncoming(): void {
    this.ringer.stop();
    this.incoming.set(null);
  }

  // -- Starting, answering, leaving ---------------------------------------------------------------

  /** Calls a chat: a private chat rings the other person, a channel starts a group call. */
  async start(channelId: string, video: boolean, name: string): Promise<void> {
    if (this.call()) {
      this.notify.success("You're already in a call.");
      return;
    }
    if (!(await this.openMedia(video))) return;
    try {
      const c = await this.data.start(channelId, video);
      this.chatName.set(name);
      if (c.started_by !== this.me) {
        // Someone started one a moment earlier: join theirs.
        await this.enter(await this.data.join(c.id));
        return;
      }
      await this.enter(c);
      if (this.chatKind(channelId) === 'direct') {
        this.phase.set('outgoing');
        this.ringer.outgoing();
        this.ringTimeout = setTimeout(() => {
          if (this.phase() === 'outgoing') void this.hangUp('No answer');
        }, RING_TIMEOUT_MS);
      }
    } catch (e) {
      this.stopMedia();
      this.notify.error(e, 'Could not start the call.');
    }
  }

  async accept(c: CallRow): Promise<void> {
    this.dismissIncoming();
    if (this.call()) {
      this.notify.success("You're already in a call.");
      return;
    }
    if (!(await this.openMedia(c.video && !this.videoBlocked()))) return;
    try {
      const joined = await this.data.join(c.id);
      const channel = this.chat.channels()?.find((ch) => ch.id === c.channel_id);
      this.chatName.set(
        channel?.kind === 'direct' ? this.person(c.started_by).name : (channel?.name ?? 'Call'),
      );
      await this.enter(joined);
    } catch (e) {
      this.stopMedia();
      this.notify.error(e, 'Could not join the call.');
    }
  }

  async decline(): Promise<void> {
    const inc = this.incoming();
    this.dismissIncoming();
    if (!inc || inc.channelName) return; // group call: just don't join
    try {
      await this.data.leave(inc.call.id, true);
    } catch (e) {
      console.warn(e);
    }
  }

  async hangUp(reason?: string): Promise<void> {
    const c = this.call();
    if (!c) return;
    const me = this.me;
    if (this.topic && me) this.data.send(this.topic, { type: 'bye', from: me });
    this.cleanup(reason);
    try {
      await this.data.leave(c.id);
    } catch (e) {
      console.warn(e);
    }
  }

  // -- Emoji reactions --------------------------------------------------------------------------

  /** Sends an emoji that floats up on everyone's screen (at most ~6 a second). */
  react(emoji: string): void {
    const me = this.me;
    if (!me || !this.topic) return;
    const now = Date.now();
    this.lastReactions = this.lastReactions.filter((t) => now - t < 1000);
    if (this.lastReactions.length >= 6) return;
    this.lastReactions.push(now);
    this.data.send(this.topic, { type: 'react', from: me, emoji });
    this.float(emoji, me);
  }

  private float(emoji: string, from: string): void {
    if (!emoji || emoji.length > 40) return;
    const f: Floater = { id: ++this.floaterId, emoji, x: 0.15 + Math.random() * 0.7, from };
    // Keep the screen readable: at most 30 at once.
    this.floaters.update((list) => [...list.slice(-29), f]);
    setTimeout(() => this.floaters.update((list) => list.filter((x) => x.id !== f.id)), 3200);
  }

  // -- Media -------------------------------------------------------------------------------------

  toggleMic(): void {
    const on = !this.micOn();
    this.local()
      ?.getAudioTracks()
      .forEach((t) => (t.enabled = on));
    this.micOn.set(on);
    this.announceMedia();
  }

  async toggleCam(): Promise<void> {
    const stream = this.local();
    if (!stream) return;
    if (this.camOn()) {
      stream.getVideoTracks().forEach((t) => (t.enabled = false));
      this.camOn.set(false);
      this.announceMedia();
      return;
    }
    if (this.videoBlocked()) {
      this.notify.success(`Video works with up to ${MAX_VIDEO_PEOPLE} people in a call.`);
      return;
    }
    const existing = stream.getVideoTracks()[0];
    if (existing && existing.readyState === 'live') {
      existing.enabled = true;
    } else {
      try {
        const cam = await navigator.mediaDevices.getUserMedia({ video: this.videoConstraints() });
        const track = cam.getVideoTracks()[0];
        stream.addTrack(track);
        this.local.set(new MediaStream(stream.getTracks()));
        // Voice call turning video on: add the camera to every connection and renegotiate.
        for (const [userId, peer] of this.conns) {
          peer.pc.addTrack(track, stream);
          void this.offer(userId, peer);
        }
      } catch (e) {
        this.notify.error(e, 'Could not turn the camera on.');
        return;
      }
    }
    this.camOn.set(true);
    this.announceMedia();
  }

  /** Front ↔ back camera. */
  async flipCam(): Promise<void> {
    const stream = this.local();
    const old = stream?.getVideoTracks()[0];
    if (!stream || !old) return;
    const facing = this.facing() === 'user' ? 'environment' : 'user';
    try {
      const cam = await navigator.mediaDevices.getUserMedia({
        video: { ...this.videoConstraints(), facingMode: facing },
      });
      const track = cam.getVideoTracks()[0];
      track.enabled = this.camOn();
      for (const peer of this.conns.values()) {
        const sender = peer.pc.getSenders().find((s) => s.track?.kind === 'video');
        await sender?.replaceTrack(track);
        void this.applyQuality();
      }
      stream.removeTrack(old);
      old.stop();
      stream.addTrack(track);
      this.local.set(new MediaStream(stream.getTracks()));
      this.facing.set(facing);
    } catch (e) {
      this.notify.error(e, 'Could not switch the camera.');
    }
  }

  private videoConstraints(): MediaTrackConstraints {
    return {
      facingMode: this.facing(),
      width: { ideal: 640 },
      height: { ideal: 480 },
      frameRate: { ideal: 24, max: 30 },
    };
  }

  private async openMedia(video: boolean): Promise<boolean> {
    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true },
        video: video ? this.videoConstraints() : false,
      });
      this.local.set(stream);
      this.micOn.set(true);
      this.camOn.set(video);
      return true;
    } catch (e) {
      const name = (e as { name?: string })?.name;
      this.notify.error(
        e,
        name === 'NotAllowedError'
          ? `Allow the microphone${video ? ' and camera' : ''} for GangGang to call.`
          : `Could not use the microphone${video ? ' or camera' : ''}.`,
      );
      return false;
    }
  }

  private stopMedia(): void {
    this.local()
      ?.getTracks()
      .forEach((t) => t.stop());
    this.local.set(null);
  }

  private announceMedia(): void {
    const me = this.me;
    if (this.topic && me)
      this.data.send(this.topic, { type: 'media', from: me, mic: this.micOn(), cam: this.camOn() });
  }

  // -- Connecting --------------------------------------------------------------------------------

  /** Joins the call's topic and announces me; people already there send me offers. */
  private async enter(c: CallRow): Promise<void> {
    this.call.set(c);
    this.phase.set('connecting');
    this.ice = await this.data.iceServers();
    const me = this.me!;
    this.topic = this.data.signals(
      c.id,
      (s) => void this.onSignal(s),
      () => {
        this.data.send(this.topic!, { type: 'join', from: me });
        this.announceMedia();
      },
    );
    this.heartbeat = setInterval(() => {
      void this.data.heartbeat(c.id).then(
        (alive) => {
          if (!alive && this.call()?.id === c.id) this.cleanup('Call ended');
        },
        () => undefined,
      );
    }, HEARTBEAT_MS);
    void this.keepScreenOn();
    // Alone in a group call: show it as running while waiting for others.
    if (this.chatKind(c.channel_id) !== 'direct') this.phase.set('in-call');
  }

  private async onSignal(s: Signal): Promise<void> {
    const me = this.me;
    if (!me || s.from === me) return;
    if ('to' in s && s.to !== me) return;
    switch (s.type) {
      case 'join': {
        // Rejoin after a reload: start over with that person.
        this.dropPeer(s.from);
        const peer = this.createPeer(s.from);
        await this.offer(s.from, peer);
        this.announceMedia();
        break;
      }
      case 'offer': {
        const peer = this.conns.get(s.from) ?? this.createPeer(s.from);
        // Both sides renegotiating at once: the "polite" side (larger id) gives way.
        const collision = peer.makingOffer || peer.pc.signalingState !== 'stable';
        if (collision && me < s.from) return;
        await peer.pc.setRemoteDescription({ type: 'offer', sdp: s.sdp });
        await this.flushIce(peer);
        await peer.pc.setLocalDescription(await peer.pc.createAnswer());
        this.data.send(this.topic!, {
          type: 'answer',
          from: me,
          to: s.from,
          sdp: peer.pc.localDescription!.sdp,
        });
        break;
      }
      case 'answer': {
        const peer = this.conns.get(s.from);
        if (!peer || peer.pc.signalingState !== 'have-local-offer') return;
        await peer.pc.setRemoteDescription({ type: 'answer', sdp: s.sdp });
        await this.flushIce(peer);
        void this.applyQuality();
        break;
      }
      case 'ice': {
        const peer = this.conns.get(s.from) ?? this.createPeer(s.from);
        if (peer.pc.remoteDescription)
          await peer.pc.addIceCandidate(s.candidate).catch(() => undefined);
        else peer.pendingIce.push(s.candidate);
        break;
      }
      case 'media': {
        const peer = this.conns.get(s.from);
        if (!peer) return;
        peer.mic = s.mic;
        peer.cam = s.cam;
        this.refresh();
        break;
      }
      case 'bye': {
        this.dropPeer(s.from);
        break;
      }
      case 'react': {
        if (this.conns.has(s.from)) this.float(s.emoji, s.from);
        break;
      }
    }
  }

  private createPeer(userId: string): Peer {
    const pc = new RTCPeerConnection({ iceServers: this.ice });
    const peer: Peer = {
      pc,
      stream: null,
      mic: true,
      cam: false,
      state: 'connecting',
      pendingIce: [],
      makingOffer: false,
    };
    this.conns.set(userId, peer);
    const local = this.local();
    local?.getTracks().forEach((t) => pc.addTrack(t, local));
    // A voice call can still receive video if the other side turns the camera on.
    if (!local?.getVideoTracks().length) pc.addTransceiver('video', { direction: 'recvonly' });
    pc.onicecandidate = (e) => {
      if (e.candidate && this.topic && this.me)
        this.data.send(this.topic, {
          type: 'ice',
          from: this.me,
          to: userId,
          candidate: e.candidate.toJSON(),
        });
    };
    pc.ontrack = (e) => {
      peer.stream = e.streams[0] ?? new MediaStream([e.track]);
      e.track.onunmute = () => this.refresh();
      this.refresh();
    };
    pc.onconnectionstatechange = () => {
      const st = pc.connectionState;
      if (st === 'connected') {
        peer.state = 'connected';
        this.onConnected();
      } else if (st === 'disconnected') {
        peer.state = 'reconnecting';
      } else if (st === 'failed') {
        peer.state = 'reconnecting';
        // Try another network path (e.g. Wi-Fi → mobile data).
        void this.offer(userId, peer, true);
      }
      this.refresh();
    };
    this.refresh();
    return peer;
  }

  private async offer(userId: string, peer: Peer, iceRestart = false): Promise<void> {
    const me = this.me;
    if (!me || !this.topic) return;
    try {
      peer.makingOffer = true;
      await peer.pc.setLocalDescription(await peer.pc.createOffer({ iceRestart }));
      this.data.send(this.topic, {
        type: 'offer',
        from: me,
        to: userId,
        sdp: peer.pc.localDescription!.sdp,
      });
    } catch (e) {
      console.warn('Offer failed', e);
    } finally {
      peer.makingOffer = false;
    }
  }

  private async flushIce(peer: Peer): Promise<void> {
    const list = peer.pendingIce.splice(0);
    for (const c of list) await peer.pc.addIceCandidate(c).catch(() => undefined);
  }

  private onConnected(): void {
    if (this.phase() !== 'in-call') this.phase.set('in-call');
    if (this.ringTimeout) clearTimeout(this.ringTimeout);
    this.ringTimeout = null;
    this.ringer.stop();
    if (!this.connectedAt()) this.connectedAt.set(Date.now());
    if (this.videoBlocked() && this.camOn()) void this.toggleCam();
    void this.applyQuality();
  }

  /** Sets the size, data rate and frame rate of my video for the current call size. */
  private async applyQuality(): Promise<void> {
    const q = videoQuality(this.conns.size + 1);
    for (const peer of this.conns.values()) {
      const sender = peer.pc.getSenders().find((x) => x.track?.kind === 'video');
      if (!sender) continue;
      try {
        const params = sender.getParameters();
        if (!params.encodings?.length) continue; // not negotiated yet; applied once connected
        for (const e of params.encodings) {
          e.scaleResolutionDownBy = q.scale;
          e.maxBitrate = q.bitrate;
          e.maxFramerate = q.fps;
        }
        await sender.setParameters(params);
      } catch (e) {
        console.warn('Could not set video quality', e);
      }
    }
  }

  private dropPeer(userId: string): void {
    const peer = this.conns.get(userId);
    if (!peer) return;
    peer.pc.close();
    this.conns.delete(userId);
    this.refresh();
    // Fewer people: everyone else's copy can be sharper again.
    void this.applyQuality();
    // A private call ends when the other person leaves.
    const c = this.call();
    if (
      c &&
      !this.conns.size &&
      this.chatKind(c.channel_id) === 'direct' &&
      this.phase() === 'in-call'
    )
      void this.hangUp('Call ended');
  }

  private refresh(): void {
    this.peers.set(
      [...this.conns.entries()].map(([userId, p]) => ({
        ...this.person(userId),
        stream: p.stream,
        mic: p.mic,
        cam: p.cam,
        state: p.state,
      })),
    );
  }

  private async keepScreenOn(): Promise<void> {
    try {
      const wl = (
        navigator as Navigator & {
          wakeLock?: { request(type: 'screen'): Promise<{ release(): Promise<void> }> };
        }
      ).wakeLock;
      this.wakeLock = (await wl?.request('screen')) ?? null;
    } catch {
      this.wakeLock = null;
    }
  }

  private leaveQuietly(): void {
    const c = this.call();
    if (!c) return;
    if (this.topic && this.me) this.data.send(this.topic, { type: 'bye', from: this.me });
    void this.data.leave(c.id).catch(() => undefined);
  }

  private cleanup(reason?: string): void {
    for (const peer of this.conns.values()) peer.pc.close();
    this.conns.clear();
    if (this.topic) this.data.close(this.topic);
    this.topic = null;
    if (this.heartbeat) clearInterval(this.heartbeat);
    this.heartbeat = null;
    if (this.ringTimeout) clearTimeout(this.ringTimeout);
    this.ringTimeout = null;
    this.ringer.stop();
    void this.wakeLock?.release().catch(() => undefined);
    this.wakeLock = null;
    this.stopMedia();
    const was = this.call();
    this.call.set(null);
    this.phase.set('idle');
    this.peers.set([]);
    this.connectedAt.set(null);
    this.facing.set('user');
    this.floaters.set([]);
    if (was && reason) this.notify.success(reason);
  }
}
