import { config as appConfig, type AppConfig } from '../config/env';
import { CallManager } from '../call/CallManager';
import { INITIAL_MEDIA, type CallView, type MediaView } from '../call/types';
import { ChatService, type ChatMessage } from '../chat/ChatService';
import { randomId } from '../lib/ids';
import { Store } from '../lib/store';
import { normalizePeerId, type PeerId } from '../../shared/peerId';
import type { IceServerConfig, RequestOutcome, ServerMessage } from '../../shared/signaling';
import { buildRtcConfiguration, hasTurn } from '../rtc/iceConfig';
import { PeerLink, type LinkDiagnostics, type LinkEndReason, type LinkPhase } from '../rtc/PeerLink';
import type { RouteInfo } from '../rtc/stats';
import { SignalingClient, type SignalingStatus } from '../signaling/SignalingClient';
import { StorageService, type StorageCapabilities } from '../transfer/sinks/storage';
import { TransferManager, type TransferEvent } from '../transfer/TransferManager';
import type { ReceiveMode, TransferView } from '../transfer/types';

export type SessionPhase = 'negotiating' | 'connected' | 'reconnecting' | 'failed' | 'closed';

export interface SessionView {
  peer: string;
  role: 'offerer' | 'answerer';
  phase: SessionPhase;
  startedAt: number;
  connectedAt: number | null;
  endedAt: number | null;
  endReason: string | null;
  diagnostics: LinkDiagnostics | null;
  route: RouteInfo | null;
  peerSignalingOnline: boolean;
}

export interface Notice {
  id: string;
  kind: 'info' | 'success' | 'warning' | 'error';
  text: string;
}

export interface AppState {
  environment: { secureContext: boolean; webrtc: boolean };
  signaling: { status: SignalingStatus; peerId: string | null; error: string | null };
  outgoingRequest: { peer: string; since: number } | null;
  incomingRequests: Array<{ peer: string; at: number }>;
  session: SessionView | null;
  chat: ChatMessage[];
  transfers: TransferView[];
  notices: Notice[];
  storage: StorageCapabilities;
  turnConfigured: boolean;
  forcedRelay: boolean;
  /** Voice/video call lifecycle (see src/call). */
  call: CallView;
  /** Local and remote media state; streams themselves live in CallManager. */
  media: MediaView;
}

const OUTCOME_TEXT: Record<Exclude<RequestOutcome, 'accepted'>, string> = {
  rejected: 'declined your connection request.',
  busy: 'is busy in another session.',
  unavailable: 'is not online. Check the ID and that their Sprintora tab is open.',
  timeout: 'did not answer in time.',
  cancelled: 'request was cancelled.',
};

function linkEndText(reason: LinkEndReason | undefined, turn: boolean): string {
  switch (reason) {
    case 'timeout':
    case 'ice-failed':
      return turn
        ? 'Could not establish a connection, even through the TURN relay. A firewall may block WebRTC.'
        : 'Could not establish a direct connection. These networks probably need a TURN relay, and none is configured.';
    case 'reconnect-failed':
      return 'The connection dropped and could not be recovered.';
    case 'negotiation-failed':
      return 'Connection negotiation failed.';
    case 'protocol-mismatch':
      return 'The other side runs an incompatible Sprintora version.';
    case 'peer-left':
      return 'The other side left the session.';
    case 'local-close':
      return 'You ended the session.';
    default:
      return 'The connection closed.';
  }
}

const NOTICE_TTL_MS = 6000;
const MAX_NOTICES = 4;

/**
 * Application core: owns signaling, the peer link, chat and transfers, and exposes one
 * immutable state snapshot for React (useSyncExternalStore). It lives outside React, so
 * component re-renders and StrictMode double effects cannot create duplicate connections
 * or stale references.
 */
export class SessionManager {
  readonly store: Store<AppState>;
  private readonly signaling: SignalingClient;
  private readonly storage: StorageService;
  private readonly transfers: TransferManager;
  private readonly chat: ChatService;
  /** Voice, video and screen sharing for the current session. */
  readonly calls: CallManager;
  private link: PeerLink | null = null;
  private iceServers: IceServerConfig[] = [];
  private iceRefreshTimer: ReturnType<typeof setTimeout> | null = null;
  private started = false;

