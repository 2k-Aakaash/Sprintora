import { useEffect, useRef } from 'react';
import { useAppState, useManager } from '../hooks/useAppState';

/** Modal for incoming connection requests. Nothing is negotiated until the user accepts. */
export function IncomingRequestDialog() {
  const manager = useManager();
  const requests = useAppState((s) => s.incomingRequests);
  const acceptRef = useRef<HTMLButtonElement>(null);
  const first = requests[0];

  useEffect(() => {
    if (first) acceptRef.current?.focus();
  }, [first]);

  if (!first) return null;
  return (
    <div className="overlay" role="presentation">
      <div className="dialog" role="alertdialog" aria-modal="true" aria-labelledby="req-title" aria-describedby="req-desc">
        <h2 id="req-title">Incoming connection</h2>
        <p id="req-desc">
          <strong className="mono">{first.peer}</strong> wants to connect with you. After you accept, they can
          chat with you and offer files. You still choose which files to receive.
        </p>
        {requests.length > 1 && <p className="hint">{requests.length - 1} more request(s) waiting.</p>}
        <div className="row gap-sm end">
          <button className="btn btn-ghost" onClick={() => manager.respondToRequest(first.peer, false)} data-testid="decline-request">
            Decline
          </button>
          <button ref={acceptRef} className="btn btn-primary" onClick={() => manager.respondToRequest(first.peer, true)} data-testid="accept-request">
            Accept
          </button>
        </div>
      </div>
    </div>
  );
}
