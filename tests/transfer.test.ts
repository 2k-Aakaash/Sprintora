import { afterEach, describe, expect, it } from 'vitest';
import { decodeFrame, FRAME_BLOCK_END, FRAME_CHUNK } from '../src/protocol/frames';
import { DEFAULT_TUNING } from '../src/transfer/constants';
import { MemorySink } from '../src/transfer/sinks/MemorySink';
import {
  createHarness,
  offers,
  randomFile,
  sha256Hex,
  SpySink,
  stateOf,
  viewOf,
  waitFor,
} from './helpers/transferHarness';

const MiB = 1024 * 1024;
let harness: ReturnType<typeof createHarness> | null = null;

afterEach(async () => {
  await harness?.dispose();
  harness = null;
});

async function sendAndReceive(files: File[], h = (harness = createHarness())) {
  const { ids } = h.alice.sendFiles(files);
  const incoming = await offers(h, files.length);
  for (const id of incoming) await h.bob.accept(id, 'auto');
  await waitFor(
    () => ids.every((id) => stateOf(h.alice, id) === 'completed') && incoming.every((id) => stateOf(h.bob, id) === 'completed'),
    60_000,
    'all transfers to complete',
  );
  return { ids, incoming, h };
}

describe('file transfer engine', () => {
  it('transfers a small text file byte-for-byte with name and MIME type', async () => {
    const file = new File(['hello sprintora\n'.repeat(100)], 'notes.txt', { type: 'text/plain' });
    const { incoming, h } = await sendAndReceive([file]);
    const result = h.bob.getResult(incoming[0])!;
    expect(await result.text()).toBe(await file.text());
    expect(result.type).toBe('text/plain');
    const view = viewOf(h.bob, incoming[0]);
    expect(view.name).toBe('notes.txt');
    expect(view.size).toBe(file.size);
    expect(view.bytesDone).toBe(file.size);
  });

  it('transfers an empty file', async () => {
    const file = new File([], 'empty.dat');
    const { incoming, h } = await sendAndReceive([file]);
    const result = h.bob.getResult(incoming[0])!;
    expect(result.size).toBe(0);
  });

  it('transfers files whose sizes are not multiples of the chunk or block size', async () => {
    const sizes = [1, 1023, 65_535, 65_536, 65_537, MiB - 1, MiB + 1, 3 * MiB + 12_345];
    const files = sizes.map((s, i) => randomFile(s, `f${i}.bin`));
    const { ids, incoming, h } = await sendAndReceive(files);
    // Offers arrive in send order, so index i on both sides is the same file.
    for (let i = 0; i < files.length; i++) {
      expect(viewOf(h.bob, incoming[i]).name).toBe(viewOf(h.alice, ids[i]).name);
      expect(await sha256Hex(h.bob.getResult(incoming[i])!)).toBe(await sha256Hex(files[i]));
    }
  });

  it('sends a large file in bounded chunks, respecting backpressure', async () => {
    const h = (harness = createHarness({ bytesPerTick: 512 * 1024 }));
    const file = randomFile(48 * MiB, 'video.mp4', 'video/mp4');
    const sentSizes: number[] = [];
    h.aliceChannel.interceptor = (buf) => {
      sentSizes.push(buf.byteLength);
      return [buf];
    };
    await sendAndReceive([file], h);
    const id = h.events.bob[0].id;
    expect(await sha256Hex(h.bob.getResult(id)!)).toBe(await sha256Hex(file));

    // Never more than one message past the high-water mark is buffered.
    expect(h.aliceChannel.peakBuffered).toBeLessThanOrEqual(DEFAULT_TUNING.highWaterMark + 64 * 1024 + 9);
    // Default 64 KiB chunks + 9-byte header; never a whole-file message.
    expect(Math.max(...sentSizes)).toBe(64 * 1024 + 9);
    // Exactly one transmission per chunk and block-end: no gratuitous resends.
    expect(sentSizes.length).toBe(48 * 16 + 48);
  });

  it('caps chunk size by the negotiated max message size and falls back to 16 KiB when unknown', async () => {
    for (const [maxMessageSize, expected] of [
      [32 * 1024, 32 * 1024 - 9],
      [null, 16 * 1024 - 9],
    ] as const) {
      const h = createHarness({ maxMessageSize });
      let maxSeen = 0;
      h.aliceChannel.interceptor = (buf) => {
        maxSeen = Math.max(maxSeen, buf.byteLength);
        return [buf];
      };
      const file = randomFile(2 * MiB + 77);
      await sendAndReceive([file], h);
      expect(maxSeen).toBeLessThanOrEqual(maxMessageSize ?? 16 * 1024);
      expect(maxSeen).toBe(expected + 9);
      expect(await sha256Hex(h.bob.getResult(h.events.bob[0].id)!)).toBe(await sha256Hex(file));
      await h.dispose();
    }
  });

  it('runs several transfers concurrently and interleaves them fairly', async () => {
    const h = (harness = createHarness({ bytesPerTick: 256 * 1024 }));
    const files = [randomFile(6 * MiB, 'a.bin'), randomFile(5 * MiB, 'b.bin'), randomFile(300_000, 'c.bin')];
    const streamOrder: number[] = [];
    h.aliceChannel.interceptor = (buf) => {
      const f = decodeFrame(buf);
      if (f?.type === FRAME_BLOCK_END) streamOrder.push(f.stream);
      return [buf];
    };
    const { incoming } = await sendAndReceive(files, h);
    for (let i = 0; i < files.length; i++) {
      expect(await sha256Hex(h.bob.getResult(incoming[i])!)).toBe(await sha256Hex(files[i]));
    }
    // The small file (stream 3, one block) is not queued behind the 6 MiB file...
    expect(streamOrder.indexOf(3)).toBeLessThan(10);
    // ...and the two large files alternate rather than running one after the other.
    const lastOf1 = streamOrder.lastIndexOf(1);
    const firstOf2 = streamOrder.indexOf(2);
    expect(firstOf2).toBeLessThan(lastOf1);
  });

  it('does nothing until the receiver accepts, then reports rejection to the sender', async () => {
    const h = (harness = createHarness());
    const { ids } = h.alice.sendFiles([randomFile(MiB, 'secret.zip')]);
    const [incoming] = await offers(h, 1);
    await new Promise((r) => setTimeout(r, 50));
    expect(h.aliceChannel.sentMessages).toBe(0); // no bytes before consent
    expect(stateOf(h.alice, ids[0])).toBe('offered');
    h.bob.reject(incoming);
    await waitFor(() => stateOf(h.alice, ids[0]) === 'rejected', 5000, 'rejection');
    expect(viewOf(h.alice, ids[0]).error).toMatch(/Declined/);
    expect(stateOf(h.bob, incoming)).toBe('rejected');
  });

  it('lets the sender cancel mid-transfer and frees receiver storage', async () => {
    const h = (harness = createHarness({ bytesPerTick: 128 * 1024 }));
    const { ids } = h.alice.sendFiles([randomFile(32 * MiB)]);
    const [incoming] = await offers(h, 1);
    await h.bob.accept(incoming, 'auto');
    await waitFor(() => viewOf(h.alice, ids[0]).bytesDone > 2 * MiB, 20_000, 'progress');
    h.alice.cancel(ids[0]);
    await waitFor(() => stateOf(h.bob, incoming) === 'cancelled', 5000, 'receiver cancelled');
    expect(stateOf(h.alice, ids[0])).toBe('cancelled');
    await waitFor(() => h.sinks[0].aborted, 2000, 'sink aborted');
    const sentAtCancel = h.aliceChannel.sentMessages;
    await new Promise((r) => setTimeout(r, 100));
    expect(h.aliceChannel.sentMessages - sentAtCancel).toBeLessThan(80); // sending stopped
  });

  it('lets the receiver cancel mid-transfer', async () => {
    const h = (harness = createHarness({ bytesPerTick: 128 * 1024 }));
    const { ids } = h.alice.sendFiles([randomFile(32 * MiB)]);
    const [incoming] = await offers(h, 1);
    await h.bob.accept(incoming, 'auto');
    await waitFor(() => viewOf(h.bob, incoming).bytesDone > MiB, 20_000, 'progress');
    h.bob.cancel(incoming);
    await waitFor(() => stateOf(h.alice, ids[0]) === 'cancelled', 5000, 'sender cancelled');
    expect(stateOf(h.bob, incoming)).toBe('cancelled');
    expect(h.sinks[0].aborted).toBe(true);
  });

  it('recovers a missing chunk by retransmitting its block', async () => {
    const h = (harness = createHarness());
    let dropped = false;
    h.aliceChannel.interceptor = (buf) => {
      const f = decodeFrame(buf);
      if (!dropped && f?.type === FRAME_CHUNK && f.index === 20) {
        dropped = true;
        return [];
      }
      return [buf];
    };
    const file = randomFile(4 * MiB);
    const { ids, incoming } = await sendAndReceive([file], h);
    expect(dropped).toBe(true);
    expect(viewOf(h.alice, ids[0]).retries).toBe(1);
    expect(h.controlLog.some((c) => c.msg.t === 'file-nack' && c.msg.reason === 'missing')).toBe(true);
    expect(await sha256Hex(h.bob.getResult(incoming[0])!)).toBe(await sha256Hex(file));
  });

  it('detects a corrupted chunk with the block hash and retransmits it', async () => {
    const h = (harness = createHarness());
    let corrupted = false;
    h.aliceChannel.interceptor = (buf) => {
      const f = decodeFrame(buf);
      if (!corrupted && f?.type === FRAME_CHUNK && f.index === 33) {
        corrupted = true;
        const copy = buf.slice(0);
        new Uint8Array(copy)[100] ^= 0xff; // flip bits in the payload; length unchanged
        return [copy];
      }
      return [buf];
    };
    const file = randomFile(3 * MiB);
    const { incoming } = await sendAndReceive([file], h);
    expect(corrupted).toBe(true);
    expect(h.controlLog.some((c) => c.msg.t === 'file-nack' && c.msg.reason === 'corrupt')).toBe(true);
    expect(await sha256Hex(h.bob.getResult(incoming[0])!)).toBe(await sha256Hex(file));
  });

  it('flags a chunk of the wrong length as corrupt', async () => {
    const h = (harness = createHarness());
    let truncated = false;
    h.aliceChannel.interceptor = (buf) => {
      const f = decodeFrame(buf);
      if (!truncated && f?.type === FRAME_CHUNK && f.index === 3) {
        truncated = true;
        return [buf.slice(0, 1000)];
      }
      return [buf];
    };
    const file = randomFile(MiB + 5);
    const { incoming } = await sendAndReceive([file], h);
    expect(h.controlLog.some((c) => c.msg.t === 'file-nack' && c.msg.reason === 'corrupt')).toBe(true);
    expect(await sha256Hex(h.bob.getResult(incoming[0])!)).toBe(await sha256Hex(file));
  });

  it('ignores duplicated chunks and block-ends', async () => {
    const h = (harness = createHarness());
    h.aliceChannel.interceptor = (buf) => [buf, buf.slice(0)];
    const file = randomFile(2 * MiB + 999);
    const { ids, incoming } = await sendAndReceive([file], h);
    expect(await sha256Hex(h.bob.getResult(incoming[0])!)).toBe(await sha256Hex(file));
    expect(viewOf(h.alice, ids[0]).retries).toBe(0);
    // Each block written exactly once despite duplicates.
    expect(h.sinks[0].writes.length).toBe(3);
  });

  it('fails cleanly when a block keeps failing verification', async () => {
    const h = (harness = createHarness());
    h.aliceChannel.interceptor = (buf) => {
      const f = decodeFrame(buf);
      if (f?.type === FRAME_CHUNK && f.index === 0) {
        const copy = buf.slice(0);
        new Uint8Array(copy)[50] ^= 1;
        return [copy];
      }
      return [buf];
    };
    const { ids } = h.alice.sendFiles([randomFile(2 * MiB)]);
    const [incoming] = await offers(h, 1);
    await h.bob.accept(incoming, 'auto');
    await waitFor(() => stateOf(h.alice, ids[0]) === 'failed', 10_000, 'sender failure');
    await waitFor(() => stateOf(h.bob, incoming) === 'failed', 5000, 'receiver failure');
    expect(viewOf(h.alice, ids[0]).error).toMatch(/failed verification/);
    expect(h.sinks[0].aborted).toBe(true);
  });

  it('fails both sides and frees storage when the connection drops mid-transfer', async () => {
    const h = (harness = createHarness({ bytesPerTick: 128 * 1024 }));
    const { ids } = h.alice.sendFiles([randomFile(24 * MiB)]);
    const [incoming] = await offers(h, 1);
    await h.bob.accept(incoming, 'auto');
    await waitFor(() => viewOf(h.bob, incoming).bytesDone > MiB, 20_000, 'progress');
    h.breakLink('Connection lost');
    expect(stateOf(h.alice, ids[0])).toBe('failed');
    expect(stateOf(h.bob, incoming)).toBe('failed');
    expect(viewOf(h.bob, incoming).error).toBe('Connection lost');
    await waitFor(() => h.sinks[0].aborted, 2000, 'sink aborted');
  });

  it('fails the transfer when storage fails', async () => {
    const h = (harness = createHarness({ sinkFactory: (m) => new SpySink(new MemorySink(m.mime), 2) }));
    const { ids } = h.alice.sendFiles([randomFile(5 * MiB)]);
    const [incoming] = await offers(h, 1);
    await h.bob.accept(incoming, 'auto');
    await waitFor(() => stateOf(h.bob, incoming) === 'failed', 10_000, 'receiver failure');
    await waitFor(() => stateOf(h.alice, ids[0]) === 'failed', 5000, 'sender failure');
    expect(viewOf(h.bob, incoming).error).toMatch(/Browser storage is full/);
  });

  it('rejects offers above the receiver size limit without receiving data', async () => {
    const h = (harness = createHarness({ tuning: { maxFileSize: MiB } }));
    // The local sender refuses oversized files outright...
    const { ids, refused } = h.alice.sendFiles([randomFile(2 * MiB, 'huge.iso')]);
    expect(ids).toEqual([]);
    expect(refused[0].reason).toMatch(/larger than/);
    // ...and a remote sender with a higher limit is rejected by the receiver before any data.
    h.bob.handleControl({
      t: 'file-offer', id: 'ab'.repeat(16), stream: 1, name: 'huge.iso', size: 2 * MiB,
      mime: 'application/x-iso9660-image', lastModified: 0, chunkSize: 65536, blockSize: 1048576,
    });
    expect(h.controlLog.find((c) => c.from === 'bob' && c.msg.t === 'file-reject')?.msg).toMatchObject({
      reason: 'too-large',
    });
    expect(h.sinks.length).toBe(0);
  });

  it('fails a stalled transfer after the stall timeout', async () => {
    const h = (harness = createHarness({ tuning: { stallTimeoutMs: 1500 } }));
    let blackhole = false;
    h.aliceChannel.interceptor = (buf) => (blackhole ? [] : [buf]);
    const { ids } = h.alice.sendFiles([randomFile(20 * MiB)]);
    const [incoming] = await offers(h, 1);
    await h.bob.accept(incoming, 'auto');
    await waitFor(() => viewOf(h.bob, incoming).bytesDone > 0, 10_000, 'progress');
    blackhole = true;
    await waitFor(() => stateOf(h.alice, ids[0]) === 'failed' || stateOf(h.bob, incoming) === 'failed', 10_000, 'stall');
    const err = viewOf(h.alice, ids[0]).error ?? viewOf(h.bob, incoming).error;
    expect(err).toMatch(/stalled/i);
  });

  it('withdraws an offer nobody answers', async () => {
    const h = (harness = createHarness({ tuning: { offerTimeoutMs: 1200 } }));
    const { ids } = h.alice.sendFiles([randomFile(1000)]);
    const [incoming] = await offers(h, 1);
    await waitFor(() => stateOf(h.alice, ids[0]) === 'cancelled', 5000, 'offer expiry');
    await waitFor(() => stateOf(h.bob, incoming) === 'cancelled', 2000, 'receiver sees withdrawal');
  });

  it('ignores malformed bulk frames and frames for unknown streams', async () => {
    const h = (harness = createHarness());
    const file = randomFile(MiB + 3);
    const { ids } = h.alice.sendFiles([file]);
    const [incoming] = await offers(h, 1);
    await h.bob.accept(incoming, 'auto');
    // Inject garbage directly into bob's receive path.
    h.aliceChannel.send(new Uint8Array([9, 9, 9]));
    h.aliceChannel.send(new Uint8Array(100).fill(7));
    const unknown = new Uint8Array(50);
    new DataView(unknown.buffer).setUint8(0, 1);
    new DataView(unknown.buffer).setUint32(1, 999);
    h.aliceChannel.send(unknown);
    await waitFor(() => stateOf(h.alice, ids[0]) === 'completed', 20_000, 'completion');
    expect(await sha256Hex(h.bob.getResult(incoming)!)).toBe(await sha256Hex(file));
  });

  it('removing a finished transfer releases its stored data', async () => {
    const file = randomFile(1000);
    const { incoming, h } = await sendAndReceive([file]);
    await h.bob.remove(incoming[0]);
    expect(h.sinks[0].released).toBe(true);
    expect(h.bob.views().length).toBe(0);
  });

  it('refuses offers beyond the pending-offer cap (offer flooding)', async () => {
    const h = (harness = createHarness());
    for (let i = 0; i < 105; i++) {
      h.bob.handleControl({
        t: 'file-offer', id: i.toString(16).padStart(32, '0'), stream: i + 1, name: `f${i}`, size: 10,
        mime: 'text/plain', lastModified: 0, chunkSize: 65536, blockSize: 1048576,
      });
    }
    expect(h.bob.views().filter((v) => v.state === 'offered')).toHaveLength(100);
    expect(h.controlLog.filter((c) => c.from === 'bob' && c.msg.t === 'file-reject')).toHaveLength(5);
  });
});
