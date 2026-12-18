import { HASH_BYTES } from '../protocol/frames';
import { TransferGeometry } from './constants';
import { equalBytes, fileDigest, sha256 } from './hashing';
import { TransferError, type FileSink, type TransferState } from './types';

const RECEIVING = 0;
const VERIFYING = 1;
const STORED = 2;

interface Assembly {
  buffer: Uint8Array;
  received: Uint8Array;
  count: number;
  expected: number;
  corrupt: boolean;
}

export interface IncomingCallbacks {
  /** Blocks verified and persisted; to be acknowledged to the sender. */
  ack(blocks: number[]): void;
  /** Ask the sender to retransmit a block. */
  nack(block: number, reason: 'missing' | 'corrupt'): void;
  /** Fatal error (storage failure, protocol violation). */
  fail(error: TransferError): void;
  /** Progress changed (throttled by the manager). */
  progress(): void;
}

/**
 * Receiver-side state of one file.
 *
 * Chunks are copied into a per-block buffer. When the sender's BLOCK_END arrives, the block
 * is checked (every chunk present, SHA-256 matches), written to the sink at its offset,
 * and only then acknowledged. Memory use is bounded by `maxAssemblies` blocks. Duplicate
 * chunks and blocks are ignored. Incomplete or corrupt blocks are NACKed for retransmission.
 */
export class IncomingTransfer {
  state: TransferState = 'offered';
  readonly geometry: TransferGeometry;
  sink: FileSink | null = null;
  result: Blob | null = null;
  verifiedCount = 0;
  verifiedBytes = 0;
  duplicates = 0;
  retries = 0;
  error: string | null = null;
  readonly createdAt: number;
  startedAt: number | null = null;
  finishedAt: number | null = null;
  lastProgressAt: number;

  private readonly assemblies = new Map<number, Assembly>();
  /** Per block: RECEIVING (0), VERIFYING (hash/write in progress) or STORED. */
  private readonly blockState: Uint8Array;
  private readonly hashes: Uint8Array;
  private writeChain: Promise<void> = Promise.resolve();
  private pendingAcks: number[] = [];
  private ackScheduled = false;

  constructor(
    readonly id: string,
    readonly stream: number,
    readonly name: string,
    readonly size: number,
    readonly mime: string,
    chunkSize: number,
    blockSize: number,
    private readonly maxAssemblies: number,
    private readonly cb: IncomingCallbacks,
    now: number,
  ) {
    this.geometry = new TransferGeometry(size, chunkSize, blockSize);
    this.blockState = new Uint8Array(this.geometry.totalBlocks);
    this.hashes = new Uint8Array(this.geometry.totalBlocks * HASH_BYTES);
    this.createdAt = now;
    this.lastProgressAt = now;
  }

  start(sink: FileSink, now: number): void {
    this.sink = sink;
    this.state = 'transferring';
    this.startedAt = now;
    this.lastProgressAt = now;
  }

  get complete(): boolean {
    return this.verifiedCount === this.geometry.totalBlocks;
  }

  onChunk(index: number, payload: Uint8Array, now: number): void {
    if (this.state !== 'transferring') return;
    const g = this.geometry;
    if (index >= g.totalChunks) {
      return this.violation(`chunk index ${index} out of range`);
    }
    const block = g.blockOfChunk(index);
    if (this.blockState[block] !== RECEIVING) {
      this.duplicates++; // block already complete (being verified or stored)
      return;
    }
    let asm = this.assemblies.get(block);
    if (!asm) {
      if (this.assemblies.size >= this.maxAssemblies) {
        return this.violation('too many partially received blocks');
      }
      const expected = g.chunksInBlock(block);
      asm = {
        buffer: new Uint8Array(g.blockLength(block)),
        received: new Uint8Array(expected),
        count: 0,
        expected,
        corrupt: false,
      };
      this.assemblies.set(block, asm);
    }
    const local = index - block * g.chunksPerBlock;
    if (asm.received[local]) {
      this.duplicates++;
      return;
    }
    if (payload.byteLength !== g.chunkLength(index)) {
      asm.corrupt = true; // wrong length: cannot be placed safely; the block will be re-requested
      return;
    }
    asm.buffer.set(payload, local * g.chunkSize);
    asm.received[local] = 1;
    asm.count++;
    this.lastProgressAt = now;
  }