  constructor(private readonly cfg: AppConfig = appConfig) {
    const secureContext = typeof isSecureContext === 'boolean' ? isSecureContext : true;
    const webrtc = typeof RTCPeerConnection === 'function';
    this.store = new Store<AppState>({
      environment: { secureContext, webrtc },
      signaling: { status: 'connecting', peerId: null, error: null },
      outgoingRequest: null,
      incomingRequests: [],
      session: null,
      chat: [],
      transfers: [],
      notices: [],
      storage: { opfs: false, disk: false, memoryLimit: cfg.memoryReceiveLimit },
      turnConfigured: false,
      forcedRelay: cfg.iceTransportPolicy === 'relay',
      call: { phase: 'idle' },
      media: INITIAL_MEDIA,
    });

    this.signaling = new SignalingClient({
      url: cfg.signalingUrl,
      currentSessionPeer: () => {
        const s = this.store.getState().session;
        return s && (s.phase === 'connected' || s.phase === 'reconnecting' || s.phase === 'negotiating')
          ? s.peer
          : null;
      },
    });
    this.storage = new StorageService(cfg.memoryReceiveLimit);
    this.chat = new ChatService((chat) => this.store.update({ chat }));
    this.transfers = new TransferManager({
      createSink: this.storage.createSink,
      tuning: { preferredChunkSize: cfg.preferredChunkSize, maxFileSize: cfg.maxFileSize },
      onChange: () => this.store.update({ transfers: this.transfers.views() }),
      onEvent: (e) => this.onTransferEvent(e),
    });
    this.calls = new CallManager({
      publish: (patch) => this.store.update(patch),
      notify: (kind, text) => this.notify(kind, text),
    });
    this.store.update(this.calls.view);
  }

  /** Idempotent: safe under React StrictMode's double effects. */
  start(): void {
    if (this.started) return;
    this.started = true;
    const env = this.store.getState().environment;
    if (!env.secureContext || !env.webrtc) return;

    this.signaling.on('status', ({ status, error }) => {
      this.store.update((s) => ({ signaling: { ...s.signaling, status, error: error ?? null } }));
      if (status === 'online') this.link?.onSignalingAvailable();
    });
    this.signaling.on('welcome', (w) => this.onWelcome(w));
    this.signaling.on('message', (m) => this.onSignalingMessage(m));
    this.signaling.start();

    void this.storage.init().then((storage) => this.store.update({ storage }));

    window.addEventListener('beforeunload', this.onBeforeUnload);
    window.addEventListener('pagehide', this.onPageHide);
  }

  // ---------------------------------------------------------------------------
  // Actions (called by the UI)

  connect(input: string): void {
    const s = this.store.getState();
    const peer = normalizePeerId(input);
    if (!peer) return this.notify('error', 'That does not look like a Sprintora ID (for example falcon-7k3m9q).');
    if (peer === s.signaling.peerId) return this.notify('error', 'That is your own ID. Enter the other person’s ID.');
    if (s.session && !this.sessionEnded(s.session)) return this.notify('warning', 'End the current session first.');
    if (s.outgoingRequest) return;
    if (!this.signaling.send({ type: 'connect-request', to: peer })) {
      return this.notify('error', 'Not connected to the signaling server yet. Try again in a moment.');
    }
    this.store.update({ outgoingRequest: { peer, since: Date.now() } });
  }

  cancelRequest(): void {
    const req = this.store.getState().outgoingRequest;
    if (!req) return;
    this.signaling.send({ type: 'cancel-request', to: req.peer });
    this.store.update({ outgoingRequest: null });
  }

  respondToRequest(peer: string, accept: boolean): void {
    this.signaling.send({ type: 'respond', to: peer, accept, ...(accept ? {} : { reason: 'declined' as const }) });
    this.store.update((s) => ({ incomingRequests: s.incomingRequests.filter((r) => r.peer !== peer) }));
  }

