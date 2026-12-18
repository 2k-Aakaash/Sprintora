import { useEffect } from 'react';
import { UserRound } from 'lucide-react';
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from '@/components/ui/alert-dialog';
import { useAppState, useManager } from '@/hooks/useAppState';
import { pauseSmoothScroll } from '@/lib/motion';

/** Modal for incoming connection requests. Nothing is negotiated until the user accepts. */
export function IncomingRequestDialog() {
  const manager = useManager();
  const requests = useAppState((s) => s.incomingRequests);
  const first = requests[0];
  const open = first !== undefined;

  useEffect(() => {
    pauseSmoothScroll(open);
    return () => pauseSmoothScroll(false);
  }, [open]);

  return (
    <AlertDialog open={open}>
      <AlertDialogContent className="sm:max-w-md">
        <AlertDialogHeader>
          <span className="mb-1 grid size-10 place-items-center rounded-full border bg-elevated text-primary max-sm:mx-auto">
            <UserRound className="size-[18px]" />
          </span>
          <AlertDialogTitle>Incoming connection</AlertDialogTitle>
          <AlertDialogDescription className="leading-relaxed">
            <strong className="font-mono font-medium text-foreground">{first?.peer}</strong> wants to connect with you. After you accept, they can chat with you and offer files. You still choose which
            files to receive.
          </AlertDialogDescription>
          {requests.length > 1 && <p className="text-xs text-muted-foreground">{requests.length - 1} more request(s) waiting.</p>}
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel onClick={() => first && manager.respondToRequest(first.peer, false)} data-testid="decline-request">
            Decline
          </AlertDialogCancel>
          <AlertDialogAction autoFocus onClick={() => first && manager.respondToRequest(first.peer, true)} data-testid="accept-request">
            Accept
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}
