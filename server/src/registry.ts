import type { PeerId } from '../../shared/peerId.js';
import type {
  ClientMessage,
  ErrorCode,
  IceServerConfig,
  RequestOutcome,
  ServerMessage,
} from '../../shared/signaling.js';
import { generatePeerId, resumeTokenFor, verifyResumeToken } from './ids.js';

/** The registry's view of a socket: something it can send to and close. */
export interface ClientSocket {
  send(message: ServerMessage): void;
  /** Close with an application close code (4000-4999). */
  close(code: number, reason: string): void;
}

export const CLOSE_CODES = {
  replaced: 4001,
  rateLimited: 4029,
  badProtocol: 4002,
  serverFull: 4003,
} as const;

interface PeerRecord {
  id: PeerId;
  socket: ClientSocket | null;
  pairedWith: PeerId | null;
  /** Session this peer claims to be in (restored after a server restart). */
  sessionClaim: PeerId | null;
  outgoing: { to: PeerId; timer: ReturnType<typeof setTimeout> } | null;
  incoming: Set<PeerId>;
  graceTimer: ReturnType<typeof setTimeout> | null;
}

export interface RegistryOptions {
  serverSecret: string;
  maxPeers: number;
  maxPendingIncoming: number;
  requestTtlMs: number;
  resumeGraceMs: number;
  iceServersFor(peerId: PeerId): { iceServers: IceServerConfig[]; iceTtlSeconds: number | null };
  log?: (event: string, data?: Record<string, unknown>) => void;
}

/**
 * Peer registry and consent/pairing state machine.
 *
 * Invariants:
 *  - A peer has at most one outgoing pending request and at most one active pairing.
 *  - `signal` messages are relayed only between two peers that are paired with each other.
 *  - Pairing happens only through explicit acceptance, mutual requests, or mutual
 *    session claims after a restart (both sides prove ownership with resume tokens).
 */
export class Registry {
  private readonly peers = new Map<PeerId, PeerRecord>();

  constructor(private readonly opts: RegistryOptions) {}

  get size(): number {
    return this.peers.size;
  }

  get onlineCount(): number {
    let n = 0;
    for (const p of this.peers.values()) if (p.socket) n++;
    return n;
  }

  /** Handles `hello`. Returns the peer ID bound to this socket, or null if refused. */
  register(socket: ClientSocket, hello: Extract<ClientMessage, { type: 'hello' }>): PeerId | null {
    const resume = hello.resume;
    if (resume && verifyResumeToken(this.opts.serverSecret, resume.peerId, resume.token)) {
      const existing = this.peers.get(resume.peerId);
      if (existing) {
        if (existing.socket && existing.socket !== socket) {
          // The newest connection holding the token wins (the old socket is usually dead
          // but not yet detected by the heartbeat). The old client is told not to resume.
          existing.socket.close(CLOSE_CODES.replaced, 'Session resumed elsewhere');
        }
        this.clearGrace(existing);
        existing.socket = socket;
        if (!existing.pairedWith && resume.sessionWith) {
          existing.sessionClaim = resume.sessionWith;
          this.tryRestoreSession(existing);
        }
        this.sendWelcome(existing, true);
        if (existing.pairedWith) this.sendPresence(existing.pairedWith, existing.id, true);
        this.log('resume', { peer: existing.id });
        return existing.id;
      }
      if (this.peers.size < this.opts.maxPeers) {
        const record = this.createRecord(resume.peerId, socket);
        if (resume.sessionWith) {
          record.sessionClaim = resume.sessionWith;
          this.tryRestoreSession(record);
        }
        this.sendWelcome(record, true);
        this.log('resume-recreated', { peer: record.id });
        return record.id;
      }
    }

    if (this.peers.size >= this.opts.maxPeers) {
      socket.send({ type: 'error', code: 'server-full', message: 'Server is at capacity, try again later.' });
      socket.close(CLOSE_CODES.serverFull, 'Server full');
      return null;
    }

    let id = generatePeerId();
    for (let attempts = 0; this.peers.has(id); attempts++) {
      if (attempts > 20) throw new Error('Could not allocate a unique peer ID');
      id = generatePeerId();
    }
    const record = this.createRecord(id, socket);
    this.sendWelcome(record, false);
    this.log('register', { peer: id });
    return id;
  }

