import { Phone, PhoneOff, Video } from 'lucide-react';
import {
  AlertDialog,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from '@/components/ui/alert-dialog';
import { Button } from '@/components/ui/button';
import { useAppState, useManager } from '@/hooks/useAppState';

/** Ringing UI. Nothing is captured or sent until the user picks an answer. */
export function IncomingCallDialog() {
  const calls = useManager().calls;
  const call = useAppState((s) => s.call);
  const open = call.phase === 'incoming';
  const video = open && call.kind === 'video';

  return (
    <AlertDialog open={open}>
      <AlertDialogContent className="sm:max-w-md" data-testid="incoming-call">
        <AlertDialogHeader>
          <span className="relative mb-1 grid size-12 place-items-center rounded-full border bg-elevated text-primary max-sm:mx-auto">
            <span className="absolute inset-0 animate-ping rounded-full border border-primary/40" aria-hidden="true" />
            {video ? <Video className="size-5" /> : <Phone className="size-5" />}
          </span>
          <AlertDialogTitle>Incoming {video ? 'video' : 'voice'} call</AlertDialogTitle>
          <AlertDialogDescription className="leading-relaxed">
            <strong className="font-mono font-medium text-foreground">{open ? call.peer : ''}</strong> is calling you.{' '}
            {video ? 'Answering with video asks for your camera and microphone.' : 'Answering asks for your microphone.'}
          </AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter className="gap-2 sm:justify-between">
          <Button variant="outline" onClick={() => calls.declineCall()} data-testid="decline-call">
            <PhoneOff /> Decline
          </Button>
          <div className="flex flex-col-reverse gap-2 sm:flex-row">
            {video && (
              <Button variant="secondary" onClick={() => void calls.acceptCall(false)} data-testid="accept-call-audio">
                <Phone /> Voice only
              </Button>
            )}
            <Button autoFocus onClick={() => void calls.acceptCall(video)} data-testid="accept-call" className="bg-success text-success-foreground hover:bg-success/90">
              {video ? <Video /> : <Phone />} Answer
            </Button>
          </div>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}
