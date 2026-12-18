import type { CallKind, CallRejectReason, ControlMessage } from '../protocol/control';
import { randomId } from '../lib/ids';
import type { MediaSlots, PeerLink } from '../rtc/PeerLink';
import { INITIAL_MEDIA, type CallOutcome, type CallStats, type CallView, type MediaDeviceOption, type MediaView } from './types';
import { describeMediaError, isMediaError } from './mediaErrors';

const RING_TIMEOUT_MS = 45_000;
const ENDED_DISPLAY_MS = 4_000;
const STATS_ACTIVE_MS = 2_000;
const STATS_CONNECTING_MS = 500;

/** Modest defaults: good quality for a two-person call without maxing out CPU or uplink. */
const AUDIO_CONSTRAINTS: MediaTrackConstraints = { echoCancellation: true, noiseSuppression: true, autoGainControl: true };
const VIDEO_CONSTRAINTS: MediaTrackConstraints = {
  width: { ideal: 1280 },
  height: { ideal: 720 },
  frameRate: { ideal: 30, max: 30 },
};
const CAMERA_MAX_BITRATE = 1_200_000;
const SCREEN_MAX_BITRATE = 2_500_000;

type Acquired = { ok: true; mic: MediaStreamTrack; cam: MediaStreamTrack | null; warning: string | null } | { ok: false; message: string };

export interface CallManagerDeps {
  publish(patch: { call?: CallView; media?: MediaView }): void;
  notify(kind: 'info' | 'success' | 'warning' | 'error', text: string): void;
  /** Injectable for tests; defaults to the browser's. */
  mediaDevices?: MediaDevices | undefined;
}

interface Attached {
  link: PeerLink;
  slots: MediaSlots;
  peer: string;
  remoteAudio: MediaStream;
  remoteCamera: MediaStream;
  remoteScreen: MediaStream;
}

/**
 * Voice, video and screen sharing for the current peer session.
 *
 * Media travels on the session's own RTCPeerConnection through three pre-negotiated
 * transceivers, so every start/stop is `replaceTrack()` and never renegotiates. Calls are
 * negotiated with control-channel messages. Rules:
 *  - permissions are requested only on a user action (start, accept, camera on, share);
 *  - no local track is attached to a sender before the call is accepted;
 *  - every async step re-checks the call id, so a late permission result after a hang-up
 *    stops its tracks at once;
 *  - every exit path (hang-up, decline, remote end, session end, page hide) stops hardware.
 */
export class CallManager {
  private call: CallView = { phase: 'idle' };
  private media: MediaView = { ...INITIAL_MEDIA };
  private attached: Attached | null = null;

  private micTrack: MediaStreamTrack | null = null;
  private camTrack: MediaStreamTrack | null = null;
  private screenTrack: MediaStreamTrack | null = null;
  /** True once the call was accepted and local mic/camera may be sent. */
  private sending = false;
  private localCamera: MediaStream | null = null;
  private localScreen: MediaStream | null = null;

  private ringTimer: ReturnType<typeof setTimeout> | null = null;
  private endedTimer: ReturnType<typeof setTimeout> | null = null;
  /** Our own call was still asking for the microphone when theirs arrived: join theirs once it is ready. */
  private joinOnReady: { ours: string; theirs: string } | null = null;
  private statsTimer: ReturnType<typeof setTimeout> | null = null;
  private statsBase: { at: number; sent: number; recv: number; packets: number; lost: number; mediaPackets: number } | null = null;
  private readonly devices: MediaDevices | undefined;

  constructor(private readonly deps: CallManagerDeps) {
    this.devices = deps.mediaDevices ?? (typeof navigator !== 'undefined' ? navigator.mediaDevices : undefined);
    this.media = {
      ...INITIAL_MEDIA,
      screenSupported: typeof this.devices?.getDisplayMedia === 'function',
      speakerSelectable: typeof HTMLMediaElement !== 'undefined' && 'setSinkId' in HTMLMediaElement.prototype,
    };
    this.devices?.addEventListener?.('devicechange', () => void this.refreshDevices());
  }

  // --- Session wiring -----------------------------------------------------------------

