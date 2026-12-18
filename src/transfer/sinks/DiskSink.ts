import type { FileSink } from '../types';

interface WritableStream {
  write(params: { type: 'write'; position: number; data: Uint8Array }): Promise<void>;
  close(): Promise<void>;
  abort(): Promise<void>;
}

interface SaveHandle {
  createWritable(options?: { keepExistingData?: boolean }): Promise<WritableStream>;
  getFile(): Promise<File>;
  remove?: () => Promise<void>;
}

type SavePicker = (options: { suggestedName: string }) => Promise<SaveHandle>;

export function supportsDirectDiskSave(): boolean {
  return typeof window !== 'undefined' && typeof (window as unknown as { showSaveFilePicker?: unknown }).showSaveFilePicker === 'function';
}

/**
 * Streams straight into a file the user picked (File System Access API, Chromium desktop).
 * No size limit beyond free disk space, and nothing to download afterwards. Chromium writes to
 * a temporary ".crswap" file and swaps it in on close(), so an aborted transfer never leaves a
 * half-written file under the chosen name.
 */
export class DiskSink implements FileSink {
  readonly kind = 'disk' as const;
  private done = false;

  private constructor(
    private readonly handle: SaveHandle,
    private readonly writable: WritableStream,
  ) {}

  /** Must be called during a user gesture (the accept click), because it opens a dialog. */
  static async create(suggestedName: string): Promise<DiskSink> {
    const picker = (window as unknown as { showSaveFilePicker: SavePicker }).showSaveFilePicker;
    const handle = await picker({ suggestedName });
    const writable = await handle.createWritable({ keepExistingData: false });
    return new DiskSink(handle, writable);
  }

  async write(offset: number, data: Uint8Array): Promise<void> {
    await this.writable.write({ type: 'write', position: offset, data });
  }

  async finalize(expectedSize: number): Promise<null> {
    await this.writable.close();
    this.done = true;
    const size = (await this.handle.getFile()).size;
    if (size !== expectedSize) throw new Error(`Size mismatch: saved ${size} bytes, expected ${expectedSize}`);
    return null;
  }

  async abort(): Promise<void> {
    if (this.done) return;
    this.done = true;
    await this.writable.abort().catch(() => {});
    // The picker may have created an empty file at the chosen path; remove it where supported.
    await this.handle.remove?.().catch(() => {});
  }

  async release(): Promise<void> {
    // The file belongs to the user now; never delete it.
  }
}
