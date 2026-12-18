/**
 * Sprintora signaling protocol (WebSocket, JSON text frames).
 *
 * The signaling server only coordinates: it assigns IDs, routes consent
 * (request/accept/reject) and relays SDP/ICE between peers that have both
 * consented. File contents and chat never pass through it.
 *
 * Both sides validate every message they receive with the functions below.
 */
import { isValidPeerId, type PeerId } from './peerId.js';

export const SIGNALING_PROTOCOL_VERSION = 1;

/** Upper bounds used by validators on both sides. */
export const SIGNALING_LIMITS = {
  maxMessageBytes: 64 * 1024,
  maxSdpLength: 48 * 1024,
  maxCandidateLength: 1024,
  maxTokenLength: 256,
} as const;

// ---------------------------------------------------------------------------
// Shared shapes

export interface IceServerConfig {
  urls: string[];
  username?: string;
  credential?: string;
}

export interface SessionDescriptionLike {
  type: 'offer' | 'answer';
  sdp: string;
}

export interface IceCandidateLike {
  candidate: string;
  sdpMid: string | null;
  sdpMLineIndex: number | null;
  usernameFragment?: string | null;
}

/** Peer-to-peer negotiation payloads relayed verbatim by the server. */
export type SignalPayload =
  | { kind: 'description'; description: SessionDescriptionLike }
  /** `candidate: null` marks end-of-candidates. */
  | { kind: 'candidate'; candidate: IceCandidateLike | null }
  /** Sent by the answerer to ask the offerer to perform an ICE restart. */
  | { kind: 'restart-ice' };

export type RequestOutcome =
  | 'accepted'
  | 'rejected'
  | 'busy'
  | 'unavailable'
  | 'timeout'
  | 'cancelled';

export type SessionEndReason = 'ended' | 'peer-gone';

// ---------------------------------------------------------------------------
// Client -> server

export type ClientMessage =
  | {
      type: 'hello';
      protocol: number;
      /** Reclaim a previously issued ID (after a dropped socket or server restart). */
      resume?: { peerId: PeerId; token: string; sessionWith?: PeerId };
    }
  | { type: 'connect-request'; to: PeerId }
  | { type: 'cancel-request'; to: PeerId }
  | { type: 'respond'; to: PeerId; accept: boolean; reason?: 'declined' | 'busy' }
  | { type: 'signal'; to: PeerId; payload: SignalPayload }
  | { type: 'end-session'; with: PeerId }
  | { type: 'refresh-ice' };

// ---------------------------------------------------------------------------
// Server -> client

export type ErrorCode =
  | 'bad-message'
  | 'protocol-version'
  | 'rate-limited'
  | 'not-registered'
  | 'invalid-peer'
  | 'self-connect'
  | 'already-paired'
  | 'request-pending'
  | 'not-paired'
  | 'peer-offline'
  | 'unknown-request'
  | 'server-full';

export type ServerMessage =
  | {
      type: 'welcome';
      peerId: PeerId;
      resumeToken: string;
      resumed: boolean;
      iceServers: IceServerConfig[];
      /** Seconds until any TURN credentials in iceServers expire (if applicable). */
      iceTtlSeconds: number | null;
    }
  | { type: 'incoming-request'; from: PeerId }
  | { type: 'request-cancelled'; from: PeerId }
  | { type: 'request-result'; peer: PeerId; outcome: RequestOutcome }
  | { type: 'paired'; peer: PeerId; role: 'offerer' | 'answerer' }
  | { type: 'signal'; from: PeerId; payload: SignalPayload }
  | { type: 'session-ended'; peer: PeerId; reason: SessionEndReason }
  | { type: 'peer-presence'; peer: PeerId; online: boolean }
  | { type: 'ice-servers'; iceServers: IceServerConfig[]; iceTtlSeconds: number | null }
  | { type: 'error'; code: ErrorCode; message: string };

// ---------------------------------------------------------------------------
// Validation helpers

type Obj = Record<string, unknown>;

