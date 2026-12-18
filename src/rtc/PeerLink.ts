import { Emitter } from '../lib/emitter';
import type { SignalPayload } from '../../shared/signaling';
import {
  CONTROL_PROTOCOL_VERSION,
  encodeControlMessage,
  parseControlMessage,
  type ControlMessage,
} from '../protocol/control';
import { selectRoute, type RouteInfo } from './stats';

export type LinkPhase = 'connecting' | 'connected' | 'reconnecting' | 'failed' | 'closed';

export type LinkEndReason =
  | 'timeout'
  | 'ice-failed'
  | 'reconnect-failed'
  | 'negotiation-failed'
  | 'protocol-mismatch'
  | 'peer-left'
  | 'local-close';

export interface LinkDiagnostics {
  iceGathering: RTCIceGatheringState;
  iceConnection: RTCIceConnectionState;
  connection: RTCPeerConnectionState | 'unsupported';
  signaling: RTCSignalingState;
  control: RTCDataChannelState;
  bulk: RTCDataChannelState;
  restarts: number;
}

interface LinkEvents extends Record<string, unknown> {
  phase: { phase: LinkPhase; reason?: LinkEndReason };
  diagnostics: LinkDiagnostics;
  route: RouteInfo | null;
  control: ControlMessage;
}

export interface LinkTiming {
  /** Time allowed to reach "connected" the first time. */
  connectTimeoutMs: number;
  /** How long a "disconnected" ICE state may last before an ICE restart. */
  disconnectGraceMs: number;
  /** Time allowed for one ICE restart to succeed. */
  restartTimeoutMs: number;
  maxRestarts: number;
  statsIntervalMs: number;
}

export const DEFAULT_LINK_TIMING: LinkTiming = {
  connectTimeoutMs: 30_000,
  disconnectGraceMs: 4_000,
  restartTimeoutMs: 15_000,
  maxRestarts: 3,
  statsIntervalMs: 2_000,
};

export interface PeerLinkOptions {
  role: 'offerer' | 'answerer';
  rtcConfig: RTCConfiguration;
  /** Sends a payload to the remote peer through signaling. Returns false if signaling is down. */
  sendSignal: (payload: SignalPayload) => boolean;
  timing?: Partial<LinkTiming>;
  RTCPeerConnectionImpl?: typeof RTCPeerConnection;
  /** Optional diagnostic logger (enabled with ?debug=1). Never receives SDP bodies. */
  log?: (event: string, detail?: unknown) => void;
}

const MAX_QUEUED_CANDIDATES = 256;

/**
 * Media senders and receivers, one transceiver per purpose. They are negotiated with the
 * session and start with no track, so calls and screen sharing only ever call
 * `sender.replaceTrack()`; no renegotiation is needed (see PEER_COMMUNICATION_ARCHITECTURE.md).
 */
export interface MediaSlots {
  audio: RTCRtpTransceiver;
  camera: RTCRtpTransceiver;
  screen: RTCRtpTransceiver;
}

/**
 * One WebRTC connection to one peer.
 *
 * Roles are fixed: the offerer always creates offers (initial and ICE restarts) and the
 * answerer only answers, so offer glare cannot happen. Two data channels are created with
 * `negotiated: true` and fixed IDs on both sides, so there is no `ondatachannel` race:
 *  - control (id 0): ordered, reliable, JSON (handshake, chat, transfer control)
 *  - bulk    (id 1): ordered, reliable, binary (file frames)
 *
 * The link reports `connected` only when the peer connection is connected, both channels
 * are open, and the remote side has completed the application `hello`. Reachable signaling
 * alone never counts as connected.
 */
export class PeerLink extends Emitter<LinkEvents> {
  readonly pc: RTCPeerConnection;
  readonly control: RTCDataChannel;
  readonly bulk: RTCDataChannel;
  private readonly timing: LinkTiming;

  private _phase: LinkPhase = 'connecting';
  private everConnected = false;
  private helloReceived = false;
  private restarts = 0;
  private pendingCandidates: RTCIceCandidateInit[] = [];
  private signalChain: Promise<void> = Promise.resolve();
  private restartPendingSignaling = false;

