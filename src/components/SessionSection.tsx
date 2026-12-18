import { useRef } from 'react';
import { Check, ChevronRight, Globe, Loader2, Network, Radio, ShieldCheck } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { useAppState, useManager } from '@/hooks/useAppState';
import { gsap, reducedMotion, useGSAP } from '@/lib/motion';
import { cn } from '@/lib/utils';
import type { RouteInfo } from '@/rtc/stats';
import type { SessionView } from '@/session/SessionManager';
import { SectionLabel, StatusDot, type Tone } from './common';
import { SessionActions } from './call/SessionActions';

const PHASE: Record<SessionView['phase'], { label: string; tone: Tone }> = {
  negotiating: { label: 'Connecting', tone: 'pending' },
  connected: { label: 'Connected', tone: 'online' },
  reconnecting: { label: 'Reconnecting', tone: 'pending' },
  failed: { label: 'Failed', tone: 'offline' },
  closed: { label: 'Disconnected', tone: 'idle' },
};

const ROUTE: Record<RouteInfo['kind'], { icon: typeof Globe; title: string; detail: string }> = {
  'direct-lan': { icon: Network, title: 'Direct connection', detail: 'Peer-to-peer on a local or directly reachable network' },
  'direct-nat': { icon: Globe, title: 'Direct connection (NAT traversal)', detail: 'Peer-to-peer across networks, found with STUN' },
  relay: { icon: Radio, title: 'Relayed via TURN', detail: 'No direct path; encrypted data passes through the relay' },
};

type StepState = 'done' | 'active' | 'todo';

/** Real setup progress, read from the connection's diagnostics. */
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

