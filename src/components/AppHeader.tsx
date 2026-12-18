import { useRef } from 'react';
import { Check, Mic, Monitor, MonitorUp, Moon, Sun, Video, type LucideIcon } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuLabel, DropdownMenuSeparator, DropdownMenuTrigger } from '@/components/ui/dropdown-menu';
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip';
import { useAppState } from '@/hooks/useAppState';
import { gsap, reducedMotion, useGSAP } from '@/lib/motion';
import { setTheme, useTheme, type ThemePreference } from '@/lib/theme';
import type { SignalingStatus } from '@/signaling/SignalingClient';
import { StatusDot, type Tone } from './common';

const STATUS: Record<SignalingStatus, { label: string; tone: Tone; pulse: boolean; detail: string }> = {
  connecting: { label: 'Connecting', tone: 'pending', pulse: true, detail: 'Contacting the signaling server…' },
  online: { label: 'Online', tone: 'online', pulse: false, detail: 'Connected to the signaling server. It only introduces peers; files and chat go peer-to-peer.' },
  reconnecting: { label: 'Reconnecting', tone: 'pending', pulse: true, detail: 'Lost the signaling server. Retrying automatically; open sessions keep working.' },
  error: { label: 'Server unavailable', tone: 'offline', pulse: false, detail: 'The signaling server cannot be reached. Retrying automatically.' },
};

function ServerStatus() {
  const signaling = useAppState((s) => s.signaling);
  const info = STATUS[signaling.status];
  const ref = useRef<HTMLDivElement>(null);

  // A short fade marks each change of server state; nothing runs while the state is steady.
  useGSAP(
    () => {
      if (!reducedMotion()) gsap.fromTo(ref.current, { opacity: 0.35 }, { opacity: 1, duration: 0.35, ease: 'power1.out' });
    },
    { dependencies: [signaling.status], scope: ref },
  );

  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <div
          ref={ref}
          role="status"
          tabIndex={0}
          data-status={signaling.status}
          className="flex h-8 items-center gap-2 rounded-md border bg-card px-2.5 text-xs font-medium outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50"
        >
          <StatusDot tone={info.tone} pulse={info.pulse} />
          <span>
            <span className="sr-only">Signaling server: </span>
            {info.label}
          </span>
        </div>
      </TooltipTrigger>
      <TooltipContent className="max-w-64">{signaling.error ?? info.detail}</TooltipContent>
    </Tooltip>
  );
}

const THEMES: Array<{ value: ThemePreference; label: string; icon: LucideIcon }> = [
  { value: 'dark', label: 'Dark', icon: Moon },
  { value: 'light', label: 'Light', icon: Sun },
  { value: 'system', label: 'System', icon: Monitor },
];

function ThemeMenu() {
  const { preference, resolved } = useTheme();
  const Current = resolved === 'light' ? Sun : Moon;
  return (
    <DropdownMenu>
      <Tooltip>
        <TooltipTrigger asChild>
          <DropdownMenuTrigger asChild>
            <Button variant="ghost" size="icon-sm" aria-label="Theme" className="text-muted-foreground">
              <Current />
            </Button>
          </DropdownMenuTrigger>
        </TooltipTrigger>
        <TooltipContent>Theme</TooltipContent>
      </Tooltip>
      <DropdownMenuContent align="end" className="w-36">
        <DropdownMenuLabel className="text-xs text-muted-foreground">Theme</DropdownMenuLabel>
        <DropdownMenuSeparator />
        {THEMES.map(({ value, label, icon: Icon }) => (
          <DropdownMenuItem key={value} onSelect={() => setTheme(value)}>
            <Icon />
            {label}
            {preference === value && <Check className="ml-auto text-foreground" />}
          </DropdownMenuItem>
        ))}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

/** Always-visible notice while this tab holds the microphone, camera or a screen capture. */
function MediaInUse() {
  const local = useAppState((s) => s.media.local);
  const items = [local.mic && { icon: Mic, label: local.micMuted ? 'microphone (muted)' : 'microphone' }, local.cam && { icon: Video, label: 'camera' }, local.screen && { icon: MonitorUp, label: 'screen' }].filter(
    Boolean,
  ) as Array<{ icon: LucideIcon; label: string }>;
  if (items.length === 0) return null;
  const text = `Using your ${items.map((i) => i.label).join(', ')}`;
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <div role="status" tabIndex={0} data-testid="media-in-use" className="flex h-8 items-center gap-1.5 rounded-md border border-destructive/40 bg-destructive/10 px-2 text-destructive">
          <span className="size-2 animate-pulse rounded-full bg-destructive" aria-hidden="true" />
          {items.map(({ icon: Icon, label }) => (
            <Icon key={label} className="size-3.5" aria-hidden="true" />
          ))}
          <span className="sr-only">{text}</span>
        </div>
      </TooltipTrigger>
      <TooltipContent>{text}</TooltipContent>
    </Tooltip>
  );
}

export function AppHeader() {
  return (
    <header data-animate="header" className="sticky top-0 z-30 flex h-14 shrink-0 items-center gap-3 border-b bg-background/85 px-4 backdrop-blur-md lg:px-5">
      <div className="flex min-w-0 items-center gap-2.5">
        <img src="/favicon.png" alt="" width={24} height={24} className="size-6 shrink-0 rounded-[5px]" />
        <span className="text-[15px] font-semibold tracking-tight">Sprintora</span>
        <span className="hidden h-4 w-px bg-border md:block" aria-hidden="true" />
        <span className="hidden truncate text-[13px] text-muted-foreground md:block">Work faster than your Wi‑Fi buffering</span>
      </div>
      <div className="ml-auto flex items-center gap-1.5">
        <MediaInUse />
        <ServerStatus />
        <ThemeMenu />
      </div>
    </header>
  );
}