  /** Called when a peer session becomes connected. */
  attach(link: PeerLink, peer: string): void {
    this.detach(null);
    const slots = link.media;
    const callsSupported = slots !== null && typeof this.devices?.getUserMedia === 'function';
    if (slots) {
      this.attached = {
        link,
        slots,
        peer,
        remoteAudio: new MediaStream([slots.audio.receiver.track]),
        remoteCamera: new MediaStream([slots.camera.receiver.track]),
        remoteScreen: new MediaStream([slots.screen.receiver.track]),
      };
    }
    this.setMedia({ callsSupported, screenSupported: slots !== null && typeof this.devices?.getDisplayMedia === 'function', version: this.media.version + 1 });
  }

  /**
   * Called when the session ends (or before a new one). Stops all local hardware and resets.
   * `reason` is shown if a call was in progress.
   */
  detach(reason: string | null): void {
    const c = this.call;
    if (c.phase !== 'idle' && c.phase !== 'ended' && reason) {
      this.finish('failed', reason, false);
    } else {
      this.stopLocal({ mic: true, cam: true, screen: true });
      this.clearTimers();
      this.setCall({ phase: 'idle' });
    }
    this.stopScreenTrack();
    this.attached = null;
    this.sending = false;
    this.setMedia({
      callsSupported: false,
      remote: { mic: false, cam: false, screen: false },
      stats: null,
      version: this.media.version + 1,
    });
  }

  get view(): { call: CallView; media: MediaView } {
    return { call: this.call, media: this.media };
  }

  /** Streams for media elements. Read again whenever `media.version` changes. */
  get streams() {
    return {
      localCamera: this.localCamera,
      localScreen: this.localScreen,
      remoteAudio: this.attached?.remoteAudio ?? null,
      remoteCamera: this.attached?.remoteCamera ?? null,
      remoteScreen: this.attached?.remoteScreen ?? null,
    };
  }

  /** Handles call-related control messages. Returns true if the message was consumed. */
  handle(msg: ControlMessage): boolean {
    switch (msg.t) {
      case 'call-invite':
        this.onInvite(msg.id, msg.kind);
        return true;
      case 'call-accept':
        this.onAccept(msg.id);
        return true;
      case 'call-reject':
        this.onReject(msg.id, msg.reason);
        return true;
      case 'call-cancel':
        this.onCancel(msg.id);
        return true;
      case 'call-end':
        this.onRemoteEnd(msg.id);
        return true;
      case 'media-state':
        this.setMedia({ remote: { mic: msg.mic, cam: msg.cam, screen: msg.screen } });
        if (msg.screen) this.ensureStats();
        return true;
      default:
        return false;
    }
  }

  // --- User actions -----------------------------------------------------------------------

  async startCall(kind: CallKind): Promise<void> {
    const a = this.attached;
    if (!a || !this.media.callsSupported) return;
    if (this.call.phase !== 'idle' && this.call.phase !== 'ended') return;
    const id = randomId(12);
    this.clearTimer('endedTimer');
    this.setCall({ phase: 'preparing', id, kind, peer: a.peer, direction: 'outgoing' });

    const got = await this.acquireForCall(kind);
    const join = this.joinOnReady?.ours === id ? this.joinOnReady.theirs : null;
    if (join) {
      this.joinOnReady = null;
      return this.completeAccept(join, got);
    }
    if (!this.isCurrent(id, 'preparing')) return this.releaseIfStale(got);
    if (!got.ok) return this.finish('failed', got.message, false);
    this.adopt(got);
    const actualKind: CallKind = this.camTrack ? 'video' : 'audio';

    if (!this.send({ t: 'call-invite', id, kind: actualKind })) return this.finish('failed', 'The connection is not ready.', false);
    this.setCall({ phase: 'outgoing', id, kind: actualKind, peer: a.peer, direction: 'outgoing', since: Date.now() });
    this.ringTimer = setTimeout(() => {
      if (this.isCurrent(id, 'outgoing')) {
        this.send({ t: 'call-cancel', id });
        this.finish('no-answer', `${a.peer} did not answer.`, false);
      }
    }, RING_TIMEOUT_MS);
  }

  async acceptCall(withVideo: boolean): Promise<void> {
    const c = this.call;
    if (c.phase !== 'incoming') return;
    const { id, peer } = c;
    const kind: CallKind = withVideo ? 'video' : 'audio';
    this.setCall({ phase: 'preparing', id, kind: c.kind, peer, direction: 'incoming' });

    this.completeAccept(id, await this.acquireForCall(kind));
  }

