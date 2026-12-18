import { useRef, useState, type FormEvent } from 'react';
import { ArrowRight, Loader2 } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { useAppState, useManager } from '@/hooks/useAppState';
import { gsap, reducedMotion, useGSAP } from '@/lib/motion';
import { normalizePeerId } from '../../shared/peerId';
import { SectionLabel } from './common';
import { ScanQrDialog } from './qr/ScanQrDialog';

function initialTarget(): string {
  // Invite links (?connect=<id>) pre-fill the field; connecting still needs a click.
  const param = new URLSearchParams(location.search).get('connect');
  return param && normalizePeerId(param) ? param : '';
}

export function ConnectSection() {
  const manager = useManager();
  const request = useAppState((s) => s.outgoingRequest);
  const online = useAppState((s) => s.signaling.status === 'online');
  const myId = useAppState((s) => s.signaling.peerId);
  const [value, setValue] = useState(initialTarget);
  const [touched, setTouched] = useState(false);
  const [fromQr, setFromQr] = useState(false);
  const ref = useRef<HTMLElement>(null);
  const connectBtn = useRef<HTMLButtonElement>(null);

  // A scan only fills the field. Connecting still takes a press of Connect.
  const onScanned = (peerId: string) => {
    setValue(peerId);
    setTouched(true);
    setFromQr(true);
  };
  const valid = normalizePeerId(value) !== null;
  const showInvalid = value.trim() !== '' && !valid && touched;

  // Cross-fade between the form and the "waiting for an answer" state.
  useGSAP(
    () => {
      if (!reducedMotion()) gsap.fromTo('[data-animate="connect-body"]', { opacity: 0, y: 4 }, { opacity: 1, y: 0, duration: 0.25, ease: 'power2.out', clearProps: 'transform,opacity' });
    },
    { dependencies: [request !== null], scope: ref },
  );

  const submit = (e: FormEvent) => {
    e.preventDefault();
    setTouched(true);
    if (valid && online) manager.connect(value);
  };

  return (
    <section ref={ref} aria-labelledby="connect-title" className="flex flex-col gap-3">
      <SectionLabel id="connect-title">{request ? 'Connecting' : 'Connect to someone'}</SectionLabel>

      {request ? (
        <div data-animate="connect-body" aria-live="polite" className="flex flex-col gap-3">
          <div className="flex items-center gap-3 rounded-lg border bg-elevated px-3 py-2.5">
            <Loader2 className="size-4 shrink-0 animate-spin text-primary" />
            <p className="min-w-0 text-[13px] text-muted-foreground">
              Waiting for <strong className="font-mono font-medium text-foreground">{request.peer}</strong> to accept…
            </p>
          </div>
          <Button variant="ghost" size="sm" className="self-start text-muted-foreground" onClick={() => manager.cancelRequest()}>
            Cancel request
          </Button>
        </div>
      ) : (
        <form data-animate="connect-body" onSubmit={submit} noValidate className="flex flex-col gap-2">
          <label htmlFor="peer-input" className="sr-only">
            Their Sprintora ID
          </label>
          <div className="flex gap-2">
            <Input
              id="peer-input"
              data-testid="peer-input"
              className="h-9 min-w-0 flex-1 font-mono text-sm"
              placeholder="falcon-7k3m9q"
              value={value}
              onChange={(e) => {
                setValue(e.target.value);
                setFromQr(false);
              }}
              onBlur={() => setTouched(true)}
              aria-invalid={showInvalid || undefined}
              aria-describedby="peer-hint"
              autoComplete="off"
              autoCapitalize="none"
              spellCheck={false}
              enterKeyHint="go"
              maxLength={200}
            />
            <ScanQrDialog myId={myId} onResult={onScanned} focusAfter={connectBtn} />
            <Button ref={connectBtn} type="submit" data-testid="connect-btn" disabled={!valid || !online} className="h-9">
              Connect
              <ArrowRight />
            </Button>
          </div>
          <p id="peer-hint" className={showInvalid ? 'text-[13px] text-destructive' : 'text-[13px] text-muted-foreground'}>
            {showInvalid ? (
              <>
                That doesn’t look like an ID. IDs look like <span className="font-mono">word-xxxxxx</span>.
              </>
            ) : fromQr && valid ? (
              <span data-testid="scan-filled">Scanned from a QR code. Press Connect to send the request.</span>
            ) : !online ? (
              'Waiting for the server before you can connect.'
            ) : (
              'Paste their ID or invite link, then press Enter.'
            )}
          </p>
        </form>
      )}
    </section>
  );
}
