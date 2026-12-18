import { useEffect, useRef, useState, type PointerEvent as ReactPointerEvent } from 'react';
import {
  Activity,
  FolderUp,
  Loader2,
  Maximize,
  Mic,
  MicOff,
  Minimize,
  MonitorUp,
  MonitorX,
  PhoneOff,
  PictureInPicture2,
  Settings2,
  SwitchCamera,
  Video,
  VideoOff,
} from 'lucide-react';
import { Button } from '@/components/ui/button';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuLabel,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip';
import { useAppState, useManager } from '@/hooks/useAppState';
import { gsap, reducedMotion, useGSAP } from '@/lib/motion';
import { cn } from '@/lib/utils';
import type { CallView, MediaView } from '@/call/types';
import { StatusDot } from '../common';
import { formatClock, useElapsed } from '@/hooks/useElapsed';
import { StreamVideo } from './media';

function callLabel(call: CallView, sessionReconnecting: boolean): string {
  if (sessionReconnecting && (call.phase === 'connecting' || call.phase === 'active')) return 'Reconnecting…';
  switch (call.phase) {
    case 'preparing':
      return call.direction === 'outgoing' ? 'Waiting for your microphone permission…' : 'Starting your microphone…';
    case 'outgoing':
      return `Calling ${call.peer}…`;
    case 'incoming':
      return `${call.peer} is calling`;
    case 'connecting':
      return 'Connecting…';
    case 'active':
      return 'Connected';
    case 'ended':
      return call.reason;
    default:
      return '';
  }
}

function Avatar({ name, muted, size = 'lg' }: { name: string; muted?: boolean; size?: 'lg' | 'sm' }) {
  return (
    <div className="flex flex-col items-center gap-3">
      <div
        className={cn(
          'grid place-items-center rounded-full border border-white/10 bg-gradient-to-br from-primary/40 to-primary/10 font-semibold text-white uppercase',
          size === 'lg' ? 'size-24 text-3xl' : 'size-12 text-base',
        )}
        aria-hidden="true"
      >
        {name.slice(0, 1)}
      </div>
      {size === 'lg' && (
        <span className="flex items-center gap-1.5 font-mono text-sm text-white/80">
          {name}
          {muted && <MicOff className="size-3.5 text-destructive" aria-label="microphone off" />}
        </span>
      )}
    </div>
  );
}

function ControlButton({
  label,
  icon: Icon,
  active = true,
  danger = false,
  onClick,
  disabled,
  testId,
}: {
  label: string;
  icon: typeof Mic;
  active?: boolean;
  danger?: boolean;
  onClick: () => void;
  disabled?: boolean;
  testId?: string;
}) {
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <Button
          size="icon-lg"
          variant="ghost"
          aria-label={label}
          aria-pressed={danger ? undefined : !active}
          disabled={disabled}
          onClick={onClick}
          data-testid={testId}
          className={cn(
            'rounded-full text-white transition-colors',
            danger ? 'bg-destructive text-destructive-foreground hover:bg-destructive/90' : active ? 'bg-white/10 hover:bg-white/20' : 'bg-white text-black hover:bg-white/90',
          )}
        >
          <Icon />
        </Button>
      </TooltipTrigger>
      <TooltipContent>{label}</TooltipContent>
    </Tooltip>
  );
}