  /** Answers incoming call `id` with freshly acquired media, unless it was abandoned meanwhile. */
  private completeAccept(id: string, got: Acquired): void {
    if (!this.isCurrent(id, 'preparing')) return this.releaseIfStale(got);
    if (!got.ok) {
      this.send({ t: 'call-reject', id, reason: 'no-device' });
      return this.finish('failed', got.message, false);
    }
    this.adopt(got);
    this.beginSending();
    this.send({ t: 'call-accept', id, video: this.camTrack !== null });
    this.toConnecting();
  }

  declineCall(): void {
    const c = this.call;
    if (c.phase !== 'incoming') return;
    this.send({ t: 'call-reject', id: c.id, reason: 'declined' });
    this.finish('declined', 'You declined the call.', false);
  }

  /** Hang up, cancel or abandon, whatever the current phase. */
  endCall(): void {
    const c = this.call;
    switch (c.phase) {
      case 'preparing':
        if (c.direction === 'incoming') this.send({ t: 'call-reject', id: c.id, reason: 'declined' });
        return this.finish('cancelled', 'Call cancelled.', false);
      case 'outgoing':
        this.send({ t: 'call-cancel', id: c.id });
        return this.finish('cancelled', 'Call cancelled.', false);
      case 'incoming':
        return this.declineCall();
      case 'connecting':
      case 'active':
        this.send({ t: 'call-end', id: c.id });
        return this.finish('ended', 'Call ended.', true);
      default:
        return;
    }
  }

  toggleMic(): void {
    const t = this.micTrack;
    if (!t) return;
    t.enabled = !t.enabled;
    this.setLocal({ micMuted: !t.enabled });
    this.sendMediaState();
  }

  async toggleCamera(): Promise<void> {
    if (!this.inCall()) return;
    if (this.camTrack) {
      await this.replace('camera', null);
      this.stopLocal({ cam: true });
      this.sendMediaState();
      return;
    }
    const id = this.callId();
    const track = await this.getTrack('video', this.media.devices.camId);
    if (!track.ok) return this.deps.notify('error', track.message);
    if (this.callId() !== id || !this.inCall()) return track.track.stop();
    this.setCamTrack(track.track);
    if (this.sending) await this.replace('camera', track.track, CAMERA_MAX_BITRATE);
    this.sendMediaState();
  }

  /** Next camera (front/back on phones). */
  async switchCamera(): Promise<void> {
    const cams = this.media.devices.cams;
    if (!this.camTrack || cams.length < 2) return;
    const current = this.camTrack.getSettings().deviceId ?? this.media.devices.camId;
    const next = cams[(cams.findIndex((c) => c.id === current) + 1) % cams.length];
    await this.selectCamera(next.id);
  }

  async selectCamera(deviceId: string): Promise<void> {
    if (!this.camTrack) {
      this.setDevices({ camId: deviceId });
      return;
    }
    const id = this.callId();
    const track = await this.getTrack('video', deviceId);
    if (!track.ok) return this.deps.notify('error', track.message);
    if (this.callId() !== id || !this.camTrack) return track.track.stop();
    const old = this.camTrack;
    this.setCamTrack(track.track);
    if (this.sending) await this.replace('camera', track.track, CAMERA_MAX_BITRATE);
    old.stop();
    this.setDevices({ camId: deviceId });
  }

  async selectMicrophone(deviceId: string): Promise<void> {
    if (!this.micTrack) {
      this.setDevices({ micId: deviceId });
      return;
    }
    const id = this.callId();
    const track = await this.getTrack('audio', deviceId);
    if (!track.ok) return this.deps.notify('error', track.message);
    if (this.callId() !== id || !this.micTrack) return track.track.stop();
    const old = this.micTrack;
    track.track.enabled = old.enabled;
    this.micTrack = track.track;
    if (this.sending) await this.replace('audio', track.track);
    old.stop();
    this.setDevices({ micId: deviceId });
  }

  selectSpeaker(deviceId: string): void {
    this.setDevices({ speakerId: deviceId });
  }

