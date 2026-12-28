import { Injectable, inject } from '@angular/core';
import type { RealtimeChannel } from '@supabase/supabase-js';
import { SUPABASE } from '../../core/supabase';
import type { Json, Tables } from '../../data/database.types';

// A retry waits for the previous admission to settle. Allow a short window
// for a late reply after the 15s media cutoff, then release a stalled fetch.
const ADMISSION_TIMEOUT_MS = 20_000;

export type CallRow = Tables<'calls'>;
export type CallParticipantRow = Tables<'call_participants'>;

/** Messages exchanged on the call's private Realtime topic to connect browsers. */
export type Signal =
  | { type: 'join'; from: string }
  | { type: 'offer'; from: string; to: string; sdp: string }
  | { type: 'answer'; from: string; to: string; sdp: string }
  | { type: 'ice'; from: string; to: string; candidate: RTCIceCandidateInit }
  | { type: 'media'; from: string; mic: boolean; cam: boolean }
  | { type: 'bye'; from: string }
  | { type: 'react'; from: string; emoji: string };

type OutgoingSignal = Signal extends infer S ? (S extends Signal ? Omit<S, 'from'> : never) : never;
type Departure = { decline: true } | { admissionId: string; notifyPeers?: boolean };

/** Database side of calls: start/join/leave, relay servers, live changes. */
@Injectable({ providedIn: 'root' })
export class CallData {
  private readonly supabase = inject(SUPABASE);

  async start(channelId: string, video: boolean, admissionId: string): Promise<CallRow> {
    const { data, error } = await this.supabase
      .rpc('start_call', {
        p_channel_id: channelId,
        p_video: video,
        p_admission_id: admissionId,
      })
      .abortSignal(AbortSignal.timeout(ADMISSION_TIMEOUT_MS));
    if (error) throw error;
    return data as CallRow;
  }

  async join(callId: string, admissionId: string): Promise<CallRow> {
    const { data, error } = await this.supabase
      .rpc('join_call', {
        p_call_id: callId,
        p_admission_id: admissionId,
      })
      .abortSignal(AbortSignal.timeout(ADMISSION_TIMEOUT_MS));
    if (error) throw error;
    return data as CallRow;
  }

  async leave(callId: string, departure: Departure): Promise<void> {
    const { error } = await this.supabase
      .rpc('leave_call', {
        p_call_id: callId,
        ...('decline' in departure
          ? { p_decline: true }
          : { p_admission_id: departure.admissionId, p_notify_peers: departure.notifyPeers }),
      })
      .abortSignal(AbortSignal.timeout(8000));
    if (error) throw error;
  }

  /** False when the call has ended (or you're no longer in it). */
  async heartbeat(callId: string): Promise<boolean> {
    const { data, error } = await this.supabase
      .rpc('call_heartbeat', { p_call_id: callId })
      .abortSignal(AbortSignal.timeout(8000));
    if (error) throw error;
    return !!data;
  }

  async get(callId: string): Promise<CallRow | null> {
    const { data, error } = await this.supabase
      .from('calls')
      .select('*')
      .eq('id', callId)
      .maybeSingle();
    if (error) throw error;
    return data;
  }

  /** Calls running in my chats right now (RLS shows only chats I can see). */
  async active(clubId: string): Promise<CallRow[]> {
    const { data, error } = await this.supabase
      .from('calls')
      .select('*')
      .eq('club_id', clubId)
      .is('ended_at', null);
    if (error) throw error;
    return data ?? [];
  }

  async participants(callId: string): Promise<CallParticipantRow[]> {
    const { data, error } = await this.supabase
      .from('call_participants')
      .select('*')
      .eq('call_id', callId)
      .is('left_at', null)
      .abortSignal(AbortSignal.timeout(8000));
    if (error) throw error;
    return data ?? [];
  }

  /** STUN plus, when set up, Cloudflare's TURN relay (short-lived credentials). */
  async iceServers(): Promise<RTCIceServer[]> {
    try {
      const { data, error } = await this.supabase.functions.invoke<{ iceServers: RTCIceServer[] }>(
        'call-ice',
        { method: 'POST' },
      );
      if (error || !data?.iceServers?.length) throw error ?? new Error('No ICE servers');
      return data.iceServers;
    } catch (e) {
      console.warn('Call relay unavailable, connecting directly only', e);
      return [{ urls: ['stun:stun.cloudflare.com:3478', 'stun:stun.l.google.com:19302'] }];
    }
  }

  /** Any call in the club started, answered or ended. */
  watch(clubId: string, onChange: (call: CallRow) => void): () => void {
    const channel = this.supabase
      .channel(`calls-club:${clubId}`)
      .on(
        'postgres_changes',
        { event: '*', schema: 'public', table: 'calls', filter: `club_id=eq.${clubId}` },
        (p) => {
          const row = (p.new && Object.keys(p.new).length ? p.new : p.old) as CallRow;
          if (row?.id) onChange(row);
        },
      )
      .subscribe();
    return () => void this.supabase.removeChannel(channel);
  }

  /** The call's private topic for connecting browsers. */
  signals(
    callId: string,
    user: string,
    onSignal: (s: Signal) => void,
    onStatus: (ready: boolean) => void,
  ): RealtimeChannel {
    const channel = this.supabase.channel(`call-signal:${callId}:${user}`, {
      config: { private: true },
    });
    channel
      .on('broadcast', { event: 'signal' }, ({ payload }) => {
        if (payload && typeof payload.from === 'string') onSignal(payload as Signal);
      })
      .subscribe((status) => onStatus(status === 'SUBSCRIBED'));
    return channel;
  }

  async send(callId: string, signal: OutgoingSignal): Promise<void> {
    const { error } = await this.supabase
      .rpc('send_call_signal', { p_call_id: callId, p_signal: signal as Json })
      .abortSignal(AbortSignal.timeout(8000));
    if (error) throw error;
  }

  close(channel: RealtimeChannel): void {
    void this.supabase.removeChannel(channel);
  }
}
