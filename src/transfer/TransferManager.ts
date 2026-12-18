import { randomId } from '../lib/ids';
import { sanitizeFilename, sanitizeMimeType } from '../lib/filename';
import type { ControlMessage } from '../protocol/control';
import { decodeFrame, FRAME_CHUNK } from '../protocol/frames';
import { BulkSender } from './BulkSender';
import { chooseBlockSize, chooseChunkSize, DEFAULT_TUNING, type TransferTuning } from './constants';
import { IncomingTransfer } from './IncomingTransfer';
import { OutgoingTransfer } from './OutgoingTransfer';
import { ProgressMeter } from './ProgressMeter';
import {
  TERMINAL_STATES,
  TransferError,
  type BulkChannelLike,
  type ReceiveMode,
  type SinkFactory,
  type TransferView,
} from './types';

/** What the manager needs from an active peer link. */
export interface LinkPort {
  peer: string;
  bulk: BulkChannelLike;
  sendControl(msg: ControlMessage): boolean;
  maxMessageSize: number | null;
}

interface Entry {
  peer: string;
  meter: ProgressMeter;
  out?: OutgoingTransfer;
  inc?: IncomingTransfer;
  /** Cached object URL for saving a completed incoming file. */
  objectUrl?: string;
}

export interface TransferManagerOptions {
  createSink: SinkFactory;
  tuning?: Partial<TransferTuning>;
  /** Called (throttled) whenever transfer views change. */
  onChange: () => void;
  /** Called for notable events the UI may want to surface. */
  onEvent?: (event: TransferEvent) => void;
  now?: () => number;
}

export type TransferEvent =
  | { type: 'incoming-offer'; id: string; name: string; size: number; peer: string }
  | { type: 'completed'; id: string; direction: 'incoming' | 'outgoing'; name: string }
  | { type: 'failed'; id: string; name: string; error: string }
  | { type: 'rejected'; id: string; name: string; reason: string };

/** Unanswered incoming offers kept at once; further offers are refused. */
export const MAX_PENDING_OFFERS = 100;

const REJECT_TEXT: Record<string, string> = {
  declined: 'Declined by the receiver',
  'too-large': 'File exceeds the receiver’s size limit',
  'no-storage': 'Receiver has no storage for this file',
  invalid: 'Receiver rejected the file details',
};

/**
 * Owns every file transfer of the app session: outgoing and incoming, active and finished.
 *
 * A peer link is attached while a session is connected. Detaching (link lost or session
 * ended) fails the active transfers and frees their temporary storage, while completed
 * transfers stay available to save until the user removes them.
 */
export class TransferManager {
  private readonly tuning: TransferTuning;
  private readonly entries = new Map<string, Entry>();
  private readonly order: string[] = [];
  private link: LinkPort | null = null;
  private sender: BulkSender | null = null;
  private readonly streamsIn = new Map<number, IncomingTransfer>();
  private nextStream = 1;
  private linkHealthy = false;
  private watchdog: ReturnType<typeof setInterval> | null = null;
  private flushTimer: ReturnType<typeof setTimeout> | null = null;
  private viewsCache: TransferView[] = [];
  private dirty = true;
  private readonly now: () => number;

  constructor(private readonly opts: TransferManagerOptions) {
    this.tuning = { ...DEFAULT_TUNING, ...opts.tuning };
    this.now = opts.now ?? Date.now;
  }

  // ---------------------------------------------------------------------------
  // Link lifecycle

  attach(link: LinkPort): void {
    this.detach('A new session started.');
    this.link = link;
    this.linkHealthy = true;
    this.nextStream = 1;
    this.sender = new BulkSender(link.bulk, {
      highWaterMark: this.tuning.highWaterMark,
      lowWaterMark: this.tuning.lowWaterMark,
      onTransferError: (t, err) => this.failOutgoing(t, err, true),
    });
    link.bulk.addEventListener('message', this.onBulkMessage);
    this.watchdog = setInterval(() => this.checkWatchdogs(), 1000);
  }

  /** Link gone: active transfers cannot continue. */
  detach(reason: string): void {
    const link = this.link;
    if (!link) return;
    link.bulk.removeEventListener('message', this.onBulkMessage);
    this.sender?.dispose();
    this.sender = null;
    this.link = null;
    this.streamsIn.clear();
    if (this.watchdog) clearInterval(this.watchdog);
    this.watchdog = null;
    for (const e of this.entries.values()) {
      if (e.out && !TERMINAL_STATES.includes(e.out.state)) {
        e.out.state = 'failed';
        e.out.error = reason;
        e.out.finishedAt = this.now();
        e.out.dispose();
      }
      if (e.inc && !TERMINAL_STATES.includes(e.inc.state)) {
        void e.inc.abort('failed', reason);
      }
    }
    this.markDirty(true);
  }