  private connectTimer: ReturnType<typeof setTimeout> | null = null;
  private graceTimer: ReturnType<typeof setTimeout> | null = null;
  private restartTimer: ReturnType<typeof setTimeout> | null = null;
  private statsTimer: ReturnType<typeof setInterval> | null = null;
  private lastRouteKey = '';
  private slots: MediaSlots | null = null;
  private remoteMedia = false;

  constructor(private readonly opts: PeerLinkOptions) {
    super();
    this.timing = { ...DEFAULT_LINK_TIMING, ...opts.timing };
    const PC = opts.RTCPeerConnectionImpl ?? RTCPeerConnection;
    this.pc = new PC(opts.rtcConfig);
    this.control = this.pc.createDataChannel('control', { negotiated: true, id: 0, ordered: true });
    this.bulk = this.pc.createDataChannel('bulk', { negotiated: true, id: 1, ordered: true });
    this.bulk.binaryType = 'arraybuffer';
    // The offerer defines the media slots: audio, camera, screen (m-line order). The answerer
    // adopts the matching transceivers when the first offer arrives.
    if (opts.role === 'offerer' && typeof this.pc.addTransceiver === 'function') {
      try {
        this.slots = {
          audio: this.pc.addTransceiver('audio', { direction: 'sendrecv' }),
          camera: this.pc.addTransceiver('video', { direction: 'sendrecv' }),
          screen: this.pc.addTransceiver('video', { direction: 'sendrecv' }),
        };
      } catch (err) {
        console.warn('[sprintora] media transceivers unavailable', err);
      }
    }
    this.wire();
  }

  /** Media slots, when both sides support calls (see `hello.media`). */
  get media(): MediaSlots | null {
    return this.slots && this.remoteMedia ? this.slots : null;
  }

  get role(): 'offerer' | 'answerer' {
    return this.opts.role;
  }

  get phase(): LinkPhase {
    return this._phase;
  }

  get isTerminal(): boolean {
    return this._phase === 'failed' || this._phase === 'closed';
  }

  /** Largest message the remote side accepts, if the browser reports it. */
  get maxMessageSize(): number | null {
    const size = this.pc.sctp?.maxMessageSize;
    return typeof size === 'number' && Number.isFinite(size) && size > 0 ? size : null;
  }

  get diagnostics(): LinkDiagnostics {
    return {
      iceGathering: this.pc.iceGatheringState,
      iceConnection: this.pc.iceConnectionState,
      connection: this.pc.connectionState ?? 'unsupported',
      signaling: this.pc.signalingState,
      control: this.control.readyState,
      bulk: this.bulk.readyState,
      restarts: this.restarts,
    };
  }

  start(): void {
    this.connectTimer = setTimeout(() => {
      if (!this.everConnected) this.fail('timeout');
    }, this.timing.connectTimeoutMs);
    if (this.opts.role === 'offerer') void this.makeOffer(false);
    this.statsTimer = setInterval(() => void this.pollStats(), this.timing.statsIntervalMs);
  }

  /** Feeds a payload received from signaling. Processed strictly in arrival order. */
  handleSignal(payload: SignalPayload): void {
    this.signalChain = this.signalChain.then(() => this.processSignal(payload)).catch((err) => {
      console.error('[sprintora] signal processing failed', err);
    });
  }

  /** Called when signaling comes back after an outage, to retry a restart that could not be sent. */
  onSignalingAvailable(): void {
    if (this.restartPendingSignaling && !this.isTerminal) {
      this.restartPendingSignaling = false;
      this.requestIceRestart();
    }
  }

  /** Replaces ICE servers (e.g. refreshed TURN credentials); used by subsequent restarts. */
  updateIceServers(iceServers: RTCIceServer[]): void {
    if (this.isTerminal) return;
    try {
      this.pc.setConfiguration({ ...this.pc.getConfiguration(), iceServers });
    } catch (err) {
      console.warn('[sprintora] could not update ICE servers', err);
    }
  }

