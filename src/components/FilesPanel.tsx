import { useEffect, useRef, useState } from 'react';
import { ArrowLeftRight, Info, Upload, Video } from 'lucide-react';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { useAppState, useManager } from '@/hooks/useAppState';
import { formatBytes } from '@/lib/format';
import { cn } from '@/lib/utils';
import type { TransferView } from '@/transfer/types';
import { EmptyState, PanelHeader } from './common';
import { TransferRow } from './TransferRow';
import { TERMINAL } from './transferState';

/** Window-wide file drag tracking, active only while a peer is connected. */
function useWindowFileDrop(enabled: boolean, onFiles: (files: FileList) => void): boolean {
  const [dragging, setDragging] = useState(false);
  const depth = useRef(0);
  const handler = useRef(onFiles);
  handler.current = onFiles;

  useEffect(() => {
    if (!enabled) return;
    const hasFiles = (e: DragEvent) => Array.from(e.dataTransfer?.types ?? []).includes('Files');
    const enter = (e: DragEvent) => {
      if (!hasFiles(e)) return;
      e.preventDefault();
      depth.current++;
      setDragging(true);
    };
    const over = (e: DragEvent) => {
      if (hasFiles(e)) e.preventDefault();
    };
    const leave = () => {
      depth.current = Math.max(0, depth.current - 1);
      if (depth.current === 0) setDragging(false);
    };
    const drop = (e: DragEvent) => {
      if (!hasFiles(e)) return;
      e.preventDefault();
      depth.current = 0;
      setDragging(false);
      if (e.dataTransfer?.files.length) handler.current(e.dataTransfer.files);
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
      depth.current = 0;
      setDragging(false);
    };
  }, [enabled]);

  return dragging;
}

function TransferGroup({ title, items, diskSupported }: { title: string; items: TransferView[]; diskSupported: boolean }) {
  if (items.length === 0) return null;
  return (
    <div className="flex flex-col gap-2">
      <h3 className="flex items-center gap-2 text-xs font-medium text-muted-foreground">
        {title}
        <span className="tabular text-subtle-foreground">{items.length}</span>
      </h3>
      <ul className="flex flex-col gap-2" aria-label={title}>
        {items.map((t) => (
          <TransferRow key={t.id} t={t} diskSupported={diskSupported} />
        ))}
      </ul>
    </div>
  );
}

export function FilesPanel({ className, onShowCall }: { className?: string; onShowCall?: () => void }) {
  const manager = useManager();
  const transfers = useAppState((s) => s.transfers);
  const connected = useAppState((s) => s.session?.phase === 'connected');
  const peer = useAppState((s) => s.session?.peer ?? null);
  const storage = useAppState((s) => s.storage);
  const inputRef = useRef<HTMLInputElement>(null);

  const send = (list: FileList | null) => {
    if (list && list.length > 0) manager.sendFiles(Array.from(list));
  };
  const dragging = useWindowFileDrop(connected, send);

  const inProgress = transfers.filter((t) => !TERMINAL.includes(t.state));
  const history = transfers.filter((t) => TERMINAL.includes(t.state));
  const pendingIncoming = inProgress.filter((t) => t.direction === 'incoming' && t.state === 'offered');
  const activeCount = transfers.filter((t) => t.state === 'transferring' || t.state === 'verifying').length;

  return (
    <section data-animate="column" aria-labelledby="files-title" className={cn('flex min-h-0 flex-col', className)}>
      <PanelHeader title="Files" id="files-title" className="max-lg:sr-only">
        {onShowCall && (
          <Button size="xs" variant="outline" onClick={onShowCall}>
            <Video /> Back to call
          </Button>
        )}
        {activeCount > 0 && (
          <Badge variant="secondary" className="tabular">
            {activeCount} active
          </Badge>
        )}
      </PanelHeader>

      <div data-lenis-prevent className="scroll-thin flex min-h-0 flex-1 flex-col gap-5 overflow-y-auto p-4 lg:p-5">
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

        {connected ? (
          <button
            type="button"
            data-testid="dropzone"
            data-dragging={dragging || undefined}
            onClick={() => inputRef.current?.click()}
            className={cn(
              'group flex w-full flex-col items-center gap-2 rounded-xl border border-dashed bg-card/60 px-6 py-8 text-center transition-[border-color,background-color,transform] duration-200',
              'hover:border-primary/50 hover:bg-primary/[0.04] focus-visible:border-ring focus-visible:ring-[3px] focus-visible:ring-ring/50 focus-visible:outline-none',
              dragging && 'scale-[1.01] border-primary bg-primary/[0.07]',
            )}
          >
            <span
              className={cn(
                'mb-1 grid size-10 place-items-center rounded-full border bg-elevated text-muted-foreground transition-colors duration-200 group-hover:text-primary',
                dragging && 'border-primary/50 text-primary',
              )}
            >
              <Upload className="size-[18px]" />
            </span>
            <span className="text-sm font-medium">{dragging ? 'Drop to send' : 'Drop files here, or browse'}</span>
            <span className="text-[13px] text-muted-foreground">
              Sent directly to <span className="font-mono text-foreground">{peer}</span>. Any size, several at once.
            </span>
          </button>
        ) : (
          <EmptyState icon={ArrowLeftRight} title="Connect to someone to share files" className="rounded-xl border border-dashed">
            Files go straight from your browser to theirs. They are never uploaded to a storage server.
          </EmptyState>
        )}

        {!storage.opfs && storage.memoryLimit > 0 && (
          <p className="flex gap-2 rounded-lg border border-warning/30 bg-warning/10 px-3 py-2 text-[13px] leading-relaxed text-warning">
            <Info className="mt-0.5 size-4 shrink-0" />
            <span>
              Browser storage is unavailable (private window?). Received files are kept in memory, up to {formatBytes(storage.memoryLimit)}
              {storage.disk ? '; use “Save to…” for bigger files' : ''}.
            </span>
          </p>
        )}

        {pendingIncoming.length > 1 && (
          <div className="flex items-center justify-between gap-3 rounded-lg border bg-elevated px-3 py-2 text-[13px]">
            <span>{pendingIncoming.length} files waiting for you</span>
            <Button size="xs" onClick={() => pendingIncoming.forEach((t) => manager.acceptTransfer(t.id, 'auto'))}>
              Accept all
            </Button>
          </div>
        )}

        {transfers.length === 0 ? (
          connected && <p className="py-4 text-center text-[13px] text-muted-foreground">No transfers yet in this session.</p>
        ) : (
          <div className="flex flex-col gap-5" aria-label="Transfers">
            <TransferGroup title="In progress" items={inProgress} diskSupported={storage.disk} />
            <TransferGroup title="History" items={history} diskSupported={storage.disk} />
          </div>
        )}
      </div>
    </section>
  );
}
