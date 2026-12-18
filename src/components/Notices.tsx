import { useAppState, useManager } from '../hooks/useAppState';
import { AlertIcon, CheckIcon, XIcon } from './icons';

export function Notices() {
  const manager = useManager();
  const notices = useAppState((s) => s.notices);
  return (
    <div className="notices" aria-live="polite" aria-relevant="additions">
      {notices.map((n) => (
        <div key={n.id} className={`notice notice-${n.kind}`} role={n.kind === 'error' ? 'alert' : 'status'}>
          {n.kind === 'success' ? <CheckIcon size={16} /> : <AlertIcon size={16} />}
          <p>{n.text}</p>
          <button className="btn btn-icon" onClick={() => manager.dismissNotice(n.id)} aria-label="Dismiss">
            <XIcon size={14} />
          </button>
        </div>
      ))}
    </div>
  );
}
