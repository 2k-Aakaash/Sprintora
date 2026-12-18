/// <reference lib="webworker" />
/**
 * OPFS writer worker. Synchronous access handles (`createSyncAccessHandle`) exist only in
 * dedicated workers. They are the fastest OPFS write path and the most widely supported:
 * Chromium 102+, Firefox 111+, Safari 15.2+.
 *
 * Writes happen at explicit offsets, so retransmitted blocks can land out of order.
 * Older Safari returns promises from some handle methods, so every call is awaited.
 */

export type WorkerRequest =
  | { seq: number; op: 'probe'; key: string }
  | { seq: number; op: 'open'; key: string; dir: string[] }
  | { seq: number; op: 'write'; key: string; offset: number; data: ArrayBuffer }
  | { seq: number; op: 'close'; key: string }
  | { seq: number; op: 'abort'; key: string };

export type WorkerResponse = { seq: number; ok: true; size?: number } | { seq: number; ok: false; error: string };

interface SyncHandle {
  write(buffer: ArrayBufferView, options?: { at?: number }): number;
  truncate(size: number): void | Promise<void>;
  getSize(): number | Promise<number>;
  flush(): void | Promise<void>;
  close(): void | Promise<void>;
}

const open = new Map<string, { handle: SyncHandle; dir: FileSystemDirectoryHandle }>();

async function directory(path: string[]): Promise<FileSystemDirectoryHandle> {
  let dir = await navigator.storage.getDirectory();
  for (const part of path) dir = await dir.getDirectoryHandle(part, { create: true });
  return dir;
}

async function handle(req: WorkerRequest): Promise<WorkerResponse> {
  switch (req.op) {
    case 'probe': {
      const probeDir = `sprintora-probe-${req.key}`;
      const dir = await directory([probeDir]);
      const fh = await dir.getFileHandle('probe.bin', { create: true });
      const h = (await (fh as unknown as { createSyncAccessHandle(): Promise<SyncHandle> }).createSyncAccessHandle());
      h.write(new Uint8Array([1, 2, 3]), { at: 0 });
      await h.close();
      const root = await navigator.storage.getDirectory();
      await root.removeEntry(probeDir, { recursive: true });
      return { seq: req.seq, ok: true };
    }
    case 'open': {
      if (open.has(req.key)) throw new Error('File already open');
      const dir = await directory(req.dir);
      const fh = await dir.getFileHandle(req.key, { create: true });
      const h = await (fh as unknown as { createSyncAccessHandle(): Promise<SyncHandle> }).createSyncAccessHandle();
      await h.truncate(0);
      open.set(req.key, { handle: h, dir });
      return { seq: req.seq, ok: true };
    }
    case 'write': {
      const entry = open.get(req.key);
      if (!entry) throw new Error('File not open');
      const bytes = new Uint8Array(req.data);
      let written = 0;
      while (written < bytes.byteLength) {
        const n = entry.handle.write(bytes.subarray(written), { at: req.offset + written });
        if (n <= 0) throw new Error('Storage write returned no progress (disk full?)');
        written += n;
      }
      return { seq: req.seq, ok: true };
    }
    case 'close': {
      const entry = open.get(req.key);
      if (!entry) throw new Error('File not open');
      await entry.handle.flush();
      const size = await entry.handle.getSize();
      await entry.handle.close();
      open.delete(req.key);
      return { seq: req.seq, ok: true, size };
    }
    case 'abort': {
      const entry = open.get(req.key);
      if (entry) {
        open.delete(req.key);
        try {
          await entry.handle.close();
        } finally {
          await entry.dir.removeEntry(req.key).catch(() => {});
        }
      }
      return { seq: req.seq, ok: true };
    }
  }
}

self.onmessage = (event: MessageEvent<WorkerRequest>) => {
  const req = event.data;
  handle(req).then(
    (res) => self.postMessage(res),
    (err: unknown) => {
      const e = err as { name?: string; message?: string };
      self.postMessage({ seq: req.seq, ok: false, error: `${e?.name ?? 'Error'}: ${e?.message ?? String(err)}` });
    },
  );
};
