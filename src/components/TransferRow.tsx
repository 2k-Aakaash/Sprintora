import { memo, useRef } from 'react';
import {
  ArrowDown,
  ArrowUp,
  Check,
  CircleAlert,
  Download,
  File,
  FileArchive,
  FileAudio,
  FileImage,
  FileText,
  FileVideo,
  HardDriveDownload,
  Loader2,
  Trash2,
  X,
  type LucideIcon,
} from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Progress } from '@/components/ui/progress';
import { useManager } from '@/hooks/useAppState';
import { formatBytes, formatDuration, formatSpeed } from '@/lib/format';
import { gsap, reducedMotion, useGSAP } from '@/lib/motion';
import { cn } from '@/lib/utils';
import type { TransferView } from '@/transfer/types';
import { IconAction } from './common';
import { TERMINAL } from './transferState';

function fileIcon(mime: string): LucideIcon {
  const top = mime.split('/')[0];
  if (top === 'image') return FileImage;
  if (top === 'video') return FileVideo;
  if (top === 'audio') return FileAudio;
  if (top === 'text' || mime === 'application/pdf') return FileText;
  if (/zip|tar|rar|7z|compressed|gzip/.test(mime)) return FileArchive;
  return File;
}

function statusOf(t: TransferView): { label: string; tone: 'muted' | 'active' | 'success' | 'error' } {
  const incoming = t.direction === 'incoming';
  switch (t.state) {
    case 'offered':
      return { label: incoming ? 'Waiting for you' : 'Waiting', tone: 'muted' };
    case 'preparing':
      return { label: 'Preparing', tone: 'active' };
    case 'transferring':
      return { label: incoming ? 'Receiving' : 'Sending', tone: 'active' };
    case 'verifying':
      return { label: 'Verifying', tone: 'active' };
    case 'completed':
      return { label: 'Completed', tone: 'success' };
    case 'rejected':
      return { label: 'Declined', tone: 'muted' };
    case 'cancelled':
      return { label: 'Cancelled', tone: 'muted' };
    case 'failed':
      return { label: 'Failed', tone: 'error' };
  }
}

interface Props {
  t: TransferView;
  diskSupported: boolean;
}

/**
 * One transfer. Memoized, so rows whose data did not change skip progress ticks. Animations
 * run on mount and on state changes only, never on progress updates; the progress bar itself
 * moves with a CSS transition.
 */