  /** While the link is reconnecting, stall timers are paused. */
  setLinkHealthy(healthy: boolean): void {
    if (healthy && !this.linkHealthy) {
      const t = this.now();
      for (const e of this.entries.values()) {
        if (e.out) e.out.lastProgressAt = t;
        if (e.inc) e.inc.lastProgressAt = t;
      }
      this.sender?.kick();
    }
    this.linkHealthy = healthy;
  }

  // ---------------------------------------------------------------------------
  // User actions

  /** Offers files to the connected peer. Returns the IDs of the offers created. */
  sendFiles(files: File[]): { ids: string[]; refused: Array<{ name: string; reason: string }> } {
    const link = this.link;
    const ids: string[] = [];
    const refused: Array<{ name: string; reason: string }> = [];
    if (!link) {
      return { ids, refused: files.map((f) => ({ name: f.name, reason: 'Not connected' })) };
    }
    const chunkSize = chooseChunkSize(this.tuning.preferredChunkSize, link.maxMessageSize);
    const blockSize = chooseBlockSize(chunkSize, this.tuning.targetBlockSize);
    for (const file of files) {
      if (file.size > this.tuning.maxFileSize) {
        refused.push({ name: file.name, reason: 'File is larger than the allowed maximum' });
        continue;
      }
      const id = randomId();
      const stream = this.nextStream++;
      const name = sanitizeFilename(file.name);
      const mime = sanitizeMimeType(file.type);
      const t = new OutgoingTransfer(
        id, stream, file, name, mime, chunkSize, blockSize,
        this.tuning.windowBlocks, this.tuning.maxBlockRetries, this.now(),
      );
      this.addEntry(id, { peer: link.peer, meter: new ProgressMeter(), out: t });
      const sent = link.sendControl({
        t: 'file-offer',
        id,
        stream,
        name,
        size: file.size,
        mime,
        lastModified: Math.max(0, Math.floor(file.lastModified || 0)),
        chunkSize,
        blockSize,
      });
      if (!sent) {
        t.state = 'failed';
        t.error = 'Connection lost before the offer was sent';
        t.finishedAt = this.now();
      }
      ids.push(id);
    }
    this.markDirty(true);
    return { ids, refused };
  }

  /**
   * Accepts an incoming file. For `disk` mode the sink factory opens a save dialog, which
   * browsers allow only during a user gesture, so this must be called directly from a click
   * handler. It calls the factory before any `await`.
   */
  async accept(id: string, mode: ReceiveMode): Promise<void> {
    const inc = this.entries.get(id)?.inc;
    if (!inc || inc.state !== 'offered') return;
    const sinkPromise = this.opts.createSink({ id, name: inc.name, size: inc.size, mime: inc.mime }, mode);
    inc.state = 'preparing';
    this.markDirty(true);
    let sink;
    try {
      sink = await sinkPromise;
    } catch (err) {
      if ((err as Error).name === 'AbortError') {
        // User closed the save dialog: return to the offer so they can choose again.
        inc.state = 'offered';
        this.markDirty(true);
        return;
      }
      const reason = err instanceof TransferError && err.code === 'no-storage' ? 'no-storage' : 'invalid';
      this.link?.sendControl({ t: 'file-reject', id, reason });
      await inc.abort('failed', (err as Error).message);
      this.markDirty(true);
      return;
    }
    if ((inc.state as string) !== 'preparing' || !this.link) {
      await sink.abort().catch(() => {});
      return;
    }
    inc.start(sink, this.now());
    // For an empty file nothing is streamed: the sender answers the accept with file-end.
    if (!this.link.sendControl({ t: 'file-accept', id })) {
      await inc.abort('failed', 'Connection lost');
    }
    this.markDirty(true);
  }

  reject(id: string): void {
    const inc = this.entries.get(id)?.inc;
    if (!inc || (inc.state !== 'offered' && inc.state !== 'preparing')) return;
    this.link?.sendControl({ t: 'file-reject', id, reason: 'declined' });
    this.streamsIn.delete(inc.stream);
    void inc.abort('rejected');
    this.markDirty(true);
  }