  /** Handles any post-hello message from `peerId`. */
  handle(peerId: PeerId, msg: ClientMessage): void {
    const me = this.peers.get(peerId);
    if (!me || !me.socket) return;
    switch (msg.type) {
      case 'hello':
        return this.error(me, 'bad-message', 'Already registered.');
      case 'connect-request':
        return this.onConnectRequest(me, msg.to);
      case 'cancel-request':
        return this.onCancelRequest(me, msg.to);
      case 'respond':
        return this.onRespond(me, msg.to, msg.accept, msg.reason);
      case 'signal': {
        const target = this.peers.get(msg.to);
        if (!target || me.pairedWith !== msg.to || target.pairedWith !== me.id) {
          return this.error(me, 'not-paired', 'Signaling is only allowed within an accepted session.');
        }
        if (!target.socket) return this.error(me, 'peer-offline', 'Peer is temporarily offline.');
        target.socket.send({ type: 'signal', from: me.id, payload: msg.payload });
        return;
      }
      case 'end-session':
        return this.onEndSession(me, msg.with);
      case 'refresh-ice': {
        const ice = this.opts.iceServersFor(me.id);
        me.socket.send({ type: 'ice-servers', ...ice });
        return;
      }
    }
  }

  /** Socket closed. Keep the record for the resume grace period. */
  disconnect(peerId: PeerId, socket: ClientSocket): void {
    const me = this.peers.get(peerId);
    if (!me || me.socket !== socket) return; // replaced by a newer socket already
    me.socket = null;

    // Pending consent flows cannot complete without this peer.
    if (me.outgoing) this.dropOutgoing(me, 'request-cancelled');
    for (const from of [...me.incoming]) this.resolveIncoming(me, from, 'unavailable');

    if (me.pairedWith) this.sendPresence(me.pairedWith, me.id, false);

    me.graceTimer = setTimeout(() => this.expire(me.id), this.opts.resumeGraceMs);
    this.log('disconnect', { peer: peerId });
  }

  /** Stops all timers (for shutdown and tests). */
  dispose(): void {
    for (const p of this.peers.values()) {
      this.clearGrace(p);
      if (p.outgoing) clearTimeout(p.outgoing.timer);
    }
    this.peers.clear();
  }

  // -------------------------------------------------------------------------

  private onConnectRequest(me: PeerRecord, to: PeerId): void {
    if (to === me.id) return this.error(me, 'self-connect', 'You cannot connect to yourself.');
    if (me.pairedWith) return this.error(me, 'already-paired', 'End the current session first.');
    if (me.outgoing) {
      return this.error(me, 'request-pending', 'A connection request is already pending.');
    }
    const target = this.peers.get(to);
    if (!target || !target.socket) return this.result(me, to, 'unavailable');
    if (target.pairedWith) return this.result(me, to, 'busy');

    // Both asked for each other: treat as mutual consent.
    if (target.outgoing?.to === me.id) {
      clearTimeout(target.outgoing.timer);
      target.outgoing = null;
      me.incoming.delete(target.id);
      this.pair(target, me);
      return;
    }

    if (target.incoming.size >= this.opts.maxPendingIncoming) return this.result(me, to, 'busy');

    const timer = setTimeout(() => this.expireRequest(me.id, to), this.opts.requestTtlMs);
    me.outgoing = { to, timer };
    target.incoming.add(me.id);
    target.socket.send({ type: 'incoming-request', from: me.id });
    this.log('request', { from: me.id, to });
  }

  private onCancelRequest(me: PeerRecord, to: PeerId): void {
    if (me.outgoing?.to !== to) return; // nothing to cancel; idempotent
    this.dropOutgoing(me, 'request-cancelled');
  }

  private onRespond(me: PeerRecord, to: PeerId, accept: boolean, reason?: 'declined' | 'busy'): void {
    const requester = this.peers.get(to);
    if (!me.incoming.has(to) || !requester || requester.outgoing?.to !== me.id) {
      return this.error(me, 'unknown-request', 'That connection request is no longer pending.');
    }
    if (accept && me.pairedWith) {
      return this.error(me, 'already-paired', 'End the current session first.');
    }
    clearTimeout(requester.outgoing.timer);
    requester.outgoing = null;
    me.incoming.delete(to);

    if (!accept) {
      this.result(requester, me.id, reason === 'busy' ? 'busy' : 'rejected');
      return;
    }
    this.result(requester, me.id, 'accepted');
    this.pair(requester, me);
  }

  private onEndSession(me: PeerRecord, other: PeerId): void {
    if (me.sessionClaim === other) me.sessionClaim = null;
    if (me.pairedWith !== other) return;
    const peer = this.peers.get(other);
    me.pairedWith = null;
    if (peer && peer.pairedWith === me.id) {
      peer.pairedWith = null;
      peer.sessionClaim = null;
      peer.socket?.send({ type: 'session-ended', peer: me.id, reason: 'ended' });
    }
    this.log('end-session', { a: me.id, b: other });
  }