  endSession(): void {
    const s = this.store.getState().session;
    if (!s || this.sessionEnded(s)) return;
    this.signaling.send({ type: 'end-session', with: s.peer });
    this.teardownLink('closed', 'You ended the session.', true);
  }

  /** Connect again to the last peer (asks them to accept again). */
  reconnect(): void {
    const s = this.store.getState().session;
    if (!s || !this.sessionEnded(s)) return;
    const peer = s.peer;
    this.store.update({ session: null });
    this.connect(peer);
  }

  dismissSession(): void {
    const s = this.store.getState().session;
    if (s && this.sessionEnded(s)) this.store.update({ session: null });
  }

  sendChat(text: string): void {
    const s = this.store.getState().session;
    if (!s || s.phase !== 'connected' || !this.link) return;
    const link = this.link;
    this.chat.send(text, s.peer, (m) => link.sendControl(m));
  }

  sendFiles(files: File[]): void {
    const s = this.store.getState().session;
    if (!s || s.phase !== 'connected') {
      return this.notify('warning', 'Connect to someone before sending files.');
    }
    if (files.length === 0) return;
    const { refused } = this.transfers.sendFiles(files);
    for (const r of refused) this.notify('error', `${r.name}: ${r.reason}`);
  }

  acceptTransfer(id: string, mode: ReceiveMode): void {
    void this.transfers.accept(id, mode);
  }

  rejectTransfer(id: string): void {
    this.transfers.reject(id);
  }

  cancelTransfer(id: string): void {
    this.transfers.cancel(id);
  }

  removeTransfer(id: string): void {
    void this.transfers.remove(id);
  }

  /**
   * Triggers a download of a completed file. It uses only <a download>, so the browser saves
   * the file and never opens, renders or executes it.
   */
  saveTransfer(id: string): void {
    const file = this.transfers.getSavable(id);
    if (!file) return;
    const a = document.createElement('a');
    a.href = file.url;
    a.download = file.name;
    a.rel = 'noopener';
    a.style.display = 'none';
    document.body.appendChild(a);
    a.click();
    a.remove();
  }

  dismissNotice(id: string): void {
    this.store.update((s) => ({ notices: s.notices.filter((n) => n.id !== id) }));
  }

  // ---------------------------------------------------------------------------
  // Signaling

  private onWelcome(w: Extract<ServerMessage, { type: 'welcome' }>): void {
    const previous = this.store.getState().signaling.peerId;
    this.setIceServers(w.iceServers, w.iceTtlSeconds);
    this.store.update((s) => ({ signaling: { ...s.signaling, peerId: w.peerId } }));
    const session = this.store.getState().session;
    if (previous && previous !== w.peerId) {
      if (session && !this.sessionEnded(session)) {
        this.notify('warning', 'The signaling server issued a new ID. The current connection continues, but cannot recover if it drops.');
      } else {
        this.notify('info', `Your ID changed to ${w.peerId}.`);
      }
    }
    // Requests pending before the outage were cancelled by the server.
    this.store.update({ outgoingRequest: null, incomingRequests: [] });
  }