  cancel(id: string): void {
    const e = this.entries.get(id);
    if (!e) return;
    if (e.out && !TERMINAL_STATES.includes(e.out.state)) {
      this.link?.sendControl({ t: 'file-cancel', id });
      this.endOutgoing(e.out, 'cancelled');
    } else if (e.inc && !TERMINAL_STATES.includes(e.inc.state)) {
      if (e.inc.state === 'offered') return this.reject(id);
      this.link?.sendControl({ t: 'file-cancel', id });
      this.streamsIn.delete(e.inc.stream);
      void e.inc.abort('cancelled').then(() => this.markDirty(true));
    }
    this.markDirty(true);
  }

  /** The completed incoming file (null if not completed, or if it was saved straight to disk). */
  getResult(id: string): Blob | null {
    const inc = this.entries.get(id)?.inc;
    return inc && inc.state === 'completed' ? inc.result : null;
  }

  /** Returns the completed file for saving (never opened or rendered by the app). */
  getSavable(id: string): { url: string; name: string } | null {
    const e = this.entries.get(id);
    const result = this.getResult(id);
    if (!e || !e.inc || !result) return null;
    e.objectUrl ??= URL.createObjectURL(result);
    return { url: e.objectUrl, name: e.inc.name };
  }

  /** Removes a finished entry and deletes any stored data. */
  async remove(id: string): Promise<void> {
    const e = this.entries.get(id);
    if (!e) return;
    const active =
      (e.out && !TERMINAL_STATES.includes(e.out.state)) || (e.inc && !TERMINAL_STATES.includes(e.inc.state));
    if (active) return;
    this.entries.delete(id);
    this.order.splice(this.order.indexOf(id), 1);
    if (e.objectUrl) URL.revokeObjectURL(e.objectUrl);
    if (e.inc) {
      e.inc.result = null;
      await e.inc.sink?.release().catch(() => {});
    }
    this.markDirty(true);
  }

  /** Releases everything (page unload). */
  async dispose(): Promise<void> {
    this.detach('Page closed');
    if (this.flushTimer) clearTimeout(this.flushTimer);
    for (const id of [...this.order]) await this.remove(id);
  }

  // ---------------------------------------------------------------------------
  // Protocol

  /** Handles a transfer-related control message. Returns false if it is not one. */
  handleControl(msg: ControlMessage): boolean {
    switch (msg.t) {
      case 'file-offer':
        this.onOffer(msg);
        return true;
      case 'file-accept': {
        const out = this.outgoing(msg.id);
        if (out?.state === 'offered') {
          out.start(this.now());
          if (out.size === 0) void this.finishOutgoing(out);
          else this.sender?.add(out);
          this.markDirty(true);
        }
        return true;
      }
      case 'file-reject': {
        const out = this.outgoing(msg.id);
        if (out && (out.state === 'offered' || out.state === 'transferring')) {
          out.error = REJECT_TEXT[msg.reason] ?? 'Rejected';
          this.endOutgoing(out, 'rejected');
          this.opts.onEvent?.({ type: 'rejected', id: out.id, name: out.name, reason: out.error });
        }
        return true;
      }
      case 'file-ack': {
        const out = this.outgoing(msg.id);
        if (out?.state === 'transferring' && out.onAck(msg.blocks, this.now())) {
          if (out.allAcked) void this.finishOutgoing(out);
          else this.sender?.kick();
          this.markDirty(false);
        }
        return true;
      }
      case 'file-nack': {
        const out = this.outgoing(msg.id);
        if (out?.state === 'transferring') {
          try {
            out.onNack(msg.block);
            this.sender?.kick();
          } catch (err) {
            this.failOutgoing(out, err, true);
          }
          this.markDirty(false);
        }
        return true;
      }
      case 'file-done': {
        const out = this.outgoing(msg.id);
        if (out?.state === 'verifying') {
          out.state = 'completed';
          out.finishedAt = this.now();
          out.dispose();
          this.sender?.remove(out);
          this.opts.onEvent?.({ type: 'completed', id: out.id, direction: 'outgoing', name: out.name });
          this.markDirty(true);
        }
        return true;
      }
      case 'file-end': {
        const inc = this.incoming(msg.id);
        if (inc?.state === 'transferring') void this.finishIncoming(inc, msg.digest);
        return true;
      }
      case 'file-cancel':
      case 'file-error': {
        const text = msg.t === 'file-cancel' ? 'Cancelled by the other side' : `Peer reported: ${msg.reason}`;
        const out = this.outgoing(msg.id);
        if (out && !TERMINAL_STATES.includes(out.state)) {
          out.error = text;
          this.endOutgoing(out, msg.t === 'file-cancel' ? 'cancelled' : 'failed');
        }
        const inc = this.incoming(msg.id);
        if (inc && !TERMINAL_STATES.includes(inc.state)) {
          this.streamsIn.delete(inc.stream);
          inc.error = text;
          void inc.abort(msg.t === 'file-cancel' ? 'cancelled' : 'failed', text).then(() => this.markDirty(true));
        }
        this.markDirty(true);
        return true;
      }
      default:
        return false;
    }
  }

