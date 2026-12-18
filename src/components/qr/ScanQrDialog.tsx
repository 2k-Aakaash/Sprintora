import { useCallback, useEffect, useRef, useState, type ChangeEvent, type RefObject } from 'react';
import { ImageUp, Loader2, ScanLine, TriangleAlert } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip';
import { describeMediaError } from '@/call/mediaErrors';
import { parseScannedInvite } from '@/lib/qr';
import { cameraScanSupported, createQrDecoder, type QrDecoder } from '@/lib/qrScan';

type CameraState = 'off' | 'starting' | 'on' | 'error';
const SCAN_INTERVAL_MS = 200;

/**
 * Reads a Sprintora invite from a QR code, with the camera or from an image file. It only
 * hands back a peer ID: the caller fills the Connect field, and connecting still needs a click.
 */
export function ScanQrDialog({
  myId,
  onResult,
  focusAfter,
  disabled,
}: {
  myId: string | null;
  onResult: (peerId: string) => void;
  /** Gets focus after a successful scan (once the dialog's focus trap has let go). */
  focusAfter?: RefObject<HTMLElement>;
  disabled?: boolean;
}) {
  const [open, setOpen] = useState(false);
  const [camera, setCamera] = useState<CameraState>('off');
  const [message, setMessage] = useState<string | null>(null);
  const videoRef = useRef<HTMLVideoElement>(null);
  const fileRef = useRef<HTMLInputElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  /** Set when a scan succeeded, so closing moves focus to `focusAfter` instead of the scan button. */
  const handedOff = useRef(false);
  const stream = useRef<MediaStream | null>(null);
  const decoder = useRef<Promise<QrDecoder> | null>(null);
  const session = useRef(0);

  const stopCamera = useCallback(() => {
    session.current++;
    stream.current?.getTracks().forEach((t) => t.stop());
    stream.current = null;
    if (videoRef.current) videoRef.current.srcObject = null;
  }, []);

  const getDecoder = () => (decoder.current ??= createQrDecoder());

  /** True when `text` was a usable invite (and the dialog is closing). */
  const consider = useCallback(
    (text: string): boolean => {
      const res = parseScannedInvite(text);
      if (!res.ok) {
        setMessage(res.message);
        return false;
      }
      if (res.peerId === myId) {
        setMessage('That is your own QR code. Scan the other person’s.');
        return false;
      }
      stopCamera();
      handedOff.current = true;
      setOpen(false);
      onResult(res.peerId);
      return true;
    },
    [myId, onResult, stopCamera],
  );
  // The scan loop reads the latest props through this, so re-renders never restart the camera.
  const considerRef = useRef(consider);
  considerRef.current = consider;

  const startCamera = useCallback(async () => {
    const mine = ++session.current;
    setCamera('starting');
    setMessage(null);
    try {
      const s = await navigator.mediaDevices.getUserMedia({ video: { facingMode: { ideal: 'environment' }, width: { ideal: 1280 } }, audio: false });
      if (mine !== session.current) {
        s.getTracks().forEach((t) => t.stop());
        return;
      }
      stream.current = s;
      const video = videoRef.current;
      if (video) {
        video.srcObject = s;
        await video.play().catch(() => {});
      }
      setCamera('on');
      const dec = await getDecoder();
      let last = '';
      while (mine === session.current) {
        await new Promise((r) => setTimeout(r, SCAN_INTERVAL_MS));
        if (mine !== session.current || !videoRef.current) break;
        const text = await dec.decode(videoRef.current).catch(() => null);
        // Report a refused code once, not five times a second.
        if (text && text !== last) {
          last = text;
          if (considerRef.current(text)) break;
        }
      }
    } catch (err) {
      if (mine !== session.current) return;
      stopCamera();
      setCamera('error');
      setMessage(describeMediaError(err, 'camera'));
    }
  }, [stopCamera]);

  // The camera runs only while the dialog is open.
  useEffect(() => {
    if (!open) {
      stopCamera();
      setCamera('off');
      setMessage(null);
      return;
    }
    if (cameraScanSupported()) void startCamera();
    else setMessage('This browser cannot use a camera here. Choose a picture of the QR code instead.');
  }, [open, startCamera, stopCamera]);
  useEffect(() => stopCamera, [stopCamera]);

  const onFile = async (e: ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    setMessage(null);
    try {
      const bitmap = await createImageBitmap(file);
      const text = await (await getDecoder()).decode(bitmap);
      bitmap.close();
      if (!text) setMessage('No QR code was found in that picture.');
      else consider(text);
    } catch {
      setMessage('That file could not be read as a picture.');
    }
  };

  return (
    <>
      <Tooltip>
        <TooltipTrigger asChild>
          <Button
            ref={triggerRef}
            type="button"
            variant="outline"
            size="icon"
            className="size-9 shrink-0"
            aria-label="Scan QR code"
            data-testid="scan-qr"
            disabled={disabled}
            onClick={() => {
              handedOff.current = false;
              setOpen(true);
            }}
          >
            <ScanLine />
          </Button>
        </TooltipTrigger>
        <TooltipContent>Scan QR code</TooltipContent>
      </Tooltip>
      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent
          data-testid="scan-dialog"
          // A quick reopen lands while the previous dialog is still fading out; its outside-click
          // handler must not dismiss the new one.
          onInteractOutside={(e) => {
            if (triggerRef.current?.contains(e.target as Node)) e.preventDefault();
          }}
          onCloseAutoFocus={(e) => {
            if (!handedOff.current || !focusAfter?.current) return;
            e.preventDefault();
            focusAfter.current.focus();
          }}
        >
          <DialogHeader>
            <DialogTitle>Scan a Sprintora QR code</DialogTitle>
            <DialogDescription>Point your camera at their code. Their ID is filled in for you; you still press Connect.</DialogDescription>
          </DialogHeader>
          <div className="relative grid aspect-square w-full place-items-center overflow-hidden rounded-lg bg-neutral-950 text-white">
            <video ref={videoRef} muted playsInline aria-label="Camera view for scanning" className={camera === 'on' ? 'size-full object-cover' : 'hidden'} data-testid="scan-video" />
            {camera === 'on' && (
              <>
                <div aria-hidden="true" className="pointer-events-none absolute inset-[18%] rounded-xl border-2 border-white/80 shadow-[0_0_0_9999px_rgba(0,0,0,0.35)]" />
                <span className="absolute top-2 left-2 flex items-center gap-1.5 rounded-full bg-black/60 px-2 py-0.5 text-[11px]">
                  <span className="size-1.5 animate-pulse rounded-full bg-destructive" /> Camera on
                </span>
              </>
            )}
            {camera === 'starting' && (
              <p className="flex items-center gap-2 text-sm text-white/80">
                <Loader2 className="size-4 animate-spin" /> Starting the camera…
              </p>
            )}
            {(camera === 'error' || camera === 'off') && <ScanLine className="size-12 text-white/30" aria-hidden="true" />}
          </div>
          <p role="status" aria-live="polite" data-testid="scan-message" className={message ? 'flex items-start gap-2 text-sm text-destructive' : 'sr-only'}>
            {message && <TriangleAlert className="mt-0.5 size-4 shrink-0" />}
            {message ?? (camera === 'on' ? 'Looking for a QR code' : '')}
          </p>
          <div className="flex flex-wrap gap-2">
            <Button variant="outline" onClick={() => fileRef.current?.click()}>
              <ImageUp /> Choose a picture
            </Button>
            {camera === 'error' && (
              <Button variant="outline" onClick={() => void startCamera()}>
                Try the camera again
              </Button>
            )}
            <input ref={fileRef} type="file" accept="image/*" className="hidden" onChange={(e) => void onFile(e)} data-testid="qr-image-input" />
          </div>
        </DialogContent>
      </Dialog>
    </>
  );
}
