import { useEffect, useRef, useState } from 'react';
import { Blocker } from './components/Blocker';
import { ChatPanel } from './components/ChatPanel';
import { ConnectCard } from './components/ConnectCard';
import { FilesPanel } from './components/FilesPanel';
import { IdentityCard } from './components/IdentityCard';
import { IncomingRequestDialog } from './components/IncomingRequestDialog';
import { Notices } from './components/Notices';
import { SessionCard } from './components/SessionCard';
import { TopBar } from './components/TopBar';
import { ChatIcon, FilesIcon } from './components/icons';
import { useAppState, useManager } from './hooks/useAppState';

type Tab = 'files' | 'chat';

export default function App() {
  const manager = useManager();
  const environment = useAppState((s) => s.environment);
  const hasSession = useAppState((s) => s.session !== null && s.session.phase !== 'closed' && s.session.phase !== 'failed');
  const peerMessages = useAppState((s) => s.chat.filter((m) => m.from === 'peer').length);
  const [tab, setTab] = useState<Tab>('files');
  const seen = useRef(0);

  useEffect(() => {
    manager.start();
  }, [manager]);

  if (tab === 'chat') seen.current = peerMessages;
  if (peerMessages < seen.current) seen.current = peerMessages; // chat was reset for a new session
  const unread = peerMessages - seen.current;

  if (!environment.secureContext || !environment.webrtc) {
    return <Blocker secureContext={environment.secureContext} webrtc={environment.webrtc} />;
  }

  return (
    <>
      <TopBar />
      <main className="layout">
        <aside className="sidebar">
          <IdentityCard />
          {!hasSession && <ConnectCard />}
          <SessionCard />
        </aside>

        <div className="workspace">
          <div className="tabs" role="tablist" aria-label="Workspace">
            <button role="tab" aria-selected={tab === 'files'} className={tab === 'files' ? 'active' : ''} onClick={() => setTab('files')}>
              <FilesIcon size={16} /> Files
            </button>
            <button role="tab" aria-selected={tab === 'chat'} className={tab === 'chat' ? 'active' : ''} onClick={() => setTab('chat')}>
              <ChatIcon size={16} /> Chat {unread > 0 && <span className="unread">{unread}</span>}
            </button>
          </div>
          <div className={`workspace-panels show-${tab}`}>
            <FilesPanel />
            <ChatPanel />
          </div>
        </div>
      </main>
      <footer className="footer">
        <span>Files and chat go directly between browsers (relayed and still encrypted only when a direct path is impossible).</span>
      </footer>
      <IncomingRequestDialog />
      <Notices />
    </>
  );
}
