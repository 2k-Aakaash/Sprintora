import { useState, type FormEvent } from 'react';
import { useAppState, useManager } from '../hooks/useAppState';
import { normalizePeerId } from '../../shared/peerId';
import { PlugIcon, Spinner } from './icons';

function initialTarget(): string {
  // Invite links (?connect=<id>) pre-fill the field; connecting still needs a click.
  const param = new URLSearchParams(location.search).get('connect');
  return param && normalizePeerId(param) ? param : '';
}

export function ConnectCard() {
  const manager = useManager();
  const request = useAppState((s) => s.outgoingRequest);
  const online = useAppState((s) => s.signaling.status === 'online');
  const [value, setValue] = useState(initialTarget);
  const valid = normalizePeerId(value) !== null;

  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (valid) manager.connect(value);
  };

  if (request) {
    return (
      <section className="card connect" aria-live="polite">
        <h2 className="card-label">Connecting</h2>
        <div className="waiting">
          <Spinner size={18} />
          <p>
            Waiting for <strong className="mono">{request.peer}</strong> to accept…
          </p>
        </div>
        <button className="btn btn-ghost" onClick={() => manager.cancelRequest()}>
          Cancel request
        </button>
      </section>
    );
  }

  return (
    <section className="card connect" aria-labelledby="connect-title">
      <h2 id="connect-title" className="card-label">Connect to someone</h2>
      <form onSubmit={submit} className="connect-form">
        <label htmlFor="peer-input" className="visually-hidden">
          Their Sprintora ID
        </label>
        <input
          id="peer-input"
          className="input mono"
          placeholder="e.g. falcon-7k3m9q"
          value={value}
          onChange={(e) => setValue(e.target.value)}
          autoComplete="off"
          autoCapitalize="none"
          spellCheck={false}
          maxLength={200}
          data-testid="peer-input"
        />
        <button className="btn btn-primary" type="submit" disabled={!valid || !online} data-testid="connect-btn">
          <PlugIcon size={16} /> Connect
        </button>
      </form>
      {value && !valid && <p className="hint">IDs look like <span className="mono">word-xxxxxx</span>.</p>}
    </section>
  );
}
