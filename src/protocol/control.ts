/**
 * Control channel protocol (RTCDataChannel "control": ordered, reliable, JSON text).
 *
 * Carries the session handshake, chat and every file-transfer control message.
 * File bytes travel on the separate "bulk" channel (see frames.ts), so a large transfer
 * never queues chat or control traffic behind megabytes of file data.
 */
import { ID_PATTERN } from '../lib/ids';

export const CONTROL_PROTOCOL_VERSION = 1;
export const MAX_CONTROL_MESSAGE_BYTES = 64 * 1024;
export const MAX_CHAT_LENGTH = 4000;

/** Limits a receiver accepts for transfer geometry. */
export const TRANSFER_LIMITS = {
  minChunkSize: 1024,
  maxChunkSize: 256 * 1024,
  maxBlockSize: 8 * 1024 * 1024,
  maxBlocksPerAck: 256,
  maxNameLength: 1024,
} as const;

export type ControlMessage =
  /** `media`: this side negotiated audio/camera/screen transceivers and supports calls. */
  | { t: 'hello'; v: number; app: 'sprintora'; media?: boolean }
  | { t: 'bye' }
  | { t: 'chat'; id: string; text: string; ts: number }
  | { t: 'chat-ack'; id: string }
  | {
      t: 'file-offer';
      id: string;
      /** Numeric stream ID used in binary frame headers for this transfer. */
      stream: number;
      name: string;
      size: number;
      mime: string;
      lastModified: number;
      chunkSize: number;
      blockSize: number;
    }
  | { t: 'file-accept'; id: string }
  | { t: 'file-reject'; id: string; reason: 'declined' | 'too-large' | 'no-storage' | 'invalid' }
  /** Receiver: these blocks are verified (hash) and persisted. */
  | { t: 'file-ack'; id: string; blocks: number[] }
  /** Receiver: this block was incomplete or failed verification; send it again. */
  | { t: 'file-nack'; id: string; block: number; reason: 'missing' | 'corrupt' }
  /** Sender: every block was acknowledged. `digest` = SHA-256 over all block hashes (hex). */
  | { t: 'file-end'; id: string; digest: string }
  /** Receiver: file finalized and verified end-to-end. */
  | { t: 'file-done'; id: string }
  | { t: 'file-cancel'; id: string }
  | { t: 'file-error'; id: string; reason: string }
  // --- Calls (see PEER_COMMUNICATION_ARCHITECTURE.md) ---------------------------------
  /** Caller asks for a call. Sent only after the caller's own media permission succeeded. */
  | { t: 'call-invite'; id: string; kind: CallKind }
  /** Callee accepted; `video` says whether its camera is on. */
  | { t: 'call-accept'; id: string; video: boolean }
  | { t: 'call-reject'; id: string; reason: CallRejectReason }
  /** Caller gave up before an answer (hung up or ring timeout). */
  | { t: 'call-cancel'; id: string }
  | { t: 'call-end'; id: string }
  /** What this side is sending right now. Drives the remote side's avatar, badges and viewer. */
  | { t: 'media-state'; mic: boolean; cam: boolean; screen: boolean };

export type CallKind = 'audio' | 'video';
export type CallRejectReason = 'declined' | 'busy' | 'no-device';

export type ControlType = ControlMessage['t'];

type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => typeof v === 'object' && v !== null && !Array.isArray(v);
const isId = (v: unknown): v is string => typeof v === 'string' && ID_PATTERN.test(v);
const isUint = (v: unknown, max = Number.MAX_SAFE_INTEGER): v is number =>
  typeof v === 'number' && Number.isInteger(v) && v >= 0 && v <= max;
const isStr = (v: unknown, max: number): v is string => typeof v === 'string' && v.length <= max;

/**
 * Parses and validates one control-channel message. Returns null for anything malformed:
 * wrong type, oversized, unknown message type or out-of-range fields.
 */
