import { memo } from 'react';
import { formatBytes, formatDuration, formatSpeed } from '../lib/format';
import type { TransferView } from '../transfer/types';
import { useManager } from '../hooks/useAppState';
import { AlertIcon, ArrowDownIcon, ArrowUpIcon, CheckIcon, SaveIcon, Spinner, TrashIcon, XIcon } from './icons';

const STATE_TEXT: Record<TransferView['state'], string> = {
  offered: 'Waiting',
  preparing: 'Preparing',
  transferring: 'Transferring',
  verifying: 'Verifying',
  completed: 'Completed',
  rejected: 'Declined',
  cancelled: 'Cancelled',
  failed: 'Failed',
};

function extension(name: string): string {
  const dot = name.lastIndexOf('.');
  const ext = dot > 0 ? name.slice(dot + 1) : '';
  return ext && ext.length <= 4 ? ext.toUpperCase() : 'FILE';
}

function kindClass(mime: string): string {
  const top = mime.split('/')[0];
  if (['image', 'video', 'audio', 'text'].includes(top)) return `kind-${top}`;
  if (mime === 'application/pdf') return 'kind-pdf';
  if (/zip|tar|rar|7z|compressed|gzip/.test(mime)) return 'kind-archive';
  return 'kind-other';
}

interface Props {
  t: TransferView;
  diskSupported: boolean;
}

/** One transfer row. Memoized: unchanged rows skip re-rendering on progress ticks. */
export const TransferItem = memo(function TransferItem({ t, diskSupported }: Props) {
  const manager = useManager();
  const incoming = t.direction === 'incoming';
  const active = t.state === 'transferring' || t.state === 'verifying';
  const pct = t.size > 0 ? Math.min(100, (t.bytesDone / t.size) * 100) : t.state === 'completed' ? 100 : 0;
  const terminal = ['completed', 'rejected', 'cancelled', 'failed'].includes(t.state);
  const duration = t.startedAt && t.finishedAt ? (t.finishedAt - t.startedAt) / 1000 : null;

  return (
    <li className={`transfer state-${t.state}`} data-testid="transfer" data-state={t.state} data-direction={t.direction} data-name={t.name}>
      <div className={`file-badge ${kindClass(t.mime)}`} aria-hidden="true">{extension(t.name)}</div>
      <div className="transfer-main">
        <div className="transfer-title">
          <span className="transfer-name" title={t.name}>{t.name}</span>
          <span className={`chip chip-${t.state}`}>
            {active && <Spinner size={10} />}
            {t.state === 'completed' && <CheckIcon size={12} />}
            {t.state === 'failed' && <AlertIcon size={12} />}
            {STATE_TEXT[t.state]}
          </span>
        </div>
        <div className="transfer-meta">
          {incoming ? <ArrowDownIcon size={13} /> : <ArrowUpIcon size={13} />}
          <span>{incoming ? 'from' : 'to'} <span className="mono">{t.peer}</span></span>
          <span>·</span>
          <span>{formatBytes(t.size)}</span>
          {t.state === 'completed' && duration !== null && (
            <><span>·</span><span>{formatDuration(duration)} ({formatSpeed(t.speed)})</span></>
          )}
          {t.state === 'completed' && t.sink === 'disk' && (<><span>·</span><span>saved to disk</span></>)}
          {t.retries > 0 && (<><span>·</span><span title="Blocks that failed verification and were re-sent">{t.retries} block(s) re-sent</span></>)}
        </div>

        {(active || (t.state === 'completed' && t.size > 0)) && (
          <div className="progress" role="progressbar" aria-valuenow={Math.round(pct)} aria-valuemin={0} aria-valuemax={100} aria-label={`${t.name} progress`}>
            <div className="progress-fill" style={{ width: `${pct}%` }} />
          </div>
        )}
        {active && (
          <div className="transfer-stats">
            <span>{formatBytes(t.bytesDone)} of {formatBytes(t.size)} ({pct.toFixed(0)}%)</span>
            <span>{t.state === 'verifying' ? 'verifying checksum…' : `${formatSpeed(t.speed)} · ${t.etaSeconds !== null ? `${formatDuration(t.etaSeconds)} left` : 'estimating…'}`}</span>
          </div>
        )}
        {t.state === 'offered' && !incoming && <p className="hint">Waiting for {t.peer} to accept…</p>}
        {t.state === 'preparing' && <p className="hint">Preparing storage…</p>}
        {t.error && t.state !== 'completed' && <p className="hint error-text">{t.error}</p>}
      </div>

      <div className="transfer-actions">
        {incoming && t.state === 'offered' && (
          <>
            <button className="btn btn-primary btn-sm" onClick={() => manager.acceptTransfer(t.id, 'auto')} data-testid="accept-file">
              Accept
            </button>
            {diskSupported && (
              <button className="btn btn-soft btn-sm" onClick={() => manager.acceptTransfer(t.id, 'disk')} title="Choose where to save; the file streams straight to disk">
                Save to…
              </button>
            )}
            <button className="btn btn-ghost btn-sm" onClick={() => manager.rejectTransfer(t.id)} data-testid="decline-file">
              Decline
            </button>
          </>
        )}
        {(active || t.state === 'preparing' || (!incoming && t.state === 'offered')) && (
          <button className="btn btn-ghost btn-sm" onClick={() => manager.cancelTransfer(t.id)} aria-label={`Cancel ${t.name}`} data-testid="cancel-file">
            <XIcon size={14} /> Cancel
          </button>
        )}
        {t.canSave && (
          <button className="btn btn-primary btn-sm" onClick={() => manager.saveTransfer(t.id)} data-testid="save-file">
            <SaveIcon size={14} /> Save
          </button>
        )}
        {terminal && (
          <button className="btn btn-icon" onClick={() => manager.removeTransfer(t.id)} aria-label={`Remove ${t.name} from the list`} title="Remove from list">
            <TrashIcon size={15} />
          </button>
        )}
      </div>
    </li>
  );
});