  sendControl(msg: ControlMessage): boolean {
    if (this.control.readyState !== 'open') return false;
    try {
      this.control.send(encodeControlMessage(msg));
      return true;
    } catch (err) {
      console.warn('[sprintora] control send failed', err);
      return false;
    }
  }

  /** Graceful local close: tells the peer, then releases everything. */
  close(): void {
    if (this.isTerminal) return;
    this.sendControl({ t: 'bye' });
    this.finish('closed', 'local-close');
  }

  // ---------------------------------------------------------------------------

  private wire(): void {
    const pc = this.pc;
    pc.onicecandidate = (e) => {
      // A null candidate marks end of gathering; the remote side does not need it.
      if (!e.candidate) {
        this.log('local-candidates-complete');
        return;
      }
      this.log('local-candidate', describeCandidate(e.candidate.candidate));
      const c = e.candidate.toJSON();
      this.opts.sendSignal({
        kind: 'candidate',
        candidate: {
          candidate: c.candidate ?? '',
          sdpMid: c.sdpMid ?? null,
          sdpMLineIndex: c.sdpMLineIndex ?? null,
          usernameFragment: c.usernameFragment ?? null,
        },
      });
    };
    pc.onicegatheringstatechange = () => {
      this.log('ice-gathering', pc.iceGatheringState);
      this.emitDiagnostics();
    };
    pc.oniceconnectionstatechange = () => {
      this.log('ice-connection', pc.iceConnectionState);
      this.emitDiagnostics();
      // Browsers without connectionState (older Firefox) only report ICE state.
      if (pc.connectionState === undefined) this.onTransportState(mapIceState(pc.iceConnectionState));
    };
    pc.onconnectionstatechange = () => {
      this.log('connection', pc.connectionState);
      this.emitDiagnostics();
      this.onTransportState(pc.connectionState);
    };
    pc.onsignalingstatechange = () => this.emitDiagnostics();

    for (const channel of [this.control, this.bulk]) {
      channel.addEventListener('open', () => {
        if (channel === this.control) {
          this.sendControl({ t: 'hello', v: CONTROL_PROTOCOL_VERSION, app: 'sprintora', media: this.slots !== null });
        }
        this.emitDiagnostics();
        this.updatePhase();
      });
      channel.addEventListener('close', () => {
        this.emitDiagnostics();
        // A channel closing outside our own close means the remote side went away.
        if (!this.isTerminal) this.finish('closed', 'peer-left');
      });
      channel.addEventListener('error', (e) => {
        const err = (e as RTCErrorEvent).error;
        console.warn(`[sprintora] ${channel.label} channel error`, err?.message ?? e);
      });
    }

    this.control.addEventListener('message', (e: MessageEvent) => {
      const msg = parseControlMessage(e.data);
      if (!msg) {
        console.warn('[sprintora] dropped invalid control message');
        return;
      }
      if (msg.t === 'hello') {
        if (msg.v !== CONTROL_PROTOCOL_VERSION) {
          this.fail('protocol-mismatch');
          return;
        }
        this.helloReceived = true;
        this.remoteMedia = msg.media === true;
        this.updatePhase();
        return;
      }
      if (msg.t === 'bye') {
        this.finish('closed', 'peer-left');
        return;
      }
      this.emit('control', msg);
    });
  }