export function parseControlMessage(raw: unknown): ControlMessage | null {
  if (typeof raw !== 'string' || raw.length > MAX_CONTROL_MESSAGE_BYTES) return null;
  let v: unknown;
  try {
    v = JSON.parse(raw);
  } catch {
    return null;
  }
  if (!isObj(v)) return null;
  switch (v.t) {
    case 'hello':
      return isUint(v.v, 1000) && v.app === 'sprintora' && (v.media === undefined || typeof v.media === 'boolean')
        ? { t: 'hello', v: v.v, app: 'sprintora', ...(v.media === undefined ? {} : { media: v.media }) }
        : null;
    case 'bye':
      return { t: 'bye' };
    case 'chat':
      return isId(v.id) &&
        typeof v.text === 'string' &&
        v.text.length > 0 &&
        v.text.length <= MAX_CHAT_LENGTH &&
        isUint(v.ts)
        ? (v as ControlMessage)
        : null;
    case 'chat-ack':
    case 'file-accept':
    case 'file-done':
    case 'file-cancel':
      return isId(v.id) ? (v as ControlMessage) : null;
    case 'file-offer': {
      const ok =
        isId(v.id) &&
        isUint(v.stream, 0xffffffff) &&
        v.stream > 0 &&
        isStr(v.name, TRANSFER_LIMITS.maxNameLength) &&
        isUint(v.size) &&
        isStr(v.mime, 255) &&
        isUint(v.lastModified) &&
        isUint(v.chunkSize, TRANSFER_LIMITS.maxChunkSize) &&
        v.chunkSize >= TRANSFER_LIMITS.minChunkSize &&
        isUint(v.blockSize, TRANSFER_LIMITS.maxBlockSize) &&
        v.blockSize >= v.chunkSize &&
        v.blockSize % v.chunkSize === 0 &&
        // Chunk indices are u32 in frame headers.
        Math.ceil(v.size / v.chunkSize) <= 0xffffffff;
      return ok ? (v as ControlMessage) : null;
    }
    case 'file-reject':
      return isId(v.id) && ['declined', 'too-large', 'no-storage', 'invalid'].includes(v.reason as string)
        ? (v as ControlMessage)
        : null;
    case 'file-ack':
      return isId(v.id) &&
        Array.isArray(v.blocks) &&
        v.blocks.length > 0 &&
        v.blocks.length <= TRANSFER_LIMITS.maxBlocksPerAck &&
        v.blocks.every((b) => isUint(b, 0xffffffff))
        ? (v as ControlMessage)
        : null;
    case 'file-nack':
      return isId(v.id) && isUint(v.block, 0xffffffff) && (v.reason === 'missing' || v.reason === 'corrupt')
        ? (v as ControlMessage)
        : null;
    case 'file-end':
      return isId(v.id) && typeof v.digest === 'string' && /^[0-9a-f]{64}$/.test(v.digest)
        ? (v as ControlMessage)
        : null;
    case 'file-error':
      return isId(v.id) && isStr(v.reason, 200) ? (v as ControlMessage) : null;
    case 'call-invite':
      return isId(v.id) && (v.kind === 'audio' || v.kind === 'video') ? { t: 'call-invite', id: v.id, kind: v.kind } : null;
    case 'call-accept':
      return isId(v.id) && typeof v.video === 'boolean' ? { t: 'call-accept', id: v.id, video: v.video } : null;
    case 'call-reject':
      return isId(v.id) && (v.reason === 'declined' || v.reason === 'busy' || v.reason === 'no-device')
        ? { t: 'call-reject', id: v.id, reason: v.reason }
        : null;
    case 'call-cancel':
    case 'call-end':
      return isId(v.id) ? { t: v.t, id: v.id } : null;
    case 'media-state':
      return typeof v.mic === 'boolean' && typeof v.cam === 'boolean' && typeof v.screen === 'boolean'
        ? { t: 'media-state', mic: v.mic, cam: v.cam, screen: v.screen }
        : null;
    default:
      return null;
  }
}

export function encodeControlMessage(msg: ControlMessage): string {
  return JSON.stringify(msg);
}