  views(): TransferView[] {
    if (!this.dirty) return this.viewsCache;
    this.dirty = false;
    const now = this.now();
    this.viewsCache = this.order.map((id) => this.toView(id, this.entries.get(id)!, now));
    return this.viewsCache;
  }

  /** Number of transfers still in progress (used to warn before closing the page). */
  get activeCount(): number {
    let n = 0;
    for (const e of this.entries.values()) {
      const s = e.out?.state ?? e.inc?.state;
      if (s && !TERMINAL_STATES.includes(s) && s !== 'offered') n++;
    }
    return n;
  }

  // ---------------------------------------------------------------------------

  private onOffer(msg: Extract<ControlMessage, { t: 'file-offer' }>): void {
    const link = this.link;
    if (!link) return;
    let pending = 0;
    for (const e of this.entries.values()) if (e.inc?.state === 'offered') pending++;
    // A connected peer cannot grow our state without bound by flooding offers.
    if (pending >= MAX_PENDING_OFFERS || this.entries.has(msg.id) || this.streamsIn.has(msg.stream)) {
      link.sendControl({ t: 'file-reject', id: msg.id, reason: 'invalid' });
      return;
    }
    const name = sanitizeFilename(msg.name);
    const mime = sanitizeMimeType(msg.mime);
    const inc = new IncomingTransfer(
      msg.id, msg.stream, name, msg.size, mime, msg.chunkSize, msg.blockSize,
      this.tuning.maxAssemblies,
      {
        ack: (blocks) => this.link?.sendControl({ t: 'file-ack', id: msg.id, blocks }),
        nack: (block, reason) => this.link?.sendControl({ t: 'file-nack', id: msg.id, block, reason }),
        fail: (err) => this.failIncoming(inc, err),
        progress: () => this.markDirty(false),
      },
      this.now(),
    );
    this.addEntry(msg.id, { peer: link.peer, meter: new ProgressMeter(), inc });
    if (msg.size > this.tuning.maxFileSize) {
      link.sendControl({ t: 'file-reject', id: msg.id, reason: 'too-large' });
      void inc.abort('failed', 'File exceeds the size limit you accept');
    } else {
      this.streamsIn.set(msg.stream, inc);
      this.opts.onEvent?.({ type: 'incoming-offer', id: msg.id, name, size: msg.size, peer: link.peer });
    }
    this.markDirty(true);
  }

  private onBulkMessage = (event: MessageEvent): void => {
    if (!(event.data instanceof ArrayBuffer)) return; // only binary frames are valid here
    const frame = decodeFrame(event.data);
    if (!frame) return;
    const inc = this.streamsIn.get(frame.stream);
    if (!inc) return; // late frames of a cancelled or rejected transfer
    const now = this.now();
    if (frame.type === FRAME_CHUNK) inc.onChunk(frame.index, frame.payload, now);
    else inc.onBlockEnd(frame.index, frame.hash, now);
  };

  private async finishOutgoing(out: OutgoingTransfer): Promise<void> {
    if (out.state !== 'transferring') return;
    out.state = 'verifying';
    this.sender?.remove(out);
    this.markDirty(true);
    try {
      const digest = await out.digest();
      if ((out.state as string) !== 'verifying') return;
      if (!this.link?.sendControl({ t: 'file-end', id: out.id, digest })) {
        throw new TransferError('connection', 'Connection lost while finishing');
      }
    } catch (err) {
      this.failOutgoing(out, err, true);
    }
  }

  private async finishIncoming(inc: IncomingTransfer, digest: string): Promise<void> {
    this.markDirty(true);
    try {
      await inc.finish(digest, this.now);
      if (inc.state !== 'completed') return;
      this.streamsIn.delete(inc.stream);
      this.link?.sendControl({ t: 'file-done', id: inc.id });
      this.opts.onEvent?.({ type: 'completed', id: inc.id, direction: 'incoming', name: inc.name });
    } catch (err) {
      this.failIncoming(inc, err);
    }
    this.markDirty(true);
  }

