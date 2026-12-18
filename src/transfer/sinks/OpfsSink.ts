import type { WorkerRequest, WorkerResponse } from '../workers/opfsWriter.worker';
import type { FileSink } from '../types';

type Pending = { resolve: (r: WorkerResponse & { ok: true }) => void; reject: (e: Error) => void };
type DistributiveOmit<T, K extends PropertyKey> = T extends unknown ? Omit<T, K> : never;

/** Promise-based RPC to the OPFS writer worker. One worker serves all transfers. */
export class OpfsWorkerClient {
  private readonly worker: Worker;
  private seq = 0;
  private readonly pending = new Map<number, Pending>();

  constructor() {
    this.worker = new Worker(new URL('../workers/opfsWriter.worker.ts', import.meta.url), { type: 'module' });
    this.worker.onmessage = (e: MessageEvent<WorkerResponse>) => {
      const p = this.pending.get(e.data.seq);
      if (!p) return;
      this.pending.delete(e.data.seq);
      if (e.data.ok) p.resolve(e.data);
      else p.reject(new Error(e.data.error));
    };
    this.worker.onerror = (e) => {
      const err = new Error(`Storage worker crashed: ${e.message}`);
      for (const p of this.pending.values()) p.reject(err);
      this.pending.clear();
    };
  }

  call(req: DistributiveOmit<WorkerRequest, 'seq'>, transfer: Transferable[] = []): Promise<WorkerResponse & { ok: true }> {
    const seq = ++this.seq;
    return new Promise((resolve, reject) => {
      this.pending.set(seq, { resolve, reject });
      this.worker.postMessage({ ...req, seq } as WorkerRequest, transfer);
    });
  }

  terminate(): void {
    this.worker.terminate();
  }
}

/**
 * Receives into the Origin Private File System through the writer worker. The finished file
 * is a disk-backed File: saving it streams from disk, never through a JS ArrayBuffer.
 */
export class OpfsSink implements FileSink {
  readonly kind = 'opfs' as const;
  private closed = false;
  private aborted = false;

  private constructor(
    private readonly client: OpfsWorkerClient,
    private readonly dirPath: string[],
    private readonly key: string,
    private readonly name: string,
    private readonly mime: string,
  ) {}

  static async create(
    client: OpfsWorkerClient,
    dirPath: string[],
    key: string,
    name: string,
    mime: string,
  ): Promise<OpfsSink> {
    await client.call({ op: 'open', key, dir: dirPath });
    return new OpfsSink(client, dirPath, key, name, mime);
  }

  async write(offset: number, data: Uint8Array): Promise<void> {
    if (this.closed || this.aborted) throw new Error('Storage already closed');
    // Transfer (not copy) the block to the worker when it owns its whole buffer.
    const owned = data.byteOffset === 0 && data.byteLength === data.buffer.byteLength;
    const buffer = owned ? (data.buffer as ArrayBuffer) : data.slice().buffer;
    await this.client.call({ op: 'write', key: this.key, offset, data: buffer }, [buffer]);
  }

  async finalize(expectedSize: number): Promise<Blob> {
    const res = await this.client.call({ op: 'close', key: this.key });
    this.closed = true;
    if (res.size !== expectedSize) {
      await this.release();
      throw new Error(`Size mismatch: stored ${res.size} bytes, expected ${expectedSize}`);
    }
    const dir = await this.directory();
    const file = await (await dir.getFileHandle(this.key)).getFile();
    // Re-wrap with the original name and type. This references the disk-backed file; no copy.
    return new File([file], this.name, { type: this.mime });
  }

  async abort(): Promise<void> {
    if (this.aborted) return;
    this.aborted = true;
    if (!this.closed) {
      await this.client.call({ op: 'abort', key: this.key });
    } else {
      await this.release();
    }
  }

  async release(): Promise<void> {
    try {
      const dir = await this.directory();
      await dir.removeEntry(this.key);
    } catch {
      // Already gone, or the directory was cleaned up with the tab.
    }
  }

  private async directory(): Promise<FileSystemDirectoryHandle> {
    let dir = await navigator.storage.getDirectory();
    for (const part of this.dirPath) dir = await dir.getDirectoryHandle(part);
    return dir;
  }
}