function isObj(v: unknown): v is Obj {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

function isStr(v: unknown, max: number, min = 0): v is string {
  return typeof v === 'string' && v.length >= min && v.length <= max;
}

function isOptional<T>(v: unknown, check: (x: unknown) => x is T): boolean {
  return v === undefined || check(v);
}

function isNullableInt(v: unknown): v is number | null {
  return v === null || (Number.isInteger(v) && (v as number) >= 0 && (v as number) < 65536);
}

export function isSessionDescription(v: unknown): v is SessionDescriptionLike {
  return (
    isObj(v) &&
    (v.type === 'offer' || v.type === 'answer') &&
    isStr(v.sdp, SIGNALING_LIMITS.maxSdpLength, 1)
  );
}

export function isIceCandidate(v: unknown): v is IceCandidateLike {
  return (
    isObj(v) &&
    isStr(v.candidate, SIGNALING_LIMITS.maxCandidateLength) &&
    (v.sdpMid === null || isStr(v.sdpMid, 64)) &&
    isNullableInt(v.sdpMLineIndex) &&
    (v.usernameFragment === undefined ||
      v.usernameFragment === null ||
      isStr(v.usernameFragment, 256))
  );
}

export function isSignalPayload(v: unknown): v is SignalPayload {
  if (!isObj(v)) return false;
  switch (v.kind) {
    case 'description':
      return isSessionDescription(v.description);
    case 'candidate':
      return v.candidate === null || isIceCandidate(v.candidate);
    case 'restart-ice':
      return true;
    default:
      return false;
  }
}

function isIceServer(v: unknown): v is IceServerConfig {
  return (
    isObj(v) &&
    Array.isArray(v.urls) &&
    v.urls.length > 0 &&
    v.urls.every((u) => isStr(u, 512, 5) && /^(stun|stuns|turn|turns):/.test(u)) &&
    isOptional(v.username, (x): x is string => isStr(x, 512)) &&
    isOptional(v.credential, (x): x is string => isStr(x, 512))
  );
}

function isIceServerList(v: unknown): v is IceServerConfig[] {
  return Array.isArray(v) && v.length <= 16 && v.every(isIceServer);
}

const REQUEST_OUTCOMES: readonly string[] = [
  'accepted', 'rejected', 'busy', 'unavailable', 'timeout', 'cancelled',
];

/** Parses and validates a message received by the server. Returns null if invalid. */
export function parseClientMessage(raw: string): ClientMessage | null {
  let v: unknown;
  try {
    v = JSON.parse(raw);
  } catch {
    return null;
  }
  if (!isObj(v)) return null;
  switch (v.type) {
    case 'hello': {
      if (!Number.isInteger(v.protocol)) return null;
      if (v.resume !== undefined) {
        const r = v.resume;
        if (
          !isObj(r) ||
          !isValidPeerId(r.peerId) ||
          !isStr(r.token, SIGNALING_LIMITS.maxTokenLength, 1) ||
          !(r.sessionWith === undefined || isValidPeerId(r.sessionWith))
        ) {
          return null;
        }
      }
      return v as ClientMessage;
    }
    case 'connect-request':
    case 'cancel-request':
      return isValidPeerId(v.to) ? (v as ClientMessage) : null;
    case 'respond':
      return isValidPeerId(v.to) &&
        typeof v.accept === 'boolean' &&
        (v.reason === undefined || v.reason === 'declined' || v.reason === 'busy')
        ? (v as ClientMessage)
        : null;
    case 'signal':
      return isValidPeerId(v.to) && isSignalPayload(v.payload) ? (v as ClientMessage) : null;
    case 'end-session':
      return isValidPeerId(v.with) ? (v as ClientMessage) : null;
    case 'refresh-ice':
      return v as ClientMessage;
    default:
      return null;
  }
}

/** Parses and validates a message received by the browser client. Returns null if invalid. */
export function parseServerMessage(raw: string): ServerMessage | null {
  let v: unknown;
  try {
    v = JSON.parse(raw);
  } catch {
    return null;
  }
  if (!isObj(v)) return null;
  switch (v.type) {
    case 'welcome':
      return isValidPeerId(v.peerId) &&
        isStr(v.resumeToken, SIGNALING_LIMITS.maxTokenLength, 1) &&
        typeof v.resumed === 'boolean' &&
        isIceServerList(v.iceServers) &&
        (v.iceTtlSeconds === null || (typeof v.iceTtlSeconds === 'number' && v.iceTtlSeconds > 0))
        ? (v as ServerMessage)
        : null;
    case 'incoming-request':
    case 'request-cancelled':
      return isValidPeerId(v.from) ? (v as ServerMessage) : null;
    case 'request-result':
      return isValidPeerId(v.peer) && REQUEST_OUTCOMES.includes(v.outcome as string)
        ? (v as ServerMessage)
        : null;
    case 'paired':
      return isValidPeerId(v.peer) && (v.role === 'offerer' || v.role === 'answerer')
        ? (v as ServerMessage)
        : null;
    case 'signal':
      return isValidPeerId(v.from) && isSignalPayload(v.payload) ? (v as ServerMessage) : null;
    case 'session-ended':
      return isValidPeerId(v.peer) && (v.reason === 'ended' || v.reason === 'peer-gone')
        ? (v as ServerMessage)
        : null;
    case 'peer-presence':
      return isValidPeerId(v.peer) && typeof v.online === 'boolean' ? (v as ServerMessage) : null;
    case 'ice-servers':
      return isIceServerList(v.iceServers) &&
        (v.iceTtlSeconds === null || (typeof v.iceTtlSeconds === 'number' && v.iceTtlSeconds > 0))
        ? (v as ServerMessage)
        : null;
    case 'error':
      return isStr(v.code, 64, 1) && isStr(v.message, 1024) ? (v as ServerMessage) : null;
    default:
      return null;
  }
}
