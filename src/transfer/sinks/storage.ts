import { randomId } from '../../lib/ids';
import { TransferError, type FileSink, type IncomingFileMeta, type ReceiveMode } from '../types';
import { DiskSink, supportsDirectDiskSave } from './DiskSink';
import { MemorySink } from './MemorySink';
import { OpfsSink, OpfsWorkerClient } from './OpfsSink';

const ROOT_DIR = 'sprintora-incoming';
const LOCK_PREFIX = 'sprintora-tab-';
/** Keep this much OPFS quota free when deciding whether a file fits. */
const QUOTA_HEADROOM = 64 * 1024 * 1024;

export interface StorageCapabilities {
  opfs: boolean;
  disk: boolean;
  memoryLimit: number;
}

/**
 * Chooses where incoming files go and cleans up after itself.
 *
 * Each tab writes under its own OPFS directory and holds a Web Lock named after it for as long
 * as the tab lives. At start-up, directories whose lock is not held belong to closed tabs:
 * they are abandoned transfers and are deleted. Directories of other open tabs are left alone.
 */
export class StorageService {
  readonly tabId = randomId(8);
  private client: OpfsWorkerClient | null = null;
  private caps: StorageCapabilities = { opfs: false, disk: false, memoryLimit: 0 };

  constructor(private readonly memoryLimit: number) {}

  get capabilities(): StorageCapabilities {
    return this.caps;
  }

  async init(): Promise<StorageCapabilities> {
    this.caps = { opfs: false, disk: supportsDirectDiskSave(), memoryLimit: this.memoryLimit };
    if (!isSecureContext || typeof navigator.storage?.getDirectory !== 'function' || typeof Worker === 'undefined') {
      return this.caps;
    }
    try {
      await this.holdTabLock();
      this.client = new OpfsWorkerClient();
      await this.client.call({ op: 'probe', key: this.tabId });
      this.caps = { ...this.caps, opfs: true };
      await this.cleanupAbandoned();
    } catch (err) {
      console.info('[sprintora] OPFS unavailable, using in-memory receiving:', (err as Error).message);
      this.client?.terminate();
      this.client = null;
    }
    return this.caps;
  }

  /** Sink factory for TransferManager. Calls the disk picker synchronously (user gesture). */
  createSink = (meta: IncomingFileMeta, mode: ReceiveMode): Promise<FileSink> => {
    if (mode === 'disk') {
      if (!this.caps.disk) return Promise.reject(new TransferError('no-storage', 'Saving directly to disk is not supported in this browser.'));
      return DiskSink.create(meta.name);
    }
    return this.createAutoSink(meta);
  };

  private async createAutoSink(meta: IncomingFileMeta): Promise<FileSink> {
    if (this.client && (await this.fitsInOpfs(meta.size))) {
      return OpfsSink.create(this.client, [ROOT_DIR, this.tabId], `${meta.id}.part`, meta.name, meta.mime);
    }
    if (meta.size <= this.memoryLimit) return new MemorySink(meta.mime);
    throw new TransferError(
      'no-storage',
      this.caps.disk
        ? 'Not enough browser storage for this file. Use “Save to disk” instead.'
        : 'Not enough browser storage for this file.',
    );
  }

  private async fitsInOpfs(size: number): Promise<boolean> {
    try {
      const { quota, usage } = await navigator.storage.estimate();
      if (quota === undefined || usage === undefined) return true;
      return quota - usage - QUOTA_HEADROOM >= size;
    } catch {
      return true;
    }
  }

  private async holdTabLock(): Promise<void> {
    if (!navigator.locks) return;
    await new Promise<void>((acquired) => {
      // The callback's promise never resolves, so the lock is held until the tab closes.
      void navigator.locks.request(LOCK_PREFIX + this.tabId, () => {
        acquired();
        return new Promise<never>(() => {});
      });
    });
  }

  private async cleanupAbandoned(): Promise<void> {
    if (!navigator.locks) return;
    const root = await navigator.storage.getDirectory();
    let base: FileSystemDirectoryHandle;
    try {
      base = await root.getDirectoryHandle(ROOT_DIR);
    } catch {
      return; // nothing stored yet
    }
    const held = new Set(((await navigator.locks.query()).held ?? []).map((l) => l.name));
    const names: string[] = [];
    // FileSystemDirectoryHandle is async-iterable; keys() is the typed entry point.
    for await (const name of (base as unknown as { keys(): AsyncIterable<string> }).keys()) names.push(name);
    for (const name of names) {
      if (name !== this.tabId && !held.has(LOCK_PREFIX + name)) {
        await base.removeEntry(name, { recursive: true }).catch(() => {});
      }
    }
  }

  /** Removes this tab's temporary data (page unload). Best effort. */
  async disposeTabData(): Promise<void> {
    try {
      const root = await navigator.storage.getDirectory();
      const base = await root.getDirectoryHandle(ROOT_DIR);
      await base.removeEntry(this.tabId, { recursive: true });
    } catch {
      /* nothing to remove, or already gone */
    }
  }
}