  private failOutgoing(out: OutgoingTransfer, err: unknown, notifyPeer: boolean): void {
    if (TERMINAL_STATES.includes(out.state)) return;
    const message = err instanceof Error ? err.message : String(err);
    out.error = message;
    if (notifyPeer) this.link?.sendControl({ t: 'file-error', id: out.id, reason: message.slice(0, 200) });
    this.endOutgoing(out, 'failed');
    this.opts.onEvent?.({ type: 'failed', id: out.id, name: out.name, error: message });
  }

  private failIncoming(inc: IncomingTransfer, err: unknown): void {
    if (TERMINAL_STATES.includes(inc.state)) return;
    const message = err instanceof Error ? err.message : String(err);
    this.link?.sendControl({ t: 'file-error', id: inc.id, reason: message.slice(0, 200) });
    this.streamsIn.delete(inc.stream);
    void inc.abort('failed', message).then(() => this.markDirty(true));
    this.opts.onEvent?.({ type: 'failed', id: inc.id, name: inc.name, error: message });
    this.markDirty(true);
  }

  private endOutgoing(out: OutgoingTransfer, state: 'cancelled' | 'rejected' | 'failed'): void {
    out.state = state;
    out.finishedAt = this.now();
    this.sender?.remove(out);
    out.dispose();
    this.markDirty(true);
  }

  private checkWatchdogs(): void {
    const now = this.now();
    for (const e of this.entries.values()) {
      const out = e.out;
      if (out) {
        if (out.state === 'offered' && now - out.createdAt > this.tuning.offerTimeoutMs) {
          this.link?.sendControl({ t: 'file-cancel', id: out.id });
          out.error = 'The receiver did not respond';
          this.endOutgoing(out, 'cancelled');
        } else if (
          this.linkHealthy &&
          (out.state === 'transferring' || out.state === 'verifying') &&
          now - out.lastProgressAt > this.tuning.stallTimeoutMs
        ) {
          this.failOutgoing(out, new TransferError('stalled', 'Transfer stalled: no progress from the receiver'), true);
        }
      }
      const inc = e.inc;
      if (inc && this.linkHealthy && inc.state === 'transferring' && now - inc.lastProgressAt > this.tuning.stallTimeoutMs) {
        this.failIncoming(inc, new TransferError('stalled', 'Transfer stalled: no data from the sender'));
      }
    }
    this.markDirty(false);
  }

  private outgoing(id: string): OutgoingTransfer | undefined {
    return this.entries.get(id)?.out;
  }

  private incoming(id: string): IncomingTransfer | undefined {
    return this.entries.get(id)?.inc;
  }

  private addEntry(id: string, entry: Entry): void {
    this.entries.set(id, entry);
    this.order.unshift(id);
  }

  /** Schedules a throttled UI update; `immediate` for state changes the user should see now. */
  private markDirty(immediate: boolean): void {
    this.dirty = true;
    if (immediate) {
      if (this.flushTimer) clearTimeout(this.flushTimer);
      this.flushTimer = null;
      this.opts.onChange();
      return;
    }
    this.flushTimer ??= setTimeout(() => {
      this.flushTimer = null;
      this.opts.onChange();
    }, this.tuning.progressIntervalMs);
  }

  private toView(id: string, e: Entry, now: number): TransferView {
    const t = (e.out ?? e.inc)!;
    const done = e.out ? e.out.ackedBytes : e.inc!.verifiedBytes;
    const active = t.state === 'transferring' || t.state === 'verifying';
    if (active) e.meter.sample(done, now);
    const speed = active ? e.meter.speed : 0;
    const remaining = t.size - done;
    let speedFinal = speed;
    if (t.state === 'completed' && t.startedAt && t.finishedAt && t.finishedAt > t.startedAt) {
      speedFinal = (t.size / (t.finishedAt - t.startedAt)) * 1000; // average for history
    }
    return {
      id,
      direction: e.out ? 'outgoing' : 'incoming',
      peer: e.peer,
      name: t.name,
      size: t.size,
      mime: t.mime,
      state: t.state,
      bytesDone: done,
      speed: speedFinal,
      etaSeconds: active && speed > 0 ? remaining / speed : null,
      createdAt: t.createdAt,
      startedAt: t.startedAt,
      finishedAt: t.finishedAt,
      error: t.error,
      sink: e.inc?.sink?.kind ?? null,
      canSave: !!e.inc && e.inc.state === 'completed' && !!e.inc.result,
      retries: t.retries,
    };
  }
}