  onBlockEnd(block: number, hash: Uint8Array, now: number): void {
    if (this.state !== 'transferring') return;
    if (block >= this.geometry.totalBlocks) return this.violation(`block index ${block} out of range`);
    if (this.blockState[block] === STORED) {
      // Already stored: re-acknowledge so a sender that retransmitted it is not left waiting.
      this.duplicates++;
      this.queueAck(block);
      return;
    }
    if (this.blockState[block] === VERIFYING) {
      this.duplicates++; // duplicate end marker while the first copy is being checked
      return;
    }
    const asm = this.assemblies.get(block);
    this.assemblies.delete(block);
    this.lastProgressAt = now;
    if (asm?.corrupt) {
      this.retries++;
      this.cb.nack(block, 'corrupt');
      return;
    }
    if (!asm || asm.count < asm.expected) {
      this.retries++;
      this.cb.nack(block, 'missing');
      return;
    }
    this.blockState[block] = VERIFYING;
    // Copy the hash: the frame's ArrayBuffer is not ours to keep.
    const expectedHash = hash.slice();
    void this.verifyAndStore(block, asm.buffer, expectedHash);
  }

  /** Sender reports all blocks acknowledged; finish with whole-file verification. */
  async finish(digest: string, now: () => number): Promise<void> {
    if (this.state !== 'transferring') return;
    this.state = 'verifying';
    await this.writeChain;
    if ((this.state as TransferState) !== 'verifying') return;
    if (!this.complete) {
      throw new TransferError('incomplete', 'Sender finished but blocks are missing.');
    }
    const local = await fileDigest(this.hashes);
    if (local !== digest) {
      throw new TransferError('integrity', 'File checksum does not match the sender.');
    }
    if (!this.sink) throw new TransferError('internal', 'No storage for transfer.');
    this.result = await this.sink.finalize(this.size);
    this.state = 'completed';
    this.finishedAt = now();
  }

  /** Stops processing and discards partial data. */
  async abort(state: 'cancelled' | 'failed' | 'rejected', error?: string): Promise<void> {
    if (state === 'failed' && error) this.error = error;
    this.state = state;
    this.finishedAt ??= Date.now();
    this.assemblies.clear();
    this.pendingAcks = [];
    const sink = this.sink;
    if (sink) {
      // Wait for in-flight writes so abort does not race them, then delete partial data.
      await this.writeChain.catch(() => {});
      await sink.abort().catch(() => {});
    }
  }

  private async verifyAndStore(block: number, buffer: Uint8Array, expectedHash: Uint8Array): Promise<void> {
    let actual: Uint8Array;
    try {
      actual = await sha256(buffer);
    } catch (err) {
      this.cb.fail(new TransferError('hash-failed', `Hashing failed: ${(err as Error).message}`));
      return;
    }
    if (this.state !== 'transferring' && this.state !== 'verifying') return;
    if (!equalBytes(actual, expectedHash)) {
      this.blockState[block] = RECEIVING; // accept the retransmission
      this.retries++;
      this.cb.nack(block, 'corrupt');
      return;
    }
    const offset = this.geometry.blockOffset(block);
    const length = buffer.byteLength;
    this.writeChain = this.writeChain.then(async () => {
      if (this.state !== 'transferring' && this.state !== 'verifying') return;
      if (this.blockState[block] === STORED) return;
      try {
        await this.sink!.write(offset, buffer);
      } catch (err) {
        this.cb.fail(
          new TransferError('storage', storageErrorText(err)),
        );
        return;
      }
      this.blockState[block] = STORED;
      this.hashes.set(expectedHash, block * HASH_BYTES);
      this.verifiedCount++;
      this.verifiedBytes += length;
      this.lastProgressAt = Date.now();
      this.queueAck(block);
      this.cb.progress();
    });
  }

  private queueAck(block: number): void {
    this.pendingAcks.push(block);
    if (this.pendingAcks.length >= 32) {
      this.flushAcks();
      return;
    }
    // Coalesce acks for blocks verified in the same turn into one message. A microtask, not a
    // timer: browsers throttle timers in background tabs to ~1/s, which stalled the sender.
    if (!this.ackScheduled) {
      this.ackScheduled = true;
      queueMicrotask(() => {
        this.ackScheduled = false;
        this.flushAcks();
      });
    }
  }

  private flushAcks(): void {
    if (this.pendingAcks.length === 0) return;
    const blocks = this.pendingAcks;
    this.pendingAcks = [];
    this.cb.ack(blocks);
  }

  private violation(detail: string): void {
    this.cb.fail(new TransferError('protocol', `Protocol violation from sender: ${detail}`));
  }
}

/**
 * Private/incognito windows keep browser storage in memory with a limit far below what
 * navigator.storage.estimate() reports, so running out mid-transfer is possible despite the
 * pre-accept quota check. Tell the user what to do about it.
 */
function storageErrorText(err: unknown): string {
  const e = err as { name?: string; message?: string };
  if (e?.name === 'QuotaExceededError' || /QuotaExceeded|No space/i.test(e?.message ?? '')) {
    return 'Browser storage is full. Private windows have very little; use “Save to…” or a normal window, or free disk space.';
  }
  return `Could not store the file: ${e?.message || 'write failed'}`;
}