  private async processSignal(payload: SignalPayload): Promise<void> {
    if (this.isTerminal) return;
    const pc = this.pc;
    this.log('signal-in', payload.kind === 'description' ? payload.description.type : payload.kind === 'candidate' ? describeCandidate(payload.candidate?.candidate ?? 'end') : payload.kind);
    switch (payload.kind) {
      case 'description': {
        const desc = payload.description;
        if (desc.type === 'offer') {
          if (this.opts.role !== 'answerer') return; // fixed roles: offerer never receives offers
          await pc.setRemoteDescription(desc);
          if (!this.slots) this.adoptMediaSlots();
          await this.flushCandidates();
          const answer = await pc.createAnswer();
          if (this.isTerminal) return;
          await pc.setLocalDescription(answer);
          this.opts.sendSignal({
            kind: 'description',
            description: { type: 'answer', sdp: pc.localDescription?.sdp ?? answer.sdp ?? '' },
          });
        } else {
          if (this.opts.role !== 'offerer' || pc.signalingState !== 'have-local-offer') return; // stale answer
          await pc.setRemoteDescription(desc);
          await this.flushCandidates();
        }
        return;
      }
      case 'candidate': {
        if (!payload.candidate) return;
        const init: RTCIceCandidateInit = {
          candidate: payload.candidate.candidate,
          sdpMid: payload.candidate.sdpMid,
          sdpMLineIndex: payload.candidate.sdpMLineIndex,
          usernameFragment: payload.candidate.usernameFragment ?? undefined,
        };
        if (!pc.remoteDescription) {
          if (this.pendingCandidates.length < MAX_QUEUED_CANDIDATES) this.pendingCandidates.push(init);
          return;
        }
        await this.addCandidate(init);
        return;
      }
      case 'restart-ice':
        if (this.opts.role === 'offerer') void this.makeOffer(true);
        return;
    }
  }

  /** Answerer: take the offer's audio, camera and screen transceivers and allow sending. */
  private adoptMediaSlots(): void {
    if (typeof this.pc.getTransceivers !== 'function') return;
    const all = this.pc.getTransceivers();
    const audio = all.find((t) => t.receiver.track?.kind === 'audio');
    const videos = all.filter((t) => t.receiver.track?.kind === 'video');
    if (!audio || videos.length < 2) return; // older peer without media slots
    for (const t of [audio, videos[0], videos[1]]) t.direction = 'sendrecv';
    this.slots = { audio, camera: videos[0], screen: videos[1] };
  }

  private async flushCandidates(): Promise<void> {
    const queued = this.pendingCandidates;
    this.pendingCandidates = [];
    for (const c of queued) await this.addCandidate(c);
  }

  private async addCandidate(init: RTCIceCandidateInit): Promise<void> {
    try {
      await this.pc.addIceCandidate(init);
    } catch (err) {
      // Candidates from a superseded ICE generation are rejected; that is harmless.
      if (!this.isTerminal) console.debug('[sprintora] addIceCandidate rejected', (err as Error).message);
    }
  }

  private async makeOffer(iceRestart: boolean): Promise<void> {
    if (this.isTerminal) return;
    try {
      const offer = await this.pc.createOffer(iceRestart ? { iceRestart: true } : undefined);
      if (this.isTerminal) return;
      await this.pc.setLocalDescription(offer);
      const sent = this.opts.sendSignal({
        kind: 'description',
        description: { type: 'offer', sdp: this.pc.localDescription?.sdp ?? offer.sdp ?? '' },
      });
      if (!sent && iceRestart) this.restartPendingSignaling = true;
    } catch (err) {
      console.error('[sprintora] offer failed', err);
      if (!this.isTerminal) this.fail('negotiation-failed');
    }
  }

  private onTransportState(state: RTCPeerConnectionState): void {
    if (this.isTerminal) return;
    switch (state) {
      case 'connected':
        this.clearTimer('graceTimer');
        this.clearTimer('restartTimer');
        break;
      case 'disconnected':
        // Often transient (network switch, brief loss). Give ICE a moment to recover alone.
        if (this.everConnected && !this.graceTimer && !this.restartTimer) {
          this.graceTimer = setTimeout(() => {
            this.graceTimer = null;
            if (this.pc.connectionState !== 'connected') this.requestIceRestart();
          }, this.timing.disconnectGraceMs);
        }
        break;
      case 'failed':
        if (this.everConnected) {
          this.clearTimer('graceTimer');
          if (!this.restartTimer) this.requestIceRestart();
        } else {
          this.fail('ice-failed');
        }
        break;
      case 'closed':
        this.finish('closed', 'peer-left');
        return;
    }
    this.updatePhase();
  }