  async startScreenShare(): Promise<void> {
    if (!this.attached || this.screenTrack || !this.media.screenSupported) return;
    const session = this.attached;
    let stream: MediaStream;
    try {
      stream = await this.devices!.getDisplayMedia({ video: { frameRate: { ideal: 15, max: 30 } }, audio: false });
    } catch (err) {
      // Closing the browser's picker is a normal cancel, not an error worth a notice.
      if (isMediaError(err, 'NotAllowedError')) return;
      return this.deps.notify('error', describeMediaError(err, 'screen'));
    }
    const track = stream.getVideoTracks()[0];
    if (!track) return;
    if (this.attached !== session) return track.stop(); // session ended while the picker was open
    track.contentHint = 'detail';
    track.addEventListener('ended', () => {
      // The browser's own "Stop sharing" control.
      if (this.screenTrack === track) void this.stopScreenShare();
    });
    this.screenTrack = track;
    this.localScreen = new MediaStream([track]);
    await this.replace('screen', track, SCREEN_MAX_BITRATE);
    this.setLocal({ screen: true }, true);
    this.sendMediaState();
    this.ensureStats();
  }

  async stopScreenShare(): Promise<void> {
    if (!this.screenTrack) return;
    await this.replace('screen', null);
    this.stopScreenTrack();
    this.sendMediaState();
  }

  // --- Remote events -------------------------------------------------------------------

  private onInvite(id: string, kind: CallKind): void {
    const a = this.attached;
    if (!a) return;
    if (!this.media.callsSupported) {
      this.send({ t: 'call-reject', id, reason: 'no-device' });
      return;
    }
    const c = this.call;
    // Both sides called each other at once: the session's offerer keeps its invite; the
    // answerer accepts it with the media it already has (it asked for a call too).
    if (c.phase === 'outgoing') {
      if (a.link.role === 'offerer') return;
      this.clearTimer('ringTimer');
      this.setCall({ phase: 'connecting', id, kind: c.kind === 'video' || kind === 'video' ? 'video' : 'audio', peer: a.peer, direction: 'incoming', since: Date.now() });
      this.beginSending();
      this.send({ t: 'call-accept', id, video: this.camTrack !== null });
      this.toConnecting();
      return;
    }
    if (c.phase === 'preparing' && c.direction === 'outgoing') {
      // We asked to call too, but our microphone prompt is still open, so no invite of ours is out.
      // Join their call: the media we are acquiring answers it once (and if) the prompt is granted.
      this.joinOnReady = { ours: c.id, theirs: id };
      this.setCall({ phase: 'preparing', id, kind: c.kind === 'video' || kind === 'video' ? 'video' : 'audio', peer: a.peer, direction: 'incoming' });
      return;
    }
    if (c.phase !== 'idle' && c.phase !== 'ended') {
      this.send({ t: 'call-reject', id, reason: 'busy' });
      return;
    }
    this.clearTimer('endedTimer');
    this.setCall({ phase: 'incoming', id, kind, peer: a.peer, direction: 'incoming', since: Date.now() });
  }

  private onAccept(id: string): void {
    if (!this.isCurrent(id, 'outgoing')) return;
    this.clearTimer('ringTimer');
    this.beginSending();
    this.toConnecting();
  }

  private onReject(id: string, reason: CallRejectReason): void {
    const c = this.call;
    if (c.phase !== 'outgoing' || c.id !== id) return;
    const text =
      reason === 'busy' ? `${c.peer} is in another call.` : reason === 'no-device' ? `${c.peer} could not use a microphone or does not support calls.` : `${c.peer} declined the call.`;
    this.finish(reason === 'busy' ? 'busy' : reason === 'no-device' ? 'failed' : 'declined', text, false);
  }

  private onCancel(id: string): void {
    const c = this.call;
    if ((c.phase === 'incoming' || (c.phase === 'preparing' && c.direction === 'incoming')) && c.id === id) {
      this.finish('missed', `Missed call from ${c.peer}.`, false);
    }
  }

  private onRemoteEnd(id: string): void {
    const c = this.call;
    if ((c.phase === 'connecting' || c.phase === 'active') && c.id === id) {
      this.finish('ended', `${c.peer} ended the call.`, true);
    }
  }

  // --- Internals ---------------------------------------------------------------------------

  private toConnecting(): void {
    const c = this.call;
    if (c.phase === 'idle' || c.phase === 'ended') return;
    this.setCall({ phase: 'connecting', id: c.id, kind: c.kind, peer: c.peer, direction: c.direction, since: Date.now() });
    this.statsBase = null;
    this.ensureStats();
  }

