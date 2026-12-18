import { TransferGeometry } from './constants';
import { equalBytes, fileDigest, sha256 } from './hashing';
import { TransferError, type TransferState } from './types';

export interface BlockUnit {
  index: number;
  data: Uint8Array;
  hash: Uint8Array;
}

/**
 * Sender-side state of one file.
 *
 * Reads the file one block at a time with Blob.slice() (never the whole file), prefetching
 * one block ahead, and tracks which blocks the receiver has acknowledged. At most
 * `window` blocks may be unacknowledged; NACKed blocks are re-read and re-sent.
 */
export class OutgoingTransfer {
  state: TransferState = 'offered';
  readonly geometry: TransferGeometry;
  ackedCount = 0;
  ackedBytes = 0;
  retries = 0;
  error: string | null = null;
  readonly createdAt: number;
  startedAt: number | null = null;
  finishedAt: number | null = null;
  lastProgressAt: number;

  private nextNew = 0;
  private readonly retryQueue: number[] = [];
  private readonly inFlight = new Set<number>();
  private readonly acked: Uint8Array;
  private readonly attempts: Uint8Array;
  private readonly hashes: Uint8Array;
  private readonly hashed: Uint8Array;
  private prefetch: { index: number; promise: Promise<Uint8Array> } | null = null;

  constructor(
    readonly id: string,
    readonly stream: number,
    readonly file: Blob,
    readonly name: string,
    readonly mime: string,
    chunkSize: number,
    blockSize: number,
    private readonly window: number,
    private readonly maxRetries: number,
    now: number,
  ) {
    this.geometry = new TransferGeometry(file.size, chunkSize, blockSize);
    const n = this.geometry.totalBlocks;
    this.acked = new Uint8Array(n);
    this.attempts = new Uint8Array(n);
    this.hashes = new Uint8Array(n * 32);
    this.hashed = new Uint8Array(n);
    this.createdAt = now;
    this.lastProgressAt = now;
  }

  get size(): number {
    return this.file.size;
  }

  get allAcked(): boolean {
    return this.ackedCount === this.geometry.totalBlocks;
  }

  /** True if a block can be produced now (there is work and the window allows it). */
  get canProduce(): boolean {
    if (this.state !== 'transferring') return false;
    if (this.retryQueue.length > 0) return true;
    return this.nextNew < this.geometry.totalBlocks && this.inFlight.size < this.window;
  }

  start(now: number): void {
    this.state = 'transferring';
    this.startedAt = now;
    this.lastProgressAt = now;
  }

  /**
   * Reads and hashes the next block to send (a retransmission first). Returns null if
   * nothing is ready or the transfer stopped while reading.
   */
  async produce(): Promise<BlockUnit | null> {
    if (!this.canProduce) return null;
    const index = this.retryQueue.length > 0 ? this.retryQueue.shift()! : this.nextNew++;
    this.inFlight.add(index);

    const data = await this.readBlock(index);
    if (this.state !== 'transferring') return null;
    const hash = await sha256(data);
    if (this.state !== 'transferring') return null;

    const slot = this.hashes.subarray(index * 32, index * 32 + 32);
    if (this.hashed[index]) {
      // A retransmission must read exactly the same bytes; otherwise the file changed on disk.
      if (!equalBytes(slot, hash)) {
        throw new TransferError('source-changed', 'The file changed on disk during the transfer.');
      }
    } else {
      slot.set(hash);
      this.hashed[index] = 1;
    }

    // Prefetch the next new block while this one is being sent.
    if (this.nextNew < this.geometry.totalBlocks && !this.prefetch) {
      const next = this.nextNew;
      this.prefetch = { index: next, promise: this.sliceBlock(next) };
      // A failed prefetch is reported when the block is actually needed.
      this.prefetch.promise.catch(() => {});
    }
    return { index, data, hash };
  }

  /** Receiver confirmed these blocks are verified and stored. Returns true if anything changed. */
  onAck(blocks: number[], now: number): boolean {
    let changed = false;
    for (const b of blocks) {
      if (b >= this.geometry.totalBlocks || this.acked[b]) continue; // duplicate or bogus ack
      const queued = this.retryQueue.indexOf(b);
      if (!this.inFlight.has(b) && queued < 0) continue; // never sent: ignore
      // An ack can overtake a retransmission request for the same block; the ack wins.
      if (queued >= 0) this.retryQueue.splice(queued, 1);
      this.inFlight.delete(b);
      this.acked[b] = 1;
      this.ackedCount++;
      this.ackedBytes += this.geometry.blockLength(b);
      changed = true;
    }
    if (changed) this.lastProgressAt = now;
    return changed;
  }

  /** Receiver asks for a block again. Throws if the block has exhausted its retries. */
  onNack(block: number): void {
    if (!this.inFlight.has(block) || this.acked[block]) return;
    this.inFlight.delete(block);
    this.attempts[block]++;
    if (this.attempts[block] > this.maxRetries) {
      throw new TransferError('too-many-retries', `Block ${block} failed verification repeatedly.`);
    }
    this.retries++;
    this.retryQueue.push(block);
  }

  async digest(): Promise<string> {
    return fileDigest(this.hashes);
  }

  /** Releases references to file data (prefetch). */
  dispose(): void {
    this.prefetch = null;
  }

  private async readBlock(index: number): Promise<Uint8Array> {
    const pre = this.prefetch;
    if (pre && pre.index === index) {
      this.prefetch = null;
      return pre.promise;
    }
    return this.sliceBlock(index);
  }

  private async sliceBlock(index: number): Promise<Uint8Array> {
    const start = this.geometry.blockOffset(index);
    const end = start + this.geometry.blockLength(index);
    try {
      return new Uint8Array(await this.file.slice(start, end).arrayBuffer());
    } catch (err) {
      throw new TransferError(
        'source-unreadable',
        `Could not read the file (${(err as Error).name || 'error'}). Was it moved or modified?`,
      );
    }
  }
}
