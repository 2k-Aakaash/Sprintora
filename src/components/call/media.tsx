import { forwardRef, useEffect, useImperativeHandle, useRef, useState } from 'react';
import { Volume2 } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { useAppState, useManager } from '@/hooks/useAppState';
import { cn } from '@/lib/utils';

/**
 * A <video> bound to a MediaStream through a ref (React never touches srcObject). Always
 * muted: call audio plays through <RemoteAudio>, and a muted local preview can't echo.
 */
export const StreamVideo = forwardRef<HTMLVideoElement, { stream: MediaStream | null; mirror?: boolean; fit?: 'cover' | 'contain'; className?: string; label: string }>(
  function StreamVideo({ stream, mirror = false, fit = 'cover', className, label }, ref) {
    const video = useRef<HTMLVideoElement>(null);
    useImperativeHandle(ref, () => video.current!, []);

    useEffect(() => {
      const el = video.current;
      if (!el) return;
      if (el.srcObject !== stream) el.srcObject = stream;
      if (stream) el.play().catch(() => {}); // muted video may always autoplay; ignore aborts
    }, [stream]);

    return (
      <video
        ref={video}
        aria-label={label}
        autoPlay
        playsInline
        muted
        className={cn('h-full w-full bg-black', fit === 'cover' ? 'object-cover' : 'object-contain', mirror && '-scale-x-100', className)}
      />
    );
  },
);

/**
 * Plays the other side's call audio. Mounted once at app level so sound continues while the
 * user switches to Files or Chat. Shows a button if the browser blocks autoplay.
 */
export function RemoteAudio() {
  const manager = useManager();
  const phase = useAppState((s) => s.call.phase);
  const version = useAppState((s) => s.media.version);
  const speakerId = useAppState((s) => s.media.devices.speakerId);
  const audio = useRef<HTMLAudioElement>(null);
  const [blocked, setBlocked] = useState(false);
  const live = phase === 'connecting' || phase === 'active';

  useEffect(() => {
    const el = audio.current;
    if (!el) return;
    const stream = live ? manager.calls.streams.remoteAudio : null;
    if (el.srcObject !== stream) el.srcObject = stream;
    if (!stream) {
      setBlocked(false);
      return;
    }
    el.play().then(
      () => setBlocked(false),
      (err: unknown) => setBlocked((err as { name?: string })?.name === 'NotAllowedError'),
    );
  }, [live, version, manager]);

  useEffect(() => {
    const el = audio.current as (HTMLAudioElement & { setSinkId?: (id: string) => Promise<void> }) | null;
    if (el?.setSinkId && speakerId) el.setSinkId(speakerId).catch(() => {});
  }, [speakerId]);

  return (
    <>
      <audio ref={audio} autoPlay data-testid="remote-audio" />
      {blocked && (
        <div className="fixed bottom-4 left-1/2 z-50 -translate-x-1/2">
          <Button
            onClick={() => {
              audio.current?.play().then(() => setBlocked(false), () => {});
            }}
          >
            <Volume2 /> Turn on call sound
          </Button>
        </div>
      )}
    </>
  );
}
