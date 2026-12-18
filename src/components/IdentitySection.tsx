import { useEffect, useRef, useState } from 'react';
import { Check, Copy, Link2, TriangleAlert } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Skeleton } from '@/components/ui/skeleton';
import { useAppState } from '@/hooks/useAppState';
import { inviteLink } from '@/lib/qr';
import { IconAction, SectionLabel } from './common';
import { InviteQrDialog } from './qr/InviteQrDialog';

type Copied = 'id' | 'link' | 'failed' | null;

async function copyText(text: string): Promise<boolean> {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    return false;
  }
}

export function IdentitySection() {
  const peerId = useAppState((s) => s.signaling.peerId);
  const status = useAppState((s) => s.signaling.status);
  const [copied, setCopied] = useState<Copied>(null);
  const timer = useRef<ReturnType<typeof setTimeout>>();
  useEffect(() => () => clearTimeout(timer.current), []);

  const copy = async (what: 'id' | 'link') => {
    if (!peerId) return;
    const text = what === 'id' ? peerId : inviteLink(peerId);
    setCopied((await copyText(text)) ? what : 'failed');
    clearTimeout(timer.current);
    timer.current = setTimeout(() => setCopied(null), 1800);
  };

  return (
    <section aria-labelledby="identity-title" className="flex flex-col gap-3">
      <SectionLabel id="identity-title">Your ID</SectionLabel>

      {peerId ? (
        <div className="flex items-center gap-1 rounded-lg border bg-elevated py-1.5 pr-1.5 pl-3">
          <p data-testid="my-id" className="min-w-0 flex-1 truncate font-mono text-[17px] font-medium tracking-tight select-all">
            {peerId}
          </p>
          <IconAction
            label={copied === 'id' ? 'Copied' : 'Copy ID'}
            icon={copied === 'id' ? Check : Copy}
            onClick={() => copy('id')}
            className={copied === 'id' ? 'text-success' : undefined}
          />
        </div>
      ) : status === 'error' ? (
        <div role="alert" className="flex items-start gap-2 rounded-lg border border-destructive/40 bg-destructive/10 px-3 py-2.5 text-[13px] text-destructive">
          <TriangleAlert className="mt-0.5 size-4 shrink-0" />
          <span>Couldn’t get an ID because the server is unreachable. Retrying automatically.</span>
        </div>
      ) : (
        <div aria-busy="true" aria-live="polite" className="flex h-[46px] items-center gap-3 rounded-lg border bg-elevated px-3">
          <Skeleton className="h-4 w-40" />
          <span className="sr-only">Getting an ID…</span>
        </div>
      )}

      <div className="flex gap-2">
        <Button variant="outline" size="sm" className="min-w-0 flex-1 justify-center" disabled={!peerId} onClick={() => copy('link')}>
          {copied === 'link' ? <Check className="text-success" /> : <Link2 />}
          {copied === 'link' ? 'Invite link copied' : 'Copy invite link'}
        </Button>
        <InviteQrDialog peerId={peerId} />
      </div>

      <p className="text-[13px] leading-relaxed text-muted-foreground" aria-live="polite">
        {copied === 'failed' ? (
          <span className="text-destructive">Copying is blocked here. Select the ID and copy it manually.</span>
        ) : (
          'Share your ID, the invite link or its QR code. Either fills your ID in for them; they can be on any network.'
        )}
      </p>
    </section>
  );
}
