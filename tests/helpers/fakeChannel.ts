import type { BulkChannelLike } from '../../src/transfer/types';

type Listener = (event: never) => void;

/** Rewrites, drops (return []) or duplicates frames in flight, for fault injection. */
export type Interceptor = (data: ArrayBuffer) => ArrayBuffer[];

/**
 * In-memory stand-in for an RTCDataChannel pair, modelling what the transfer engine depends on:
 *  - `send()` copies the data, increases `bufferedAmount`, and throws OperationError past
 *    `maxBuffered`, the way Chromium fails a channel whose buffer overflows;
 *  - a "network" drains at most `bytesPerTick` per macrotask, so a fast sender really
 *    builds up a buffer and must respect backpressure;
 *  - `bufferedamountlow` fires when the buffer falls to or below `bufferedAmountLowThreshold`;
 *  - delivery is ordered and asynchronous.
 */
export class FakeChannel implements BulkChannelLike {
  readyState: RTCDataChannelState = 'open';
  bufferedAmount = 0;
  bufferedAmountLowThreshold = 0;
  peakBuffered = 0;
  sentMessages = 0;
  interceptor: Interceptor | null = null;
  peer!: FakeChannel;
  private readonly listeners = new Map<string, Set<Listener>>();
  private readonly queue: ArrayBuffer[] = [];
  private scheduled = false;

  constructor(
    private readonly bytesPerTick: number,
    private readonly maxBuffered: number,
  ) {}

  send(data: Uint8Array): void {
    if (this.readyState !== 'open') throw new DOMException('Channel not open', 'InvalidStateError');
    if (this.bufferedAmount + data.byteLength > this.maxBuffered) {
      throw new DOMException('Send queue is full', 'OperationError');
    }
    const copy = data.slice().buffer;
    this.bufferedAmount += copy.byteLength;
    this.peakBuffered = Math.max(this.peakBuffered, this.bufferedAmount);
    this.sentMessages++;
    this.queue.push(copy);
    this.schedule();
  }

  addEventListener(type: string, listener: Listener): void {
    let set = this.listeners.get(type);
    if (!set) this.listeners.set(type, (set = new Set()));
    set.add(listener);
  }

  removeEventListener(type: string, listener: Listener): void {
    this.listeners.get(type)?.delete(listener);
  }

  /** Closes both ends, like a peer connection going away. */
  close(): void {
    for (const ch of [this, this.peer]) {
      if (ch.readyState === 'closed') continue;
      ch.readyState = 'closed';
      ch.queue.length = 0;
      ch.bufferedAmount = 0;
      ch.fire('close', undefined);
    }
  }

  private schedule(): void {
    if (this.scheduled) return;
    this.scheduled = true;
    setTimeout(() => this.drain(), 0);
  }

  private drain(): void {
    this.scheduled = false;
    if (this.readyState !== 'open') return;
    let budget = this.bytesPerTick;
    while (this.queue.length > 0 && budget > 0) {
      const msg = this.queue.shift()!;
      budget -= msg.byteLength;
      const before = this.bufferedAmount;
      this.bufferedAmount -= msg.byteLength;
      const out = this.interceptor ? this.interceptor(msg) : [msg];
      for (const m of out) this.peer.fire('message', { data: m });
      if (before > this.bufferedAmountLowThreshold && this.bufferedAmount <= this.bufferedAmountLowThreshold) {
        this.fire('bufferedamountlow', undefined);
      }
      if (this.readyState !== 'open') return;
    }
    if (this.queue.length > 0) this.schedule();
  }

  private fire(type: string, event: unknown): void {
    for (const l of [...(this.listeners.get(type) ?? [])]) (l as (e: unknown) => void)(event);
  }
}

export function createChannelPair(bytesPerTick = 2 * 1024 * 1024, maxBuffered = 16 * 1024 * 1024) {
  const a = new FakeChannel(bytesPerTick, maxBuffered);
  const b = new FakeChannel(bytesPerTick, maxBuffered);
  a.peer = b;
  b.peer = a;
  return { a, b };
}