export function SessionSection() {
  const manager = useManager();
  const session = useAppState((s) => s.session);
  const turnConfigured = useAppState((s) => s.turnConfigured);
  const forcedRelay = useAppState((s) => s.forcedRelay);
  const ref = useRef<HTMLElement>(null);
  const phase = session?.phase ?? null;

  // Animate phase changes only (never on stats refreshes). fromTo with explicit end values,
  // so a phase change that interrupts a running tween cannot leave the block half faded: a soft entrance, a brief
  // highlight when the connection is ready, and a small nudge when it fails.
  useGSAP(
    () => {
      if (!phase || reducedMotion()) return;
      gsap.fromTo('[data-animate="phase-body"]', { opacity: 0, y: 4 }, { opacity: 1, y: 0, duration: 0.3, ease: 'power2.out', clearProps: 'transform,opacity' });
      if (phase === 'connected') {
        gsap.fromTo('[data-animate="phase-badge"]', { scale: 0.92 }, { scale: 1, duration: 0.45, ease: 'back.out(3)' });
      } else if (phase === 'failed') {
        gsap.fromTo('[data-animate="phase-badge"]', { x: -3 }, { x: 0, duration: 0.4, ease: 'elastic.out(1, 0.35)' });
      }
    },
    { dependencies: [phase], scope: ref },
  );

  if (!session) return null;
  const ended = session.phase === 'failed' || session.phase === 'closed';
  const info = PHASE[session.phase];
  const route = session.route ? ROUTE[session.route.kind] : null;
  const d = session.diagnostics;
  const busy = session.phase === 'negotiating' || session.phase === 'reconnecting';

  return (
    <section ref={ref} aria-labelledby="session-title" data-testid="session-card" data-phase={session.phase} className="flex flex-col gap-3">
      <SectionLabel
        id="session-title"
        action={
          <span
            data-animate="phase-badge"
            className={cn(
              'inline-flex items-center gap-1.5 rounded-full border px-2 py-0.5 text-xs font-medium',
              info.tone === 'online' && 'border-success/30 bg-success/10 text-success',
              info.tone === 'pending' && 'border-warning/30 bg-warning/10 text-warning',
              info.tone === 'offline' && 'border-destructive/30 bg-destructive/10 text-destructive',
              info.tone === 'idle' && 'text-muted-foreground',
            )}
          >
            <StatusDot tone={info.tone} pulse={busy} />
            <span data-testid="session-phase">{info.label}</span>
          </span>
        }
      >
        Session
      </SectionLabel>

      <div data-animate="phase-body" className="flex flex-col gap-3">
        <p className="text-[13px] text-muted-foreground">
          with <strong className="font-mono font-medium text-foreground">{session.peer}</strong>
        </p>

        {session.phase === 'negotiating' && (
          <ol className="flex flex-col gap-2" aria-label="Connection progress">
            {steps(session).map((st) => (
              <li key={st.label} className={cn('flex items-center gap-2.5 text-[13px]', st.state === 'todo' ? 'text-subtle-foreground' : st.state === 'active' ? 'text-foreground' : 'text-muted-foreground')}>
                <span
                  className={cn(
                    'grid size-4 shrink-0 place-items-center rounded-full border',
                    st.state === 'done' && 'border-success/40 bg-success/15 text-success',
                    st.state === 'active' && 'border-primary/50 text-primary',
                  )}
                >
                  {st.state === 'done' ? <Check className="size-2.5" strokeWidth={3} /> : st.state === 'active' ? <Loader2 className="size-2.5 animate-spin" /> : null}
                </span>
                {st.label}
              </li>
            ))}
          </ol>
        )}

        {session.phase === 'reconnecting' && (
          <p className="rounded-lg border border-warning/30 bg-warning/10 px-3 py-2 text-[13px] leading-relaxed text-warning">
            The network path was interrupted. Recovering{d && d.restarts > 0 ? ` (attempt ${d.restarts})` : ''}; transfers resume automatically if it succeeds.
          </p>
        )}

        {(session.phase === 'connected' || session.phase === 'reconnecting') && route && session.route && (
          <div data-testid="route" data-route={session.route.kind} className="flex gap-3 rounded-lg border bg-elevated px-3 py-2.5">
            <route.icon className={cn('mt-0.5 size-4 shrink-0', session.route.kind === 'relay' ? 'text-warning' : 'text-success')} />
            <div className="flex min-w-0 flex-col gap-0.5">
              <strong className="text-[13px] font-medium">{route.title}</strong>
              <span className="text-xs leading-relaxed text-muted-foreground">
                {route.detail}
                {session.route.rttMs !== null && <span className="tabular"> · {session.route.rttMs} ms round trip</span>}
              </span>
            </div>
          </div>
        )}

        {session.phase === 'connected' && <SessionActions />}

        {session.phase === 'connected' && (
          <p className="flex items-center gap-2 text-xs text-muted-foreground">
            <ShieldCheck className="size-3.5 text-success" /> Chat and files are encrypted in transit (DTLS).
          </p>
        )}

        {ended && (
          <p data-testid="session-end-reason" className={cn('text-[13px] leading-relaxed', session.phase === 'failed' ? 'text-destructive' : 'text-muted-foreground')}>
            {session.endReason}
          </p>
        )}

        <div className="flex flex-wrap gap-2">
          {!ended && (
            <Button variant="outline" size="sm" onClick={() => manager.endSession()} data-testid="end-session">
              End session
            </Button>
          )}
          {ended && (
            <>
              <Button size="sm" onClick={() => manager.reconnect()}>
                Connect again
              </Button>
              <Button variant="ghost" size="sm" onClick={() => manager.dismissSession()}>
                Dismiss
              </Button>
            </>
          )}
        </div>

        {d && (
          <details className="group rounded-lg border bg-card text-xs">
            <summary className="flex cursor-pointer list-none items-center gap-1.5 px-3 py-2 text-muted-foreground select-none hover:text-foreground [&::-webkit-details-marker]:hidden">
              <ChevronRight className="size-3.5 transition-transform group-open:rotate-90" />
              Connection diagnostics
            </summary>
            <dl className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-1.5 border-t px-3 py-2.5 font-mono text-[11px]">
              <dt className="text-muted-foreground">ICE gathering</dt>
              <dd>{d.iceGathering}</dd>
              <dt className="text-muted-foreground">ICE state</dt>
              <dd>{d.iceConnection}</dd>
              <dt className="text-muted-foreground">Peer conn.</dt>
              <dd>{d.connection}</dd>
              <dt className="text-muted-foreground">Channels</dt>
              <dd>
                control {d.control} · bulk {d.bulk}
              </dd>
              <dt className="text-muted-foreground">ICE restarts</dt>
              <dd>{d.restarts}</dd>
              {session.route && (
                <>
                  <dt className="text-muted-foreground">Candidates</dt>
                  <dd>
                    {session.route.localType} ↔ {session.route.remoteType}
                    {session.route.protocol ? ` (${session.route.protocol})` : ''}
                  </dd>
                </>
              )}
              <dt className="text-muted-foreground">TURN relay</dt>
              <dd>
                {turnConfigured ? 'configured' : 'not configured'}
                {forcedRelay ? ' · forced' : ''}
              </dd>
            </dl>
          </details>
        )}
      </div>
    </section>
  );
}