export const TransferRow = memo(function TransferRow({ t, diskSupported }: Props) {
  const manager = useManager();
  const ref = useRef<HTMLLIElement>(null);
  const lastState = useRef<TransferView['state'] | null>(null);
  const incoming = t.direction === 'incoming';
  const active = t.state === 'transferring' || t.state === 'verifying';
  const terminal = TERMINAL.includes(t.state);
  const pct = t.size > 0 ? Math.min(100, (t.bytesDone / t.size) * 100) : t.state === 'completed' ? 100 : 0;
  const duration = t.startedAt && t.finishedAt ? (t.finishedAt - t.startedAt) / 1000 : null;
  const status = statusOf(t);
  const Icon = fileIcon(t.mime);

  useGSAP(
    () => {
      const previous = lastState.current;
      lastState.current = t.state;
      if (reducedMotion()) return;
      // Finishing moves a row from "In progress" to "History", which mounts it afresh; a
      // recent finish time tells the two apart from rows that were already done.
      const justFinished = t.finishedAt !== null && Date.now() - t.finishedAt < 1500;
      if (previous === null && !justFinished) {
        gsap.fromTo(ref.current, { opacity: 0, y: 6 }, { opacity: 1, y: 0, duration: 0.3, ease: 'power2.out', clearProps: 'transform,opacity' });
      } else if (t.state === 'completed') {
        gsap.fromTo('[data-animate="status"]', { scale: 0.85 }, { scale: 1, duration: 0.5, ease: 'back.out(3)' });
      } else if (t.state === 'failed') {
        gsap.fromTo(ref.current, { x: -4 }, { x: 0, duration: 0.45, ease: 'elastic.out(1, 0.35)', clearProps: 'transform' });
      }
    },
    { dependencies: [t.state], scope: ref },
  );

  const remove = () => {
    if (reducedMotion() || !ref.current) return manager.removeTransfer(t.id);
    gsap.to(ref.current, { opacity: 0, x: 8, duration: 0.18, ease: 'power1.in', onComplete: () => manager.removeTransfer(t.id) });
  };

  return (
    <li
      ref={ref}
      data-testid="transfer"
      data-state={t.state}
      data-direction={t.direction}
      data-name={t.name}
      className={cn(
        'group/row flex gap-3 rounded-lg border bg-card px-3 py-3 transition-colors',
        t.state === 'failed' && 'border-destructive/30',
        terminal && t.state !== 'failed' && 'bg-transparent',
      )}
    >
      <span
        aria-hidden="true"
        className={cn(
          'mt-0.5 grid size-9 shrink-0 place-items-center rounded-md border bg-elevated text-muted-foreground',
          t.state === 'completed' && 'border-success/25 text-success',
        )}
      >
        <Icon className="size-[18px]" />
      </span>

      <div className="flex min-w-0 flex-1 flex-col gap-1.5">
        <div className="flex min-w-0 items-start justify-between gap-3">
          <div className="min-w-0">
            <p className="truncate text-sm font-medium" title={t.name}>
              {t.name}
            </p>
            <p className="flex flex-wrap items-center gap-x-1.5 text-xs text-muted-foreground">
              {incoming ? <ArrowDown className="size-3" aria-hidden="true" /> : <ArrowUp className="size-3" aria-hidden="true" />}
              <span>
                {incoming ? 'from' : 'to'} <span className="font-mono">{t.peer}</span>
              </span>
              <span aria-hidden="true">·</span>
              <span className="tabular">{formatBytes(t.size)}</span>
              {t.state === 'completed' && duration !== null && (
                <>
                  <span aria-hidden="true">·</span>
                  <span className="tabular">
                    {formatDuration(duration)} ({formatSpeed(t.speed)})
                  </span>
                </>
              )}
              {t.state === 'completed' && t.sink === 'disk' && (
                <>
                  <span aria-hidden="true">·</span>
                  <span>saved to disk</span>
                </>
              )}
              {t.retries > 0 && (
                <>
                  <span aria-hidden="true">·</span>
                  <span title="Blocks that failed verification and were re-sent">{t.retries} block(s) re-sent</span>
                </>
              )}
            </p>
          </div>
          <span
            data-animate="status"
            className={cn(
              'inline-flex shrink-0 items-center gap-1 text-xs font-medium',
              status.tone === 'muted' && 'text-muted-foreground',
              status.tone === 'active' && 'text-primary',
              status.tone === 'success' && 'text-success',
              status.tone === 'error' && 'text-destructive',
            )}
          >
            {(active || t.state === 'preparing') && <Loader2 className="size-3 animate-spin" />}
            {t.state === 'completed' && <Check className="size-3.5" strokeWidth={2.5} />}
            {t.state === 'failed' && <CircleAlert className="size-3.5" />}
            {status.label}
          </span>
        </div>

        {(active || (t.state === 'completed' && t.size > 0)) && (
          <Progress
            value={pct}
            aria-label={`${t.name} progress`}
            indicatorClassName={t.state === 'completed' ? 'bg-progress-complete' : undefined}
          />
        )}
        {active && (
          <div className="flex flex-wrap justify-between gap-x-3 text-xs text-muted-foreground tabular">
            <span>
              {formatBytes(t.bytesDone)} of {formatBytes(t.size)} · {pct.toFixed(0)}%
            </span>
            <span>
              {t.state === 'verifying'
                ? 'Verifying checksum…'
                : `${formatSpeed(t.speed)} · ${t.etaSeconds !== null ? `${formatDuration(t.etaSeconds)} left` : 'estimating…'}`}
            </span>
          </div>
        )}
        {t.state === 'offered' && !incoming && <p className="text-xs text-muted-foreground">Waiting for {t.peer} to accept…</p>}
        {t.state === 'preparing' && <p className="text-xs text-muted-foreground">Preparing storage…</p>}
        {t.error && t.state !== 'completed' && <p className="error-text text-xs text-destructive">{t.error}</p>}

        {t.state === 'offered' || t.state === 'preparing' || active || t.canSave || terminal ? (
          <div className="flex flex-wrap items-center gap-1.5 pt-0.5">
            {incoming && t.state === 'offered' && (
              <>
                <Button size="xs" onClick={() => manager.acceptTransfer(t.id, 'auto')} data-testid="accept-file">
                  Accept
                </Button>
                {diskSupported && (
                  <Button size="xs" variant="outline" onClick={() => manager.acceptTransfer(t.id, 'disk')} title="Choose where to save; the file streams straight to disk">
                    <HardDriveDownload />
                    Save to…
                  </Button>
                )}
                <Button size="xs" variant="ghost" className="text-muted-foreground" onClick={() => manager.rejectTransfer(t.id)} data-testid="decline-file">
                  Decline
                </Button>
              </>
            )}
            {(active || t.state === 'preparing' || (!incoming && t.state === 'offered')) && (
              <Button size="xs" variant="ghost" className="text-muted-foreground" onClick={() => manager.cancelTransfer(t.id)} aria-label={`Cancel ${t.name}`} data-testid="cancel-file">
                <X />
                Cancel
              </Button>
            )}
            {t.canSave && (
              <Button size="xs" onClick={() => manager.saveTransfer(t.id)} data-testid="save-file">
                <Download />
                Save
              </Button>
            )}
            {terminal && (
              <IconAction label={`Remove ${t.name} from the list`} icon={Trash2} size="icon-xs" className="ml-auto opacity-70 hover:opacity-100" onClick={remove} />
            )}
          </div>
        ) : null}
      </div>
    </li>
  );
});