function DeviceMenu({ media }: { media: MediaView }) {
  const calls = useManager().calls;
  const d = media.devices;
  if (d.mics.length + d.cams.length + d.speakers.length === 0) return null;
  return (
    <DropdownMenu>
      <Tooltip>
        <TooltipTrigger asChild>
          <DropdownMenuTrigger asChild>
            <Button size="icon-lg" variant="ghost" aria-label="Devices" className="rounded-full bg-white/10 text-white hover:bg-white/20">
              <Settings2 />
            </Button>
          </DropdownMenuTrigger>
        </TooltipTrigger>
        <TooltipContent>Devices</TooltipContent>
      </Tooltip>
      <DropdownMenuContent align="center" side="top" className="w-64">
        {d.mics.length > 0 && (
          <>
            <DropdownMenuLabel className="text-xs text-muted-foreground">Microphone</DropdownMenuLabel>
            <DropdownMenuRadioGroup value={d.micId ?? ''} onValueChange={(v) => void calls.selectMicrophone(v)}>
              {d.mics.map((m) => (
                <DropdownMenuRadioItem key={m.id} value={m.id} className="truncate">
                  {m.label}
                </DropdownMenuRadioItem>
              ))}
            </DropdownMenuRadioGroup>
          </>
        )}
        {d.cams.length > 0 && (
          <>
            <DropdownMenuSeparator />
            <DropdownMenuLabel className="text-xs text-muted-foreground">Camera</DropdownMenuLabel>
            <DropdownMenuRadioGroup value={d.camId ?? ''} onValueChange={(v) => void calls.selectCamera(v)}>
              {d.cams.map((c) => (
                <DropdownMenuRadioItem key={c.id} value={c.id} className="truncate">
                  {c.label}
                </DropdownMenuRadioItem>
              ))}
            </DropdownMenuRadioGroup>
          </>
        )}
        {media.speakerSelectable && d.speakers.length > 0 && (
          <>
            <DropdownMenuSeparator />
            <DropdownMenuLabel className="text-xs text-muted-foreground">Speaker</DropdownMenuLabel>
            <DropdownMenuRadioGroup value={d.speakerId ?? 'default'} onValueChange={(v) => calls.selectSpeaker(v)}>
              {d.speakers.map((s) => (
                <DropdownMenuRadioItem key={s.id} value={s.id} className="truncate">
                  {s.label}
                </DropdownMenuRadioItem>
              ))}
            </DropdownMenuRadioGroup>
          </>
        )}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

type Corner = 'tl' | 'tr' | 'bl' | 'br';

/** Local camera preview that can be dragged and snaps to the nearest corner. */
function LocalPreview({ stream, cam, muted, label }: { stream: MediaStream | null; cam: boolean; muted: boolean; label: string }) {
  const ref = useRef<HTMLDivElement>(null);
  const [corner, setCorner] = useState<Corner>('br');
  const drag = useRef<{ x: number; y: number; px: number; py: number } | null>(null);

  const onDown = (e: ReactPointerEvent<HTMLDivElement>) => {
    const el = ref.current;
    if (!el) return;
    el.setPointerCapture(e.pointerId);
    drag.current = { x: e.clientX, y: e.clientY, px: 0, py: 0 };
  };
  const onMove = (e: ReactPointerEvent<HTMLDivElement>) => {
    const d = drag.current;
    if (!d || !ref.current) return;
    d.px = e.clientX - d.x;
    d.py = e.clientY - d.y;
    ref.current.style.transform = `translate(${d.px}px, ${d.py}px)`;
  };
  const onUp = () => {
    const el = ref.current;
    const d = drag.current;
    drag.current = null;
    if (!el || !d) return;
    const parent = el.parentElement!.getBoundingClientRect();
    const box = el.getBoundingClientRect();
    const cx = box.left + box.width / 2 - parent.left;
    const cy = box.top + box.height / 2 - parent.top;
    const next: Corner = `${cy < parent.height / 2 ? 't' : 'b'}${cx < parent.width / 2 ? 'l' : 'r'}` as Corner;
    // Snap: re-anchor to the new corner, then glide from where it was released.
    const before = el.getBoundingClientRect();
    setCorner(next);
    requestAnimationFrame(() => {
      el.style.transform = '';
      const after = el.getBoundingClientRect();
      if (reducedMotion()) return;
      gsap.fromTo(el, { x: before.left - after.left, y: before.top - after.top }, { x: 0, y: 0, duration: 0.35, ease: 'power3.out', clearProps: 'transform' });
    });
  };

  return (
    <div
      ref={ref}
      role="group"
      aria-label={label}
      onPointerDown={onDown}
      onPointerMove={onMove}
      onPointerUp={onUp}
      onPointerCancel={onUp}
      data-testid="local-preview"
      className={cn(
        'absolute z-10 aspect-video w-36 cursor-grab touch-none overflow-hidden rounded-lg border border-white/15 bg-neutral-900 shadow-elevated select-none active:cursor-grabbing sm:w-48',
        corner === 'tl' && 'top-3 left-3',
        corner === 'tr' && 'top-3 right-3',
        corner === 'bl' && 'bottom-20 left-3',
        corner === 'br' && 'right-3 bottom-20',
      )}
    >
      {cam && stream ? (
        <StreamVideo stream={stream} mirror label="Your camera" />
      ) : (
        <div className="grid h-full place-items-center">
          <Avatar name="you" size="sm" />
        </div>
      )}
      <span className="absolute bottom-1 left-1.5 flex items-center gap-1 rounded bg-black/55 px-1.5 py-0.5 text-[10px] text-white">
        You {muted && <MicOff className="size-3 text-destructive" aria-label="your microphone is off" />}
      </span>
    </div>
  );
}

function StatsLine({ media }: { media: MediaView }) {
  const s = media.stats;
  if (!s) return null;
  const parts = [
    s.rttMs !== null ? `${s.rttMs} ms RTT` : null,
    `↑ ${s.sendKbps} kbps`,
    `↓ ${s.recvKbps} kbps`,
    s.lossPercent !== null ? `${s.lossPercent}% loss` : null,
    s.video ? `${s.video.width}×${s.video.height}${s.video.fps !== null ? ` @ ${Math.round(s.video.fps)} fps` : ''}` : null,
    s.availableSendKbps !== null ? `${s.availableSendKbps} kbps available` : null,
  ].filter(Boolean);
  return (
    <p data-testid="call-stats" className="flex items-center gap-1.5 truncate font-mono text-[11px] text-white/60 tabular">
      <Activity className="size-3 shrink-0" aria-hidden="true" />
      {parts.join(' · ')}
    </p>
  );
}

export function CallStage({ className, onShowFiles }: { className?: string; onShowFiles: () => void }) {
  const manager = useManager();
  const calls = manager.calls;
  const call = useAppState((s) => s.call);
  const media = useAppState((s) => s.media);
  const peer = useAppState((s) => s.session?.peer ?? '');
  const reconnecting = useAppState((s) => s.session?.phase === 'reconnecting');
  const stageRef = useRef<HTMLDivElement>(null);
  const mainVideo = useRef<HTMLVideoElement>(null);
  const [fullscreen, setFullscreen] = useState(false);
  const streams = calls.streams;
  void media.version; // streams are re-read whenever the version changes

  const inCall = call.phase === 'outgoing' || call.phase === 'connecting' || call.phase === 'active' || call.phase === 'preparing';
  const live = call.phase === 'connecting' || call.phase === 'active';
  const elapsed = useElapsed(call.phase === 'active' ? call.connectedAt : null);
  const remoteName = call.phase !== 'idle' ? call.peer : peer;

  // Main area: the other side's screen wins, then their camera, else an avatar.
  const main: 'remote-screen' | 'remote-camera' | 'local-camera' | 'avatar' =
    media.remote.screen ? 'remote-screen' : live && media.remote.cam ? 'remote-camera' : !live && media.local.cam ? 'local-camera' : 'avatar';

  useEffect(() => {
    const onChange = () => setFullscreen(document.fullscreenElement === stageRef.current);
    document.addEventListener('fullscreenchange', onChange);
    return () => document.removeEventListener('fullscreenchange', onChange);
  }, []);

  useGSAP(
    () => {
      if (!reducedMotion()) gsap.fromTo(stageRef.current, { opacity: 0, scale: 0.985 }, { opacity: 1, scale: 1, duration: 0.35, ease: 'power2.out', clearProps: 'transform,opacity' });
    },
    { scope: stageRef },
  );

  const toggleFullscreen = () => {
    if (document.fullscreenElement) void document.exitFullscreen();
    else void stageRef.current?.requestFullscreen?.();
  };
  const pipSupported = typeof document !== 'undefined' && 'pictureInPictureEnabled' in document && document.pictureInPictureEnabled;

  return (
    <section aria-label="Call" data-testid="call-stage" data-call-phase={call.phase} className={cn('flex min-h-0 flex-col p-3 lg:p-4', className)}>
      <div ref={stageRef} className="relative flex min-h-0 flex-1 flex-col overflow-hidden rounded-xl bg-neutral-950 text-white">
        {/* Top bar */}
        <div className="absolute inset-x-0 top-0 z-20 flex items-start justify-between gap-3 bg-gradient-to-b from-black/70 to-transparent p-3">
          <div className="min-w-0">
            <p className="flex items-center gap-2 text-sm font-medium">
              <StatusDot tone={call.phase === 'active' && !reconnecting ? 'online' : call.phase === 'ended' ? 'offline' : inCall ? 'pending' : 'idle'} pulse={inCall && call.phase !== 'active'} />
              <span className="truncate font-mono">{remoteName}</span>
              {elapsed && (
                <span className="tabular text-white/70" data-testid="call-duration">
                  {elapsed}
                </span>
              )}
            </p>
            <p className="mt-0.5 text-xs text-white/70" data-testid="call-status" aria-live="polite">
              {call.phase === 'idle'
                ? media.local.screen && media.remote.screen
                  ? 'You are both sharing your screens'
                  : media.local.screen
                    ? 'You are sharing your screen'
                    : media.remote.screen
                      ? `${peer} is sharing their screen`
                      : ''
                : callLabel(call, reconnecting)}
              {call.phase === 'ended' && call.duration !== null ? ` · ${formatClock(call.duration)}` : ''}
            </p>
            <StatsLine media={media} />
          </div>
          <Button size="sm" variant="ghost" className="shrink-0 text-white/80 hover:bg-white/10 hover:text-white lg:inline-flex" onClick={onShowFiles}>
            <FolderUp /> Files
          </Button>
        </div>

        {/* Main area */}
        <div className="relative grid min-h-0 flex-1 place-items-center">
          {main === 'remote-screen' && <StreamVideo ref={mainVideo} stream={streams.remoteScreen} fit="contain" label={`${peer}'s screen`} />}
          {main === 'remote-camera' && <StreamVideo ref={mainVideo} stream={streams.remoteCamera} fit="contain" label={`${remoteName}'s camera`} />}
          {main === 'local-camera' && <StreamVideo stream={streams.localCamera} mirror fit="contain" label="Your camera" className="opacity-60" />}
          {main === 'avatar' && (
            <div className="flex flex-col items-center gap-4 p-6 text-center">
              <Avatar name={remoteName || '?'} muted={live && !media.remote.mic} />
              {live && !media.remote.cam && call.kind === 'video' && <p className="text-xs text-white/60">Camera off</p>}
            </div>
          )}
          {(call.phase === 'outgoing' || call.phase === 'preparing' || call.phase === 'connecting' || reconnecting) && call.phase !== 'idle' && (
            <div className="absolute inset-0 grid place-items-center bg-black/30">
              <p className="flex items-center gap-2 rounded-full bg-black/60 px-4 py-2 text-sm">
                <Loader2 className="size-4 animate-spin" /> {callLabel(call, reconnecting)}
              </p>
            </div>
          )}
          {/* Their camera next to their screen share */}
          {main === 'remote-screen' && live && media.remote.cam && (
            <div className="absolute top-16 right-3 z-10 aspect-video w-32 overflow-hidden rounded-lg border border-white/15 sm:w-44">
              <StreamVideo stream={streams.remoteCamera} label={`${remoteName}'s camera`} />
            </div>
          )}
          {live && media.remote.mic === false && main !== 'avatar' && (
            <span className="absolute top-16 left-3 z-10 flex items-center gap-1 rounded-full bg-black/60 px-2 py-1 text-xs">
              <MicOff className="size-3.5 text-destructive" /> {remoteName} is muted
            </span>
          )}
        </div>

        {inCall && main !== 'local-camera' && <LocalPreview stream={streams.localCamera} cam={media.local.cam} muted={media.local.micMuted} label="Your camera preview" />}

        {media.local.screen && (
          <div className="absolute bottom-20 left-1/2 z-10 flex -translate-x-1/2 items-center gap-2 rounded-full bg-primary px-3 py-1.5 text-xs font-medium text-primary-foreground">
            <MonitorUp className="size-3.5" /> You are sharing your screen
          </div>
        )}

        {/* Controls */}
        <div className="absolute inset-x-0 bottom-0 z-20 flex flex-wrap items-center justify-center gap-2 bg-gradient-to-t from-black/70 to-transparent p-3">
          {inCall && (
            <>
              <ControlButton
                label={media.local.micMuted ? 'Unmute microphone' : 'Mute microphone'}
                icon={media.local.micMuted ? MicOff : Mic}
                active={!media.local.micMuted}
                onClick={() => calls.toggleMic()}
                disabled={!media.local.mic}
                testId="toggle-mic"
              />
              <ControlButton
                label={media.local.cam ? 'Turn camera off' : 'Turn camera on'}
                icon={media.local.cam ? Video : VideoOff}
                active={media.local.cam}
                onClick={() => void calls.toggleCamera()}
                testId="toggle-camera"
              />
              {media.local.cam && media.devices.cams.length > 1 && <ControlButton label="Switch camera" icon={SwitchCamera} onClick={() => void calls.switchCamera()} />}
            </>
          )}
          {media.screenSupported && (
            <ControlButton
              label={media.local.screen ? 'Stop sharing' : 'Share screen'}
              icon={media.local.screen ? MonitorX : MonitorUp}
              active={!media.local.screen}
              onClick={() => void (media.local.screen ? calls.stopScreenShare() : calls.startScreenShare())}
              testId="toggle-screen"
            />
          )}
          {inCall && <DeviceMenu media={media} />}
          {pipSupported && (main === 'remote-camera' || main === 'remote-screen') && (
            <ControlButton label="Picture in picture" icon={PictureInPicture2} onClick={() => void mainVideo.current?.requestPictureInPicture?.().catch(() => {})} />
          )}
          <ControlButton label={fullscreen ? 'Exit full screen' : 'Full screen'} icon={fullscreen ? Minimize : Maximize} onClick={toggleFullscreen} />
          {inCall && <ControlButton label={call.phase === 'outgoing' || call.phase === 'preparing' ? 'Cancel call' : 'End call'} icon={PhoneOff} danger onClick={() => calls.endCall()} testId="end-call" />}
        </div>
      </div>
    </section>
  );
}
