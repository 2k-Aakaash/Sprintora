import { useAppState, useManager } from '../hooks/useAppState';
import type { RouteInfo } from '../rtc/stats';
import type { SessionView } from '../session/SessionManager';
import { CheckIcon, GlobeIcon, LanIcon, RelayIcon, ShieldIcon, Spinner } from './icons';

const PHASE_LABEL: Record<SessionView['phase'], string> = {
  negotiating: 'Connecting',
  connected: 'Connected',
  reconnecting: 'Reconnecting',
  failed: 'Failed',
  closed: 'Disconnected',
};

function routeText(route: RouteInfo): { icon: JSX.Element; title: string; detail: string } {
  switch (route.kind) {
    case 'direct-lan':
      return { icon: <LanIcon size={16} />, title: 'Direct connection', detail: 'Peer-to-peer over a local or directly reachable network' };
    case 'direct-nat':
      return { icon: <GlobeIcon size={16} />, title: 'Direct connection (NAT traversal)', detail: 'Peer-to-peer across networks, found with STUN' };
    case 'relay':
      return { icon: <RelayIcon size={16} />, title: 'Relayed via TURN', detail: 'Direct path unavailable; encrypted data passes through the relay' };
  }
}

type StepState = 'done' | 'active' | 'todo';

/** Steps the user can see while a connection is being set up. */
function steps(s: SessionView): Array<{ label: string; state: StepState }> {
  const d = s.diagnostics;
  const ice = d?.iceConnection ?? 'new';
  const iceDone = ice === 'connected' || ice === 'completed';
  const channelsOpen = d?.control === 'open' && d?.bulk === 'open';
  const ready = s.phase === 'connected';
  return [
    { label: 'Peer accepted', state: 'done' },
    { label: d?.iceGathering === 'gathering' ? 'Finding network paths' : 'Checking network paths', state: iceDone ? 'done' : 'active' },
    { label: 'Encrypted channel (DTLS)', state: channelsOpen || ready ? 'done' : iceDone ? 'active' : 'todo' },
    { label: 'Ready', state: ready ? 'done' : channelsOpen ? 'active' : 'todo' },
  ];
}

export function SessionCard() {
  const manager = useManager();
  const session = useAppState((s) => s.session);
  const turnConfigured = useAppState((s) => s.turnConfigured);
  const forcedRelay = useAppState((s) => s.forcedRelay);
  if (!session) return null;

  const ended = session.phase === 'failed' || session.phase === 'closed';
  const route = session.route ? routeText(session.route) : null;
  const d = session.diagnostics;

  return (
    <section className={`card session phase-${session.phase}`} aria-labelledby="session-title" data-testid="session-card">
      <div className="row between">
        <h2 id="session-title" className="card-label">Session</h2>
        <span className={`badge badge-${session.phase}`} data-testid="session-phase">
          {(session.phase === 'negotiating' || session.phase === 'reconnecting') && <Spinner size={10} />}
          {PHASE_LABEL[session.phase]}
        </span>
      </div>
      <p className="session-peer">
        <span className="muted">with</span> <strong className="mono">{session.peer}</strong>
      </p>

      {session.phase === 'negotiating' && (
        <ol className="steps">
          {steps(session).map((st) => (
            <li key={st.label} className={`step step-${st.state}`}>
              <span className="step-mark">{st.state === 'done' ? <CheckIcon size={12} /> : st.state === 'active' ? <Spinner size={10} /> : null}</span>
              {st.label}
            </li>
          ))}
        </ol>
      )}

      {session.phase === 'reconnecting' && (
        <p className="hint warn-text">
          The network path was interrupted. Trying to recover{d && d.restarts > 0 ? ` (attempt ${d.restarts})` : ''}. Transfers resume
          automatically if it does.
        </p>
      )}

      {(session.phase === 'connected' || session.phase === 'reconnecting') && route && (
        <div className={`route route-${session.route!.kind}`} data-testid="route">
          {route.icon}
          <div>
            <strong>{route.title}</strong>
            <span>
              {route.detail}
              {session.route!.rttMs !== null && ` · ${session.route!.rttMs} ms round trip`}
            </span>
          </div>
        </div>
      )}

      {session.phase === 'connected' && (
        <p className="hint secure-note">
          <ShieldIcon size={14} /> Chat and files are encrypted in transit (DTLS).
        </p>
      )}

      {ended && <p className={`hint ${session.phase === 'failed' ? 'error-text' : ''}`} data-testid="session-end-reason">{session.endReason}</p>}

      <div className="row gap-sm">
        {!ended && (
          <button className="btn btn-ghost" onClick={() => manager.endSession()} data-testid="end-session">
            End session
          </button>
        )}
        {ended && (
          <>
            <button className="btn btn-primary" onClick={() => manager.reconnect()}>
              Connect again
            </button>
            <button className="btn btn-ghost" onClick={() => manager.dismissSession()}>
              Dismiss
            </button>
          </>
        )}
      </div>

      {d && (
        <details className="diagnostics">
          <summary>Connection diagnostics</summary>
          <dl>
            <dt>ICE gathering</dt><dd>{d.iceGathering}</dd>
            <dt>ICE connection</dt><dd>{d.iceConnection}</dd>
            <dt>Peer connection</dt><dd>{d.connection}</dd>
            <dt>Channels</dt><dd>control {d.control} · bulk {d.bulk}</dd>
            <dt>ICE restarts</dt><dd>{d.restarts}</dd>
            {session.route && (<><dt>Candidates</dt><dd>{session.route.localType} ↔ {session.route.remoteType}{session.route.protocol ? ` (${session.route.protocol})` : ''}</dd></>)}
            <dt>TURN relay</dt><dd>{turnConfigured ? 'configured' : 'not configured'}{forcedRelay ? ' · forced' : ''}</dd>
          </dl>
        </details>
      )}
    </section>
  );
}
