import { useAppState } from '../hooks/useAppState';
import { Spinner } from './icons';

const LABEL = {
  connecting: 'Connecting to server',
  online: 'Server online',
  reconnecting: 'Reconnecting to server',
  error: 'Server unavailable',
} as const;

export function TopBar() {
  const signaling = useAppState((s) => s.signaling);
  const status = signaling.status;
  return (
    <header className="topbar">
      <div className="brand">
        <img src="/favicon.png" alt="" width={30} height={30} />
        <span className="brand-name">Sprintora</span>
        <span className="brand-tagline">Work faster than your Wi-Fi buffering</span>
      </div>
      <div
        className={`status-pill status-${status}`}
        role="status"
        title="The signaling server only introduces peers. Files and chat travel peer-to-peer."
      >
        {status === 'connecting' || status === 'reconnecting' ? <Spinner size={12} /> : <span className="dot" />}
        <span>{LABEL[status]}</span>
      </div>
      {signaling.error && <p className="topbar-error">{signaling.error}</p>}
    </header>
  );
}