  /** `offerer` is the side that initiated (or initiated first). */
  private pair(offerer: PeerRecord, answerer: PeerRecord): void {
    offerer.pairedWith = answerer.id;
    answerer.pairedWith = offerer.id;
    offerer.sessionClaim = null;
    answerer.sessionClaim = null;
    for (const p of [offerer, answerer]) {
      if (p.outgoing) this.dropOutgoing(p, 'request-cancelled');
      for (const from of [...p.incoming]) this.resolveIncoming(p, from, 'busy');
    }
    offerer.socket?.send({ type: 'paired', peer: answerer.id, role: 'offerer' });
    answerer.socket?.send({ type: 'paired', peer: offerer.id, role: 'answerer' });
    this.log('paired', { offerer: offerer.id, answerer: answerer.id });
  }

  /** After a server restart, both peers reconnect claiming each other: restore silently. */
  private tryRestoreSession(me: PeerRecord): void {
    const other = me.sessionClaim ? this.peers.get(me.sessionClaim) : undefined;
    if (!other || other.sessionClaim !== me.id || other.pairedWith || me.pairedWith) return;
    me.pairedWith = other.id;
    other.pairedWith = me.id;
    me.sessionClaim = null;
    other.sessionClaim = null;
    this.log('session-restored', { a: me.id, b: other.id });
  }

  /** Cancels `me`'s outgoing request; the target is told it was cancelled. */
  private dropOutgoing(me: PeerRecord, notify: 'request-cancelled'): void {
    if (!me.outgoing) return;
    clearTimeout(me.outgoing.timer);
    const target = this.peers.get(me.outgoing.to);
    me.outgoing = null;
    if (target && target.incoming.delete(me.id)) {
      target.socket?.send({ type: notify, from: me.id });
    }
  }

  /** Resolves a request sent *to* `me` by `from` with the given outcome for the requester. */
  private resolveIncoming(me: PeerRecord, from: PeerId, outcome: RequestOutcome): void {
    me.incoming.delete(from);
    const requester = this.peers.get(from);
    if (requester?.outgoing?.to === me.id) {
      clearTimeout(requester.outgoing.timer);
      requester.outgoing = null;
      this.result(requester, me.id, outcome);
    }
    me.socket?.send({ type: 'request-cancelled', from });
  }

  private expireRequest(fromId: PeerId, toId: PeerId): void {
    const from = this.peers.get(fromId);
    if (!from || from.outgoing?.to !== toId) return;
    from.outgoing = null;
    this.result(from, toId, 'timeout');
    const target = this.peers.get(toId);
    if (target && target.incoming.delete(fromId)) {
      target.socket?.send({ type: 'request-cancelled', from: fromId });
    }
  }

  private expire(peerId: PeerId): void {
    const me = this.peers.get(peerId);
    if (!me || me.socket) return;
    if (me.pairedWith) {
      const other = this.peers.get(me.pairedWith);
      if (other && other.pairedWith === me.id) {
        other.pairedWith = null;
        other.socket?.send({ type: 'session-ended', peer: me.id, reason: 'peer-gone' });
      }
    }
    this.peers.delete(peerId);
    this.log('expire', { peer: peerId });
  }

  private createRecord(id: PeerId, socket: ClientSocket): PeerRecord {
    const record: PeerRecord = {
      id,
      socket,
      pairedWith: null,
      sessionClaim: null,
      outgoing: null,
      incoming: new Set(),
      graceTimer: null,
    };
    this.peers.set(id, record);
    return record;
  }

  private sendWelcome(record: PeerRecord, resumed: boolean): void {
    const ice = this.opts.iceServersFor(record.id);
    record.socket?.send({
      type: 'welcome',
      peerId: record.id,
      resumeToken: resumeTokenFor(this.opts.serverSecret, record.id),
      resumed,
      ...ice,
    });
  }

  private sendPresence(to: PeerId, about: PeerId, online: boolean): void {
    this.peers.get(to)?.socket?.send({ type: 'peer-presence', peer: about, online });
  }

  private result(to: PeerRecord, peer: PeerId, outcome: RequestOutcome): void {
    to.socket?.send({ type: 'request-result', peer, outcome });
  }

  private error(to: PeerRecord, code: ErrorCode, message: string): void {
    to.socket?.send({ type: 'error', code, message });
  }

  private clearGrace(p: PeerRecord): void {
    if (p.graceTimer) clearTimeout(p.graceTimer);
    p.graceTimer = null;
  }

  private log(event: string, data?: Record<string, unknown>): void {
    this.opts.log?.(event, data);
  }
}
