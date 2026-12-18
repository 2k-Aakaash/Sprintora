import { useState } from 'react';
import { useAppState } from '../hooks/useAppState';
import { CheckIcon, CopyIcon, LinkIcon } from './icons';

async function copyText(text: string): Promise<boolean> {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    return false;
  }
}

export function IdentityCard() {
  const peerId = useAppState((s) => s.signaling.peerId);
  const [copied, setCopied] = useState<'id' | 'link' | 'failed' | null>(null);

  const copy = async (what: 'id' | 'link') => {
    if (!peerId) return;
    const text = what === 'id' ? peerId : `${location.origin}${location.pathname}?connect=${peerId}`;
    const ok = await copyText(text);
    setCopied(ok ? what : 'failed');
    setTimeout(() => setCopied(null), 1800);
  };

  return (
    <section className="card identity" aria-labelledby="identity-title">
      <h2 id="identity-title" className="card-label">Your ID</h2>
      {peerId ? (
        <p className="peer-id" data-testid="my-id">{peerId}</p>
      ) : (
        <p className="peer-id skeleton" aria-busy="true">getting an ID…</p>
      )}
      <div className="row gap-sm">
        <button className="btn btn-soft" onClick={() => copy('id')} disabled={!peerId}>
          {copied === 'id' ? <CheckIcon size={16} /> : <CopyIcon size={16} />}
          {copied === 'id' ? 'Copied' : 'Copy ID'}
        </button>
        <button className="btn btn-soft" onClick={() => copy('link')} disabled={!peerId}>
          {copied === 'link' ? <CheckIcon size={16} /> : <LinkIcon size={16} />}
          {copied === 'link' ? 'Copied' : 'Copy invite link'}
        </button>
      </div>
      {copied === 'failed' && <p className="hint error-text">Copying is blocked here. Select the ID and copy it manually.</p>}
      <p className="hint">Share this ID with the person you want to connect with. They can be on any network.</p>
    </section>
  );
}