  /** Attaches the held microphone and camera to their senders (only after acceptance). */
  private beginSending(): void {
    this.sending = true;
    void this.replace('audio', this.micTrack);
    void this.replace('camera', this.camTrack, CAMERA_MAX_BITRATE);
    this.sendMediaState();
  }

  /**
   * Requests the call's media. A video call without a usable camera falls back to voice.
   * Returns the tracks without adopting them: the caller adopts them only if its call is still
   * current, so a late prompt can never overwrite (and leak) a newer call's tracks.
   */
  private async acquireForCall(kind: CallKind): Promise<Acquired> {
    if (!this.devices?.getUserMedia) return { ok: false, message: 'This browser cannot access a microphone here (HTTPS is required).' };
    const audio: MediaTrackConstraints = { ...AUDIO_CONSTRAINTS, ...(this.media.devices.micId ? { deviceId: { exact: this.media.devices.micId } } : {}) };
    const video: MediaTrackConstraints = { ...VIDEO_CONSTRAINTS, ...(this.media.devices.camId ? { deviceId: { exact: this.media.devices.camId } } : { facingMode: 'user' }) };
    let stream: MediaStream | null = null;
    let cameraError: unknown = null;
    try {
      stream = await this.devices.getUserMedia(kind === 'video' ? { audio, video } : { audio });
    } catch (err) {
      if (kind !== 'video') return { ok: false, message: describeMediaError(err, 'mic') };
      cameraError = err;
      try {
        stream = await this.devices.getUserMedia({ audio });
      } catch (err2) {
        return { ok: false, message: describeMediaError(err2, 'mic') };
      }
    }
    const mic = stream.getAudioTracks()[0] ?? null;
    const cam = stream.getVideoTracks()[0] ?? null;
    if (!mic) {
      stream.getTracks().forEach((t) => t.stop());
      return { ok: false, message: 'No microphone track was provided.' };
    }
    return { ok: true, mic, cam, warning: cameraError ? `${describeMediaError(cameraError, 'camera')} The call continues with voice only.` : null };
  }

  /** Takes ownership of acquired tracks for the current call. */
  private adopt(got: Extract<Acquired, { ok: true }>): void {
    this.stopLocal({ mic: true, cam: true }); // nothing should be held, but never leak
    this.micTrack = got.mic;
    if (got.cam) this.setCamTrack(got.cam);
    this.setLocal({ mic: true, micMuted: false }, true);
    if (got.warning) this.deps.notify('warning', got.warning);
    void this.refreshDevices();
  }

  /** A permission prompt resolved after its call was cancelled or replaced: release it. */
  private releaseIfStale(got: Acquired): void {
    if (got.ok) {
      got.mic.stop();
      got.cam?.stop();
    }
  }

  private async getTrack(kind: 'audio' | 'video', deviceId: string | null): Promise<{ ok: true; track: MediaStreamTrack } | { ok: false; message: string }> {
    if (!this.devices?.getUserMedia) return { ok: false, message: 'Media devices are not available here.' };
    const base = kind === 'audio' ? AUDIO_CONSTRAINTS : VIDEO_CONSTRAINTS;
    const c: MediaTrackConstraints = { ...base, ...(deviceId ? { deviceId: { exact: deviceId } } : kind === 'video' ? { facingMode: 'user' } : {}) };
    try {
      const stream = await this.devices.getUserMedia(kind === 'audio' ? { audio: c } : { video: c });
      const track = stream.getTracks()[0];
      return track ? { ok: true, track } : { ok: false, message: 'No track was provided.' };
    } catch (err) {
      return { ok: false, message: describeMediaError(err, kind === 'audio' ? 'mic' : 'camera') };
    }
  }

  private setCamTrack(track: MediaStreamTrack): void {
    this.camTrack = track;
    this.localCamera = new MediaStream([track]);
    this.setLocal({ cam: true }, true);
  }

  private async replace(slot: keyof MediaSlots, track: MediaStreamTrack | null, maxBitrate?: number): Promise<void> {
    const sender = this.attached?.slots[slot].sender;
    if (!sender) return;
    try {
      await sender.replaceTrack(track);
      if (track && maxBitrate) {
        const params = sender.getParameters();
        if (params.encodings?.length) {
          params.encodings[0].maxBitrate = maxBitrate;
          await sender.setParameters(params);
        }
      }
    } catch (err) {
      // The session may be closing; replaceTrack then rejects harmlessly.
      console.warn(`[sprintora] replaceTrack(${slot}) failed`, err);
    }
  }