  private onSignalingMessage(m: ServerMessage): void {
    switch (m.type) {
      case 'incoming-request':
        this.store.update((s) =>
          s.incomingRequests.some((r) => r.peer === m.from)
            ? {}
            : { incomingRequests: [...s.incomingRequests, { peer: m.from, at: Date.now() }] },
        );
        return;
      case 'request-cancelled':
        this.store.update((s) => ({ incomingRequests: s.incomingRequests.filter((r) => r.peer !== m.from) }));
        return;
      case 'request-result': {
        const req = this.store.getState().outgoingRequest;
        if (!req || req.peer !== m.peer) return;
        if (m.outcome === 'accepted') return; // 'paired' follows
        this.store.update({ outgoingRequest: null });
        this.notify(m.outcome === 'rejected' ? 'warning' : 'error', `${m.peer} ${OUTCOME_TEXT[m.outcome]}`);
        return;
      }
      case 'paired':
        this.startSession(m.peer, m.role);
        return;
      case 'signal': {
        const s = this.store.getState().session;
        if (this.link && s && s.peer === m.from) this.link.handleSignal(m.payload);
        return;
      }
      case 'session-ended': {
        const s = this.store.getState().session;
        if (!s || s.peer !== m.peer || this.sessionEnded(s)) return;
        this.teardownLink(
          'closed',
          m.reason === 'ended' ? 'The other side ended the session.' : 'The other side went offline.',
          false,
        );
        return;
      }
      case 'peer-presence':
        this.patchSession((s) => (s.peer === m.peer ? { peerSignalingOnline: m.online } : {}));
        return;
      case 'ice-servers':
        this.setIceServers(m.iceServers, m.iceTtlSeconds);
        this.link?.updateIceServers(this.rtcConfig().iceServers ?? []);
        return;
      case 'error':
        if (m.code === 'rate-limited') this.notify('warning', m.message);
        else if (m.code === 'already-paired' || m.code === 'request-pending' || m.code === 'self-connect') {
          this.store.update({ outgoingRequest: null });
          this.notify('warning', m.message);
        } else if (m.code !== 'not-paired' && m.code !== 'peer-offline') {
          console.warn('[sprintora] signaling error', m.code, m.message);
        }
        return;
      case 'welcome':
        return; // handled by the client's 'welcome' event
    }
  }

  private setIceServers(servers: IceServerConfig[], ttlSeconds: number | null): void {
    this.iceServers = servers;
    this.store.update({ turnConfigured: hasTurn(this.rtcConfig()) });
    if (this.iceRefreshTimer) clearTimeout(this.iceRefreshTimer);
    this.iceRefreshTimer = null;
    if (ttlSeconds) {
      // Refresh TURN credentials well before they expire, so ICE restarts keep working.
      this.iceRefreshTimer = setTimeout(
        () => this.signaling.send({ type: 'refresh-ice' }),
        Math.max(30, ttlSeconds * 0.8) * 1000,
      );
    }
  }

  private rtcConfig(): RTCConfiguration {
    return buildRtcConfiguration(this.iceServers, this.cfg.extraStunUrls, this.cfg.iceTransportPolicy);
  }

  // ---------------------------------------------------------------------------
  // Session / link

  private startSession(peer: PeerId, role: 'offerer' | 'answerer'): void {
    // A previous link (ended) must be fully released first.
    if (this.link) this.teardownLink('closed', 'Replaced by a new session.', false);
    this.store.update({ outgoingRequest: null, incomingRequests: [] });
    this.chat.reset();

    const link = new PeerLink({
      role,
      rtcConfig: this.rtcConfig(),
      sendSignal: (payload) => this.signaling.send({ type: 'signal', to: peer, payload }),
      log: this.cfg.debug ? (event, detail) => console.info(`[sprintora:link] ${event}`, detail ?? '') : undefined,
    });
    this.link = link;
    this.store.update({
      session: {
        peer,
        role,
        phase: 'negotiating',
        startedAt: Date.now(),
        connectedAt: null,
        endedAt: null,
        endReason: null,
        diagnostics: link.diagnostics,
        route: null,
        peerSignalingOnline: true,
      },
    });

    link.on('diagnostics', (diagnostics) => {
      if (this.link === link) this.patchSession(() => ({ diagnostics }));
    });
    link.on('route', (route) => {
      if (this.link === link) this.patchSession(() => ({ route }));
    });
    link.on('control', (msg) => {
      if (this.link !== link) return;
      if (this.calls.handle(msg)) return;
      if (this.chat.handle(msg, peer, (m) => link.sendControl(m))) return;
      this.transfers.handleControl(msg);
    });
    link.on('phase', ({ phase, reason }) => {
      if (this.link !== link) return;
      this.onLinkPhase(link, phase, reason);
    });
    link.start();
  }

