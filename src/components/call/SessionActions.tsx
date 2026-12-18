import type { ReactNode } from 'react';
import { MonitorUp, MonitorX, Phone, Video } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip';
import { useAppState, useManager } from '@/hooks/useAppState';

function Action({ label, hint, children, ...props }: { label: string; hint: string | null; children: ReactNode } & React.ComponentProps<typeof Button>) {
  const button = (
    <Button variant="outline" size="sm" className="flex-1" aria-label={label} {...props}>
      {children}
    </Button>
  );
  if (!hint) return button;
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        {/* Disabled buttons do not fire pointer events; the wrapper keeps the tooltip working. */}
        <span className="flex flex-1" tabIndex={0}>
          {button}
        </span>
      </TooltipTrigger>
      <TooltipContent className="max-w-60">{hint}</TooltipContent>
    </Tooltip>
  );
}

/** Voice, video and screen-share entry points for the connected session. */
export function SessionActions() {
  const calls = useManager().calls;
  const call = useAppState((s) => s.call.phase);
  const media = useAppState((s) => s.media);
  const busy = call !== 'idle' && call !== 'ended';
  const unsupported = media.callsSupported
    ? null
    : typeof navigator !== 'undefined' && !navigator.mediaDevices?.getUserMedia
      ? 'This browser cannot use a camera or microphone here (HTTPS is required).'
      : 'The other side is on an older Sprintora that does not support calls.';
  const callHint = unsupported ?? (busy ? 'A call is already in progress.' : null);

  return (
    <div className="flex flex-col gap-2">
      <div className="flex gap-2">
        <Action label="Start voice call" hint={callHint} disabled={!!callHint} onClick={() => void calls.startCall('audio')} data-testid="start-voice">
          <Phone /> Voice
        </Action>
        <Action label="Start video call" hint={callHint} disabled={!!callHint} onClick={() => void calls.startCall('video')} data-testid="start-video">
          <Video /> Video
        </Action>
      </div>
      {media.local.screen ? (
        <Action label="Stop sharing screen" hint={null} onClick={() => void calls.stopScreenShare()} data-testid="share-screen">
          <MonitorX /> Stop sharing
        </Action>
      ) : (
        <Action
          label="Share screen"
          hint={!media.screenSupported ? (unsupported ?? 'Screen sharing is not available in this browser (mobile browsers usually lack it).') : null}
          disabled={!media.screenSupported}
          onClick={() => void calls.startScreenShare()}
          data-testid="share-screen"
        >
          <MonitorUp /> Share screen
        </Action>
      )}
    </div>
  );
}
