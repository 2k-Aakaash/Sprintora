import type { FileSink } from '../types';

/**
 * Fallback sink when browser storage (OPFS) is unavailable, for example in private windows.
 * Each verified block becomes its own Blob straight away, so the receive buffers can be
 * garbage-collected. Chromium may page large blob data to disk, but other browsers keep it
 * in memory, so the caller caps this sink's file size (VITE_MEMORY_RECEIVE_LIMIT_MB).
 */
export class MemorySink implements FileSink {
  readonly kind = 'memory' as const;
  private parts = new Map<number, Blob>();

  constructor(private readonly mime: string) {}

  async write(offset: number, data: Uint8Array): Promise<void> {
    this.parts.set(offset, new Blob([data]));
  }

  async finalize(expectedSize: number): Promise<Blob> {
    const offsets = [...this.parts.keys()].sort((a, b) => a - b);
    let position = 0;
    const ordered: Blob[] = [];
    for (const off of offsets) {
      if (off !== position) throw new Error(`Gap in received data at byte ${position}`);
      const part = this.parts.get(off)!;
      ordered.push(part);
      position += part.size;
    }
    if (position !== expectedSize) {
      throw new Error(`Size mismatch: received ${position} bytes, expected ${expectedSize}`);
    }
    this.parts.clear();
    return new Blob(ordered, { type: this.mime });
  }

  async abort(): Promise<void> {
    this.parts.clear();
  }

  async release(): Promise<void> {
    this.parts.clear();
  }
}