  private finish(outcome: CallOutcome, reason: string, wasConnected: boolean): void {
    const c = this.call;
    if (c.phase === 'idle' || c.phase === 'ended') return;
    const duration = c.phase === 'active' && wasConnected ? Math.round((Date.now() - c.connectedAt) / 1000) : null;
    this.clearTimer('ringTimer');
    this.joinOnReady = null;
    this.sending = false;
    void this.replace('audio', null);
    void this.replace('camera', null);
    this.stopLocal({ mic: true, cam: true });
    this.setCall({ phase: 'ended', id: c.id, kind: c.kind, peer: c.peer, direction: c.direction, outcome, reason, duration });
    if (outcome === 'failed') this.deps.notify('error', reason);
    this.sendMediaState();
    if (!this.screenTrack) this.stopStats();
    this.endedTimer = setTimeout(() => {
      if (this.call.phase === 'ended') this.setCall({ phase: 'idle' });
    }, ENDED_DISPLAY_MS);
  }

  private stopLocal(which: { mic?: boolean; cam?: boolean; screen?: boolean }): void {
    if (which.mic && this.micTrack) {
      this.micTrack.stop();
      this.micTrack = null;
    }
    if (which.cam && this.camTrack) {
      this.camTrack.stop();
      this.camTrack = null;
      this.localCamera = null;
    }
    if (which.screen) this.stopScreenTrack();
    this.setLocal({ mic: this.micTrack !== null, micMuted: this.micTrack ? !this.micTrack.enabled : false, cam: this.camTrack !== null }, true);
  }

  private stopScreenTrack(): void {
    if (!this.screenTrack) return;
    this.screenTrack.stop();
    this.screenTrack = null;
    this.localScreen = null;
    this.setLocal({ screen: false }, true);
    if (!this.inCall()) this.stopStats();
  }

  private sendMediaState(): void {
    this.send({
      t: 'media-state',
      mic: this.sending && this.micTrack !== null && this.micTrack.enabled,
      cam: this.sending && this.camTrack !== null,
      screen: this.screenTrack !== null,
    });
  }

  private send(msg: ControlMessage): boolean {
    return this.attached?.link.sendControl(msg) ?? false;
  }

  private inCall(): boolean {
    const p = this.call.phase;
    return p === 'outgoing' || p === 'connecting' || p === 'active';
  }

  private callId(): string | null {
    return this.call.phase === 'idle' ? null : this.call.id;
  }

  private isCurrent(id: string, phase: CallView['phase']): boolean {
    const c = this.call;
    return c.phase === phase && c.phase !== 'idle' && c.id === id;
  }

  // --- Stats ---------------------------------------------------------------------------------

  private ensureStats(): void {
    if (this.statsTimer) return;
    const tick = async () => {
      this.statsTimer = null;
      await this.pollStats();
      if (this.inCall() || this.screenTrack || this.media.remote.screen) {
        this.statsTimer = setTimeout(tick, this.call.phase === 'connecting' ? STATS_CONNECTING_MS : STATS_ACTIVE_MS);
      } else {
        this.setMedia({ stats: null });
      }
    };
    this.statsTimer = setTimeout(tick, STATS_CONNECTING_MS);
  }

  private stopStats(): void {
    this.clearTimer('statsTimer');
    this.statsBase = null;
    this.setMedia({ stats: null });
  }

