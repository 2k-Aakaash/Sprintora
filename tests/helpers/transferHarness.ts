import { createHash, randomBytes } from 'node:crypto';
import { encodeControlMessage, parseControlMessage, type ControlMessage } from '../../src/protocol/control';
import type { TransferTuning } from '../../src/transfer/constants';
import { MemorySink } from '../../src/transfer/sinks/MemorySink';
import { TransferManager, type TransferEvent } from '../../src/transfer/TransferManager';
import type { FileSink, IncomingFileMeta, SinkFactory } from '../../src/transfer/types';
import { createChannelPair, type FakeChannel } from './fakeChannel';

export interface HarnessOptions {
  tuning?: Partial<TransferTuning>;
  bytesPerTick?: number;
  maxMessageSize?: number | null;
  sinkFactory?: (meta: IncomingFileMeta) => FileSink;
}

/** Wraps a sink to observe what the engine does with storage. */
export class SpySink implements FileSink {
  readonly kind = 'memory' as const;
  writes: Array<{ offset: number; length: number }> = [];
  aborted = false;
  released = false;
  constructor(private readonly inner: FileSink, private readonly failAfter = Infinity) {}
  async write(offset: number, data: Uint8Array) {
    if (this.writes.length >= this.failAfter) throw new Error('QuotaExceededError: disk full');
    this.writes.push({ offset, length: data.byteLength });
    return this.inner.write(offset, data);
  }
  finalize(size: number) {
    return this.inner.finalize(size);
  }
  async abort() {
    this.aborted = true;
    return this.inner.abort();
  }
  async release() {
    this.released = true;
    return this.inner.release();
  }
}

/**
 * Two TransferManagers ("alice" sends, "bob" receives) joined by a fake bulk channel pair
 * and an ordered, asynchronous control path that goes through the real JSON encoder and
 * validator, exactly like the control data channel.
 */
export function createHarness(opts: HarnessOptions = {}) {
  const { a, b } = createChannelPair(opts.bytesPerTick);
  const sinks: SpySink[] = [];
  const factory: SinkFactory = async (meta) => {
    const inner = opts.sinkFactory ? opts.sinkFactory(meta) : new MemorySink(meta.mime);
    const spy = inner instanceof SpySink ? inner : new SpySink(inner);
    sinks.push(spy);
    return spy;
  };
  const events = { alice: [] as TransferEvent[], bob: [] as TransferEvent[] };
  const controlLog: Array<{ from: string; msg: ControlMessage }> = [];
  let controlOpen = true;

  const alice = new TransferManager({
    createSink: factory,
    tuning: opts.tuning,
    onChange: () => {},
    onEvent: (e) => events.alice.push(e),
  });
  const bob = new TransferManager({
    createSink: factory,
    tuning: opts.tuning,
    onChange: () => {},
    onEvent: (e) => events.bob.push(e),
  });

  const sender = (from: string, target: () => TransferManager) => (msg: ControlMessage) => {
    if (!controlOpen) return false;
    controlLog.push({ from, msg });
    const raw = encodeControlMessage(msg);
    setTimeout(() => {
      if (!controlOpen) return;
      const parsed = parseControlMessage(raw);
      if (!parsed) throw new Error(`Engine produced an invalid control message: ${raw}`);
      target().handleControl(parsed);
    }, 0);
    return true;
  };

  const maxMessageSize = opts.maxMessageSize === undefined ? 262144 : opts.maxMessageSize;
  alice.attach({ peer: 'bob-222222', bulk: a, sendControl: sender('alice', () => bob), maxMessageSize });
  bob.attach({ peer: 'alice-333333', bulk: b, sendControl: sender('bob', () => alice), maxMessageSize });

  return {
    alice,
    bob,
    aliceChannel: a as FakeChannel,
    bobChannel: b as FakeChannel,
    events,
    sinks,
    controlLog,
    /** Simulates the whole link dropping (both channels close, control stops). */
    breakLink(reason = 'Connection lost') {
      controlOpen = false;
      a.close();
      alice.detach(reason);
      bob.detach(reason);
    },
    async dispose() {
      controlOpen = false;
      await alice.dispose();
      await bob.dispose();
    },
  };
}

export function randomFile(size: number, name = 'data.bin', type = 'application/octet-stream'): File {
  // randomBytes in 16 MiB pieces to keep peak memory reasonable for large test files.
  const parts: Buffer[] = [];
  for (let left = size; left > 0; left -= 16 * 1024 * 1024) parts.push(randomBytes(Math.min(left, 16 * 1024 * 1024)));
  return new File(parts, name, { type, lastModified: 1_700_000_000_000 });
}

export async function sha256Hex(blob: Blob): Promise<string> {
  const hash = createHash('sha256');
  const reader = blob.stream().getReader();
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    hash.update(value);
  }
  return hash.digest('hex');
}

export async function waitFor(predicate: () => boolean, timeoutMs = 20_000, label = 'condition'): Promise<void> {
  const start = Date.now();
  while (!predicate()) {
    if (Date.now() - start > timeoutMs) throw new Error(`Timed out waiting for ${label}`);
    await new Promise((r) => setTimeout(r, 5));
  }
}

export function stateOf(m: TransferManager, id: string) {
  return m.views().find((v) => v.id === id)?.state;
}

export function viewOf(m: TransferManager, id: string) {
  const v = m.views().find((x) => x.id === id);
  if (!v) throw new Error(`No transfer ${id}`);
  return v;
}

/** Waits for bob to see `count` offers and returns their IDs in arrival order. */
export async function offers(h: ReturnType<typeof createHarness>, count: number): Promise<string[]> {
  await waitFor(() => h.events.bob.filter((e) => e.type === 'incoming-offer').length >= count, 5000, 'offers');
  return h.events.bob.filter((e) => e.type === 'incoming-offer').map((e) => e.id);
}
