import { useEffect, useRef, useState } from 'react';
import { FolderUp, MessageSquare, Video } from 'lucide-react';
import { Separator } from '@/components/ui/separator';
import { Tabs, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { TooltipProvider } from '@/components/ui/tooltip';
import { AppHeader } from '@/components/AppHeader';
import { Blocker } from '@/components/Blocker';
import { ChatPanel } from '@/components/ChatPanel';
import { CallStage } from '@/components/call/CallStage';
import { IncomingCallDialog } from '@/components/call/IncomingCallDialog';
import { RemoteAudio } from '@/components/call/media';
import { ConnectSection } from '@/components/ConnectSection';
import { FilesPanel } from '@/components/FilesPanel';
import { IdentitySection } from '@/components/IdentitySection';
import { IncomingRequestDialog } from '@/components/IncomingRequestDialog';
import { NoticeToasts } from '@/components/NoticeToasts';
import { SessionSection } from '@/components/SessionSection';
import { useAppState, useManager } from '@/hooks/useAppState';
import { gsap, reducedMotion, startSmoothScroll, useGSAP } from '@/lib/motion';
import { cn } from '@/lib/utils';

type Tab = 'files' | 'chat' | 'call';

export default function App() {
  const manager = useManager();
  const environment = useAppState((s) => s.environment);
  const hasSession = useAppState((s) => s.session !== null && s.session.phase !== 'closed' && s.session.phase !== 'failed');
  const peerMessages = useAppState((s) => s.chat.filter((m) => m.from === 'peer').length);
  const [tab, setTab] = useState<Tab>('files');
  // The call view exists while a call is underway (not merely ringing) or a screen is shared.
  const stage = useAppState((s) => (s.call.phase !== 'idle' && s.call.phase !== 'incoming') || s.media.local.screen || s.media.remote.screen);

  // Jump to the call when one starts; go back to files when it is over.
  useEffect(() => {
    setTab((t) => (stage ? 'call' : t === 'call' ? 'files' : t));
  }, [stage]);
  const seen = useRef(0);
  const root = useRef<HTMLDivElement>(null);

  useEffect(() => {
    manager.start();
  }, [manager]);

  useEffect(() => startSmoothScroll(), []);

  // One entrance on first load: header, then the columns in a light stagger.
  useGSAP(
    () => {
      if (reducedMotion()) return;
      gsap
        .timeline({ defaults: { ease: 'power2.out', clearProps: 'transform,opacity' } })
        .from('[data-animate="header"]', { opacity: 0, y: -6, duration: 0.35 })
        .from('[data-animate="column"]', { opacity: 0, y: 8, duration: 0.4, stagger: 0.06 }, '-=0.2');
    },
    { scope: root },
  );

  // Unread counter for the Chat tab on narrow layouts.
  if (tab === 'chat') seen.current = peerMessages;
  if (peerMessages < seen.current) seen.current = peerMessages; // chat was reset for a new session
  const unread = peerMessages - seen.current;

  if (!environment.secureContext || !environment.webrtc) {
    return <Blocker secureContext={environment.secureContext} webrtc={environment.webrtc} />;
  }

  return (
    <TooltipProvider delayDuration={300}>
      <div ref={root} className="flex min-h-dvh flex-col md:h-dvh">
        <AppHeader />

        <main className="flex flex-1 flex-col md:grid md:min-h-0 md:grid-cols-[288px_minmax(0,1fr)] lg:grid-cols-[296px_minmax(0,1fr)_340px] xl:grid-cols-[320px_minmax(0,1fr)_380px]">
          {/* Identity and connection */}
          <aside
            data-animate="column"
            data-lenis-prevent
            aria-label="Identity and connection"
            className="scroll-thin flex flex-col gap-6 border-b bg-sidebar p-4 md:min-h-0 md:overflow-y-auto md:border-r md:border-b-0 lg:p-5"
          >
            <IdentitySection />
            <Separator />
            {!hasSession && <ConnectSection />}
            <SessionSection />
            <p className="mt-auto pt-2 text-[11px] leading-relaxed text-subtle-foreground">
              Files and chat go directly between browsers, encrypted in transit. A relay is used only when no direct path exists, and it cannot read the data.
            </p>
          </aside>

          {/* Files and chat: side by side on desktop, tabs below that. */}
          <Tabs value={tab} onValueChange={(v) => setTab(v as Tab)} className="contents">
            <div className="flex min-h-0 flex-col max-md:h-[calc(100dvh-3.5rem)] max-md:min-h-[28rem] lg:contents">
              <div className="flex shrink-0 border-b px-4 py-2 lg:hidden">
                <WorkspaceTabs unread={unread} call={stage} />
              </div>
              {/* Center column: the call view or files (on desktop, chat stays beside them). */}
              <div className={cn('flex min-h-0 flex-1 flex-col', tab === 'chat' && 'max-lg:hidden')}>
                {stage && (
                  <CallStage
                    className={cn('min-h-0 flex-1', tab !== 'call' && 'max-lg:hidden', tab === 'files' && 'lg:hidden')}
                    onShowFiles={() => setTab('files')}
                  />
                )}
                <FilesPanel
                  className={cn('min-h-0 flex-1', tab !== 'files' && 'max-lg:hidden', stage && tab !== 'files' && 'lg:hidden')}
                  onShowCall={stage ? () => setTab('call') : undefined}
                />
              </div>
              <ChatPanel className={cn('min-h-0 flex-1 lg:border-l lg:bg-sidebar', tab !== 'chat' && 'max-lg:hidden')} />
            </div>
          </Tabs>
        </main>

        <IncomingRequestDialog />
        <IncomingCallDialog />
        <RemoteAudio />
        <NoticeToasts />
      </div>
    </TooltipProvider>
  );
}

function WorkspaceTabs({ unread, call }: { unread: number; call: boolean }) {
  return (
    <TabsList className="w-full">
      {call && (
        <TabsTrigger value="call">
          <Video /> Call
        </TabsTrigger>
      )}
      <TabsTrigger value="files">
        <FolderUp /> Files
      </TabsTrigger>
      <TabsTrigger value="chat">
        <MessageSquare /> Chat
        {unread > 0 && (
          <span className="ml-1 grid h-4 min-w-4 place-items-center rounded-full bg-primary px-1 text-[10px] font-semibold text-primary-foreground tabular" aria-label={`${unread} unread`}>
            {unread}
          </span>
        )}
      </TabsTrigger>
    </TabsList>
  );
}
