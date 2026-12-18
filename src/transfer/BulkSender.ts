import { encodeBlockEndFrame, encodeChunkFrame } from '../protocol/frames';
import type { OutgoingTransfer } from './OutgoingTransfer';
import type { BulkChannelLike } from './types';

export interface BulkSenderOptions {
  highWaterMark: number;
  lowWaterMark: number;
  /** Called after every block is queued (for progress of bytes handed to the channel). */
  onBlockSent?: (transfer: OutgoingTransfer, index: number) => void;
  /** Called when producing or sending a block of `transfer` fails. */
  onTransferError: (transfer: OutgoingTransfer, error: unknown) => void;
}

/**
 * Pushes file frames into the bulk data channel with real backpressure.
 *
 * - Before each send, if `bufferedAmount` is above the high-water mark, it waits for the
 *   channel's `bufferedamountlow` event (threshold = low-water mark). It never polls.
 * - Transfers take turns block by block (round-robin), so concurrent files progress together
 *   and a huge file cannot starve a small one.
 * - Only one pump loop runs at a time; `kick()` is cheap to call whenever work may be available.
 */
export class BulkSender {
  private readonly transfers: OutgoingTransfer[] = [];
  private cursor = 0;
  private pumping = false;
  private closed = false;
  private drainWaiters: Array<{ resolve: () => void; reject: (e: Error) => void }> = [];

  constructor(
    private readonly channel: BulkChannelLike,
    private readonly opts: BulkSenderOptions,
  ) {
    channel.bufferedAmountLowThreshold = opts.lowWaterMark;
    channel.addEventListener('bufferedamountlow', this.onLow);
    channel.addEventListener('close', this.onClose);
  }

  add(transfer: OutgoingTransfer): void {
    if (!this.transfers.includes(transfer)) this.transfers.push(transfer);
    this.kick();
  }

  remove(transfer: OutgoingTransfer): void {
    const i = this.transfers.indexOf(transfer);
    if (i >= 0) {
      this.transfers.splice(i, 1);
      if (this.cursor > i) this.cursor--;
    }
  }

  kick(): void {
    if (this.pumping || this.closed) return;
    void this.pump();
  }

  dispose(): void {
    this.closed = true;
    this.channel.removeEventListener('bufferedamountlow', this.onLow);
    this.channel.removeEventListener('close', this.onClose);
    this.rejectWaiters(new Error('Bulk sender disposed'));
    this.transfers.length = 0;
  }

  private async pump(): Promise<void> {
    this.pumping = true;
    try {
      for (;;) {
        if (this.closed || this.channel.readyState !== 'open') return;
        const transfer = this.nextReady();
        if (!transfer) return;
        try {
          const unit = await transfer.produce();
          if (!unit || transfer.state !== 'transferring') continue;
          const g = transfer.geometry;
          const firstChunk = unit.index * g.chunksPerBlock;
          const count = g.chunksInBlock(unit.index);
          for (let i = 0; i < count; i++) {
            const offset = i * g.chunkSize;
            const payload = unit.data.subarray(offset, Math.min(offset + g.chunkSize, unit.data.byteLength));
            await this.waitForCapacity();
            if (transfer.state !== 'transferring') break;
            this.channel.send(encodeChunkFrame(transfer.stream, firstChunk + i, payload));
          }
          if (transfer.state !== 'transferring') continue;
          await this.waitForCapacity();
          if (transfer.state !== 'transferring') continue;
          this.channel.send(encodeBlockEndFrame(transfer.stream, unit.index, unit.hash));
          this.opts.onBlockSent?.(transfer, unit.index);
        } catch (err) {
          if (this.closed || this.channel.readyState !== 'open') return;
          this.remove(transfer);
          this.opts.onTransferError(transfer, err);
        }
      }
    } finally {
      this.pumping = false;
    }
  }

  /** Round-robin over transfers that can produce a block now. */
  private nextReady(): OutgoingTransfer | null {
    const n = this.transfers.length;
    for (let k = 0; k < n; k++) {
      const i = (this.cursor + k) % n;
      const t = this.transfers[i];
      if (t.canProduce) {
        this.cursor = (i + 1) % n;
        return t;
      }
    }
    return null;
  }

  private waitForCapacity(): Promise<void> {
    if (this.channel.readyState !== 'open') return Promise.reject(new Error('Data channel closed'));
    if (this.channel.bufferedAmount <= this.opts.highWaterMark) return Promise.resolve();
    return new Promise((resolve, reject) => this.drainWaiters.push({ resolve, reject }));
  }

  private onLow = (): void => {
    const waiters = this.drainWaiters;
    this.drainWaiters = [];
    for (const w of waiters) w.resolve();
  };

  private onClose = (): void => {
    this.closed = true;
    this.rejectWaiters(new Error('Data channel closed'));
  };

  private rejectWaiters(err: Error): void {
    const waiters = this.drainWaiters;
    this.drainWaiters = [];
    for (const w of waiters) w.reject(err);
  }
}