  /** Real numbers from getStats(); "connecting" becomes "active" when remote RTP arrives. */
  private async pollStats(): Promise<void> {
    const a = this.attached;
    if (!a) return;
    let report: RTCStatsReport;
    try {
      report = await a.link.pc.getStats();
    } catch {
      return;
    }
    let sent = 0;
    let recv = 0;
    let packets = 0;
    let lost = 0;
    let audioPackets = 0;
    let rtt: number | null = null;
    let available: number | null = null;
    let video: CallStats['video'] = null;
    let bestVideoBytes = -1;
    report.forEach((s: Record<string, unknown> & { type: string }) => {
      if (s.type === 'outbound-rtp') sent += Number(s.bytesSent ?? 0);
      if (s.type === 'inbound-rtp') {
        recv += Number(s.bytesReceived ?? 0);
        packets += Number(s.packetsReceived ?? 0);
        lost += Math.max(0, Number(s.packetsLost ?? 0));
        if (s.kind === 'audio') audioPackets += Number(s.packetsReceived ?? 0);
        if (s.kind === 'video' && Number(s.bytesReceived ?? 0) > bestVideoBytes && Number(s.frameWidth ?? 0) > 0) {
          bestVideoBytes = Number(s.bytesReceived ?? 0);
          video = { width: Number(s.frameWidth), height: Number(s.frameHeight ?? 0), fps: s.framesPerSecond === undefined ? null : Number(s.framesPerSecond) };
        }
      }
      if (s.type === 'candidate-pair' && (s.nominated || s.selected) && s.state === 'succeeded') {
        if (typeof s.currentRoundTripTime === 'number') rtt = Math.round(s.currentRoundTripTime * 1000);
        if (typeof s.availableOutgoingBitrate === 'number') available = Math.round(s.availableOutgoingBitrate / 1000);
      }
    });
    const now = Date.now();
    const base = this.statsBase;
    if (!base) {
      this.statsBase = { at: now, sent, recv, packets, lost, mediaPackets: audioPackets };
      return;
    }
    const secs = Math.max(0.001, (now - base.at) / 1000);
    const stats: CallStats = {
      rttMs: rtt,
      sendKbps: Math.max(0, Math.round(((sent - base.sent) * 8) / 1000 / secs)),
      recvKbps: Math.max(0, Math.round(((recv - base.recv) * 8) / 1000 / secs)),
      availableSendKbps: available,
      lossPercent: packets + lost > 0 ? Math.round((lost / (packets + lost)) * 1000) / 10 : null,
      video,
    };
    // The call is live once the other side's audio packets arrive after acceptance (a screen
    // share already in progress must not count).
    if (this.call.phase === 'connecting' && audioPackets > base.mediaPackets) {
      const c = this.call;
      this.setCall({ phase: 'active', id: c.id, kind: c.kind, peer: c.peer, direction: c.direction, connectedAt: now });
    }
    this.statsBase = { at: now, sent, recv, packets, lost, mediaPackets: base.mediaPackets };
    this.setMedia({ stats });
  }

  private async refreshDevices(): Promise<void> {
    if (!this.devices?.enumerateDevices) return;
    try {
      const all = await this.devices.enumerateDevices();
      const pick = (kind: MediaDeviceKind): MediaDeviceOption[] =>
        all.filter((d) => d.kind === kind && d.deviceId).map((d, i) => ({ id: d.deviceId, label: d.label || `${kind === 'audioinput' ? 'Microphone' : kind === 'videoinput' ? 'Camera' : 'Speaker'} ${i + 1}` }));
      this.setDevices({
        mics: pick('audioinput'),
        cams: pick('videoinput'),
        speakers: pick('audiooutput'),
        micId: this.micTrack?.getSettings().deviceId ?? this.media.devices.micId,
        camId: this.camTrack?.getSettings().deviceId ?? this.media.devices.camId,
      });
    } catch {
      // enumerateDevices can fail in restricted contexts; device menus then stay empty.
    }
  }

  // --- State publishing ------------------------------------------------------------------------

  private setCall(call: CallView): void {
    this.call = call;
    if (call.phase === 'idle' || call.phase === 'ended') this.statsBase = null;
    this.deps.publish({ call });
  }

  private setMedia(patch: Partial<MediaView>): void {
    this.media = { ...this.media, ...patch };
    this.deps.publish({ media: this.media });
  }

  private setLocal(patch: Partial<MediaView['local']>, streamsChanged = false): void {
    this.setMedia({ local: { ...this.media.local, ...patch }, ...(streamsChanged ? { version: this.media.version + 1 } : {}) });
  }

  private setDevices(patch: Partial<MediaView['devices']>): void {
    this.setMedia({ devices: { ...this.media.devices, ...patch } });
  }

  private clearTimer(name: 'ringTimer' | 'endedTimer' | 'statsTimer'): void {
    const t = this[name];
    if (t) clearTimeout(t);
    this[name] = null;
  }

  private clearTimers(): void {
    this.clearTimer('ringTimer');
    this.clearTimer('endedTimer');
    this.clearTimer('statsTimer');
  }
}