  private onLinkPhase(link: PeerLink, phase: LinkPhase, reason?: LinkEndReason): void {
    const session = this.store.getState().session;
    if (!session) return;
    switch (phase) {
      case 'connected': {
        const first = session.connectedAt === null;
        this.patchSession(() => ({ phase: 'connected', connectedAt: session.connectedAt ?? Date.now() }));
        if (first) {
          this.transfers.attach({
            peer: session.peer,
            bulk: link.bulk,
            sendControl: (m) => link.sendControl(m),
            maxMessageSize: link.maxMessageSize,
          });
          this.calls.attach(link, session.peer);
          this.notify('success', `Connected to ${session.peer}.`);
        } else {
          this.transfers.setLinkHealthy(true);
          this.notify('success', 'Connection recovered.');
        }
        return;
      }
      case 'reconnecting':
        this.transfers.setLinkHealthy(false);
        this.patchSession(() => ({ phase: 'reconnecting' }));
        return;
      case 'connecting':
        return;
      case 'failed':
      case 'closed': {
        const text = linkEndText(reason, this.store.getState().turnConfigured);
        // Tell the server so the other side is unpaired too (idempotent).
        this.signaling.send({ type: 'end-session', with: session.peer });
        this.teardownLink(phase, text, false);
        if (phase === 'failed') this.notify('error', text);
        else if (reason === 'peer-left') this.notify('info', text);
        return;
      }
    }
  }

  private teardownLink(phase: 'failed' | 'closed', reason: string, local: boolean): void {
    const link = this.link;
    this.link = null;
    if (link) {
      if (local) link.close();
      else if (!link.isTerminal) link.close();
    }
    // Stops camera, microphone and screen capture before anything else.
    this.calls.detach(this.store.getState().call.phase === 'idle' ? null : 'The session ended, so the call ended.');
    this.transfers.detach(phase === 'failed' ? `Connection failed: ${reason}` : reason);
    this.chat.markUnconfirmedFailed();
    this.patchSession((s) => (this.sessionEnded(s) ? {} : { phase, endedAt: Date.now(), endReason: reason }));
  }

  private sessionEnded(s: SessionView): boolean {
    return s.phase === 'failed' || s.phase === 'closed';
  }

  private patchSession(fn: (s: SessionView) => Partial<SessionView>): void {
    this.store.update((st) => {
      if (!st.session) return {};
      const patch = fn(st.session);
      return Object.keys(patch).length ? { session: { ...st.session, ...patch } } : {};
    });
  }

  // ---------------------------------------------------------------------------

  private onTransferEvent(e: TransferEvent): void {
    switch (e.type) {
      case 'incoming-offer':
        this.notify('info', `${e.peer} wants to send you “${e.name}”.`);
        return;
      case 'completed':
        this.notify('success', e.direction === 'incoming' ? `Received “${e.name}”.` : `Delivered “${e.name}”.`);
        return;
      case 'failed':
        this.notify('error', `“${e.name}” failed: ${e.error}`);
        return;
      case 'rejected':
        this.notify('warning', `“${e.name}”: ${e.reason}.`);
        return;
    }
  }

  private notify(kind: Notice['kind'], text: string): void {
    const id = randomId(6);
    this.store.update((s) => ({ notices: [...s.notices, { id, kind, text }].slice(-MAX_NOTICES) }));
    setTimeout(() => this.dismissNotice(id), kind === 'error' ? NOTICE_TTL_MS * 2 : NOTICE_TTL_MS);
  }

  private onBeforeUnload = (e: BeforeUnloadEvent): void => {
    const s = this.store.getState().session;
    if (this.transfers.activeCount > 0 || (s && s.phase === 'connected')) {
      e.preventDefault();
      e.returnValue = ''; // legacy browsers need returnValue for the prompt
    }
  };

  private onPageHide = (e: PageTransitionEvent): void => {
    if (e.persisted) return; // entering back/forward cache; the page may come back
    const s = this.store.getState().session;
    if (s && !this.sessionEnded(s)) this.signaling.send({ type: 'end-session', with: s.peer });
    this.calls.detach(null);
    this.link?.close();
    this.signaling.stop();
    void this.transfers.dispose();
    void this.storage.disposeTabData();
  };
}

let instance: SessionManager | null = null;

/** The single app-wide manager (created lazily, outside React). */
export function getSessionManager(): SessionManager {
  instance ??= new SessionManager();
  return instance;
}