  private requestIceRestart(): void {
    if (this.isTerminal) return;
    if (this.restarts >= this.timing.maxRestarts) {
      this.fail('reconnect-failed');
      return;
    }
    this.restarts++;
    this.emitDiagnostics();
    this.clearTimer('restartTimer');
    this.restartTimer = setTimeout(() => {
      this.restartTimer = null;
      if (this.pc.connectionState !== 'connected') this.requestIceRestart();
    }, this.timing.restartTimeoutMs);

    if (this.opts.role === 'offerer') {
      void this.makeOffer(true);
    } else if (!this.opts.sendSignal({ kind: 'restart-ice' })) {
      this.restartPendingSignaling = true;
    }
  }

  private updatePhase(): void {
    if (this.isTerminal) return;
    const transportUp =
      this.pc.connectionState === undefined
        ? ['connected', 'completed'].includes(this.pc.iceConnectionState)
        : this.pc.connectionState === 'connected';
    const channelsOpen = this.control.readyState === 'open' && this.bulk.readyState === 'open';

    if (transportUp && channelsOpen && this.helloReceived) {
      if (!this.everConnected) {
        this.everConnected = true;
        this.clearTimer('connectTimer');
      }
      this.restarts = 0;
      this.clearTimer('restartTimer');
      this.setPhase('connected');
      void this.pollStats();
    } else if (this.everConnected) {
      this.setPhase('reconnecting');
    } else {
      this.setPhase('connecting');
    }
  }

  private async pollStats(): Promise<void> {
    if (this.isTerminal || !this.everConnected) return;
    try {
      const route = selectRoute(await this.pc.getStats());
      const key = route ? `${route.kind}|${route.localType}|${route.remoteType}|${route.rttMs}` : '';
      if (key !== this.lastRouteKey) {
        this.lastRouteKey = key;
        this.emit('route', route);
      }
    } catch {
      // getStats can reject while the connection is closing.
    }
  }

  private log(event: string, detail?: unknown): void {
    this.opts.log?.(event, detail);
  }

  private setPhase(phase: LinkPhase, reason?: LinkEndReason): void {
    if (this._phase === phase) return;
    this.log('phase', reason ? `${phase} (${reason})` : phase);
    this._phase = phase;
    this.emit('phase', { phase, reason });
  }

  private fail(reason: LinkEndReason): void {
    this.finish('failed', reason);
  }

  private finish(phase: 'failed' | 'closed', reason: LinkEndReason): void {
    if (this.isTerminal) return;
    for (const t of ['connectTimer', 'graceTimer', 'restartTimer'] as const) this.clearTimer(t);
    if (this.statsTimer) clearInterval(this.statsTimer);
    this.statsTimer = null;
    this.pendingCandidates = [];
    this.setPhase(phase, reason);
    const pc = this.pc;
    pc.onicecandidate = pc.onicegatheringstatechange = pc.oniceconnectionstatechange = null;
    pc.onconnectionstatechange = pc.onsignalingstatechange = null;
    try {
      pc.close(); // also closes both data channels
    } catch {
      /* already closed */
    }
    this.emitDiagnostics();
  }

  private clearTimer(name: 'connectTimer' | 'graceTimer' | 'restartTimer'): void {
    const t = this[name];
    if (t) clearTimeout(t);
    this[name] = null;
  }

  private emitDiagnostics(): void {
    this.emit('diagnostics', this.diagnostics);
  }
}

/** "candidate:… typ host …" → "host udp" (addresses omitted from logs). */
function describeCandidate(candidate: string): string {
  const type = /\btyp (\w+)/.exec(candidate)?.[1] ?? '?';
  const proto = /^candidate:\S+ \d+ (\w+)/i.exec(candidate)?.[1]?.toLowerCase() ?? '?';
  const mdns = /\.local\b/.test(candidate) ? ' mdns' : '';
  return candidate === 'end' ? 'end-of-candidates' : `${type} ${proto}${mdns}`;
}

function mapIceState(state: RTCIceConnectionState): RTCPeerConnectionState {
  switch (state) {
    case 'checking':
      return 'connecting';
    case 'completed':
      return 'connected';
    default:
      return state as RTCPeerConnectionState;
  }
}
