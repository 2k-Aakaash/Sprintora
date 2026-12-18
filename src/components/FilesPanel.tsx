import { useEffect, useRef, useState, type DragEvent } from 'react';
import { useAppState, useManager } from '../hooks/useAppState';
import { formatBytes } from '../lib/format';
import { TransferItem } from './TransferItem';
import { UploadIcon } from './icons';

export function FilesPanel() {
  const manager = useManager();
  const transfers = useAppState((s) => s.transfers);
  const connected = useAppState((s) => s.session?.phase === 'connected');
  const peer = useAppState((s) => s.session?.peer ?? null);
  const storage = useAppState((s) => s.storage);
  const inputRef = useRef<HTMLInputElement>(null);
  const [dragging, setDragging] = useState(false);
  const dragDepth = useRef(0);

  const send = (list: FileList | null) => {
    if (!list || list.length === 0) return;
    manager.sendFiles(Array.from(list));
  };

  // Accept drops anywhere in the window while connected.
  useEffect(() => {
    if (!connected) return;
    const hasFiles = (e: globalThis.DragEvent) => Array.from(e.dataTransfer?.types ?? []).includes('Files');
    const enter = (e: globalThis.DragEvent) => {
      if (!hasFiles(e)) return;
      e.preventDefault();
      dragDepth.current++;
      setDragging(true);
    };
    const over = (e: globalThis.DragEvent) => {
      if (hasFiles(e)) e.preventDefault();
    };
    const leave = () => {
      dragDepth.current = Math.max(0, dragDepth.current - 1);
      if (dragDepth.current === 0) setDragging(false);
    };
    const drop = (e: globalThis.DragEvent) => {
      if (!hasFiles(e)) return;
      e.preventDefault();
      dragDepth.current = 0;
      setDragging(false);
      send(e.dataTransfer?.files ?? null);
    };
    window.addEventListener('dragenter', enter);
    window.addEventListener('dragover', over);
    window.addEventListener('dragleave', leave);
    window.addEventListener('drop', drop);
    return () => {
      window.removeEventListener('dragenter', enter);
      window.removeEventListener('dragover', over);
      window.removeEventListener('dragleave', leave);
      window.removeEventListener('drop', drop);
      dragDepth.current = 0;
      setDragging(false);
    };
    // `send` only reads the stable manager; listeners are re-bound when connectivity changes.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [connected]);

  const pendingIncoming = transfers.filter((t) => t.direction === 'incoming' && t.state === 'offered');
  const activeCount = transfers.filter((t) => t.state === 'transferring' || t.state === 'verifying').length;

  return (
    <section className="panel files" aria-labelledby="files-title">
      <header className="panel-header">
        <h2 id="files-title">Files</h2>
        {activeCount > 0 && <span className="muted">{activeCount} active</span>}
      </header>

      <button
        type="button"
        className={`dropzone ${dragging ? 'dragging' : ''}`}
        disabled={!connected}
        onClick={() => inputRef.current?.click()}
        onDragOver={(e: DragEvent) => e.preventDefault()}
        data-testid="dropzone"
      >
        <UploadIcon size={28} />
        {connected ? (
          <>
            <strong>Drop files here or click to choose</strong>
            <span>Sent directly to <span className="mono">{peer}</span>. Any size, several at once.</span>
          </>
        ) : (
          <>
            <strong>Connect to someone to share files</strong>
            <span>Files travel peer-to-peer and are never uploaded to a server.</span>
          </>
        )}
      </button>
      <input
        ref={inputRef}
        type="file"
        multiple
        hidden
        onChange={(e) => {
          send(e.target.files);
          e.target.value = '';
        }}
        data-testid="file-input"
      />
      {!storage.opfs && storage.memoryLimit > 0 && (
        <p className="hint">
          Browser storage is unavailable (private window?). Received files are kept in memory, up to {formatBytes(storage.memoryLimit)}
          {storage.disk ? ', or use “Save to…” for bigger files' : ''}.
        </p>
      )}

      {pendingIncoming.length > 1 && (
        <div className="row between bulk-actions">
          <span>{pendingIncoming.length} files waiting for you</span>
          <button className="btn btn-primary btn-sm" onClick={() => pendingIncoming.forEach((t) => manager.acceptTransfer(t.id, 'auto'))}>
            Accept all
          </button>
        </div>
      )}

      {transfers.length === 0 ? (
        <p className="empty">No transfers yet in this session.</p>
      ) : (
        <ul className="transfer-list" aria-label="Transfers">
          {transfers.map((t) => (
            <TransferItem key={t.id} t={t} diskSupported={storage.disk} />
          ))}
        </ul>
      )}
    </section>
  );
}
