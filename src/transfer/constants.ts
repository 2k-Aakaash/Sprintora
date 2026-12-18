import { CHUNK_HEADER_BYTES } from '../protocol/frames';

const KiB = 1024;
const MiB = 1024 * KiB;

export interface TransferTuning {
  /** Preferred chunk payload size; capped by the negotiated SCTP max message size. */
  preferredChunkSize: number;
  /** Target size of an integrity block (hash + ack unit). Rounded to whole chunks. */
  targetBlockSize: number;
  /** Max unacknowledged blocks per outgoing transfer (application-level flow control). */
  windowBlocks: number;
  /** Pause sending when the data channel buffer exceeds this many bytes. */
  highWaterMark: number;
  /** Resume when the buffer drains below this (bufferedAmountLowThreshold). */
  lowWaterMark: number;
  /** Retransmissions allowed per block before the transfer fails. */
  maxBlockRetries: number;
  /** Fail an active transfer that makes no progress for this long while the link is healthy. */
  stallTimeoutMs: number;
  /** Withdraw an outgoing offer the receiver has not answered after this long. */
  offerTimeoutMs: number;
  /** Max partially received blocks held in memory per incoming transfer. */
  maxAssemblies: number;
  /** UI progress update interval. */
  progressIntervalMs: number;
  /** Largest file allowed in either direction. */
  maxFileSize: number;
}

/**
 * Defaults, and why:
 *  - 64 KiB chunks: well below the 256 KiB max message size Chromium, Firefox and Safari
 *    negotiate today, and large enough that per-message overhead is negligible. When the
 *    browser does not report `sctp.maxMessageSize`, the engine falls back to 16 KiB messages,
 *    the historical cross-browser safe size.
 *  - 1 MiB blocks: one SHA-256 and one acknowledgement per MiB keeps control traffic tiny
 *    (about 1,000 acks per GiB) while a corrupted block costs only 1 MiB to resend.
 *  - 8-block window: about 8 MiB in flight per transfer. This bounds receiver memory and
 *    still covers bandwidth x RTT for roughly 270 Mbit/s at 250 ms RTT.
 *  - 4 MiB / 1 MiB water marks: Chromium closes a data channel whose buffer exceeds 16 MiB,
 *    and a bounded buffer keeps chat responsive during transfers.
 */
export const DEFAULT_TUNING: TransferTuning = {
  preferredChunkSize: 64 * KiB,
  targetBlockSize: 1 * MiB,
  windowBlocks: 8,
  highWaterMark: 4 * MiB,
  lowWaterMark: 1 * MiB,
  maxBlockRetries: 3,
  stallTimeoutMs: 45_000,
  offerTimeoutMs: 10 * 60_000,
  maxAssemblies: 16,
  progressIntervalMs: 200,
  maxFileSize: 16 * 1024 * MiB,
};

/** Message size assumed when the browser does not expose the negotiated limit. */
export const FALLBACK_MAX_MESSAGE_SIZE = 16 * KiB;

export function chooseChunkSize(preferred: number, maxMessageSize: number | null): number {
  const limit = (maxMessageSize ?? FALLBACK_MAX_MESSAGE_SIZE) - CHUNK_HEADER_BYTES;
  return Math.max(1024, Math.min(preferred, limit));
}

export function chooseBlockSize(chunkSize: number, target: number): number {
  return chunkSize * Math.max(1, Math.floor(target / chunkSize));
}

/** Geometry derived from a file's size, chunk size and block size. */
export class TransferGeometry {
  readonly totalChunks: number;
  readonly totalBlocks: number;
  readonly chunksPerBlock: number;

  constructor(
    readonly size: number,
    readonly chunkSize: number,
    readonly blockSize: number,
  ) {
    this.totalChunks = Math.ceil(size / chunkSize);
    this.totalBlocks = Math.ceil(size / blockSize);
    this.chunksPerBlock = blockSize / chunkSize;
  }

  blockOffset(block: number): number {
    return block * this.blockSize;
  }

  blockLength(block: number): number {
    return Math.min(this.blockSize, this.size - block * this.blockSize);
  }

  chunkLength(chunk: number): number {
    return Math.min(this.chunkSize, this.size - chunk * this.chunkSize);
  }

  /** Number of chunks in a block (the last block may hold fewer). */
  chunksInBlock(block: number): number {
    return Math.ceil(this.blockLength(block) / this.chunkSize);
  }

  blockOfChunk(chunk: number): number {
    return Math.floor(chunk / this.chunksPerBlock);
  }
}
