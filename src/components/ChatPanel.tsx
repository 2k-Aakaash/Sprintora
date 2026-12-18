import { useLayoutEffect, useRef, useState, type FormEvent, type KeyboardEvent } from 'react';
import { useAppState, useManager } from '../hooks/useAppState';
import { formatTime } from '../lib/format';
import { MAX_CHAT_LENGTH } from '../protocol/control';
import type { ChatMessage } from '../chat/ChatService';
import { AlertIcon, CheckIcon, ClockIcon, DoubleCheckIcon, SendIcon } from './icons';

function StatusIcon({ status }: { status: ChatMessage['status'] }) {
  switch (status) {
    case 'sending':
      return <ClockIcon size={12} aria-label="sending" />;
    case 'sent':
      return <CheckIcon size={12} aria-label="sent" />;
    case 'delivered':
      return <DoubleCheckIcon size={12} aria-label="delivered" />;
    case 'failed':
      return <AlertIcon size={12} aria-label="not delivered" />;
  }
}

export function ChatPanel() {
  const manager = useManager();
  const messages = useAppState((s) => s.chat);
  const connected = useAppState((s) => s.session?.phase === 'connected');
  const peer = useAppState((s) => s.session?.peer ?? null);
  const [text, setText] = useState('');
  const listRef = useRef<HTMLOListElement>(null);
  const stickToBottom = useRef(true);

  // Keep the newest message in view unless the user scrolled up to read history.
  useLayoutEffect(() => {
    const el = listRef.current;
    if (el && stickToBottom.current) el.scrollTop = el.scrollHeight;
  }, [messages]);

  const send = (e?: FormEvent) => {
    e?.preventDefault();
    if (!text.trim() || !connected) return;
    manager.sendChat(text);
    setText('');
    stickToBottom.current = true;
  };

  const onKey = (e: KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
      e.preventDefault();
      send();
    }
  };

  return (
    <section className="panel chat" aria-labelledby="chat-title">
      <header className="panel-header">
        <h2 id="chat-title">Chat</h2>
        {peer && <span className={`presence ${connected ? 'on' : 'off'}`}>{connected ? 'connected' : 'offline'}</span>}
      </header>
      <ol
        className="messages"
        ref={listRef}
        aria-live="polite"
        aria-label="Messages"
        onScroll={(e) => {
          const el = e.currentTarget;
          stickToBottom.current = el.scrollHeight - el.scrollTop - el.clientHeight < 40;
        }}
        data-testid="messages"
      >
        {messages.length === 0 && (
          <li className="empty">{connected ? 'Say hello. Messages stay responsive even during big transfers.' : 'Messages appear here once you are connected.'}</li>
        )}
        {messages.map((m) => (
          <li key={m.id} className={`msg ${m.from === 'me' ? 'mine' : 'theirs'}`} data-testid="message">
            <span className="visually-hidden">{m.from === 'me' ? 'You' : m.peer}:</span>
            <p className="bubble">{m.text}</p>
            <span className="msg-meta">
              {formatTime(m.ts)}
              {m.from === 'me' && <StatusIcon status={m.status} />}
            </span>
          </li>
        ))}
      </ol>
      <form className="composer" onSubmit={send}>
        <label htmlFor="chat-input" className="visually-hidden">Message</label>
        <textarea
          id="chat-input"
          className="input"
          rows={1}
          placeholder={connected ? 'Write a message…' : 'Not connected'}
          value={text}
          maxLength={MAX_CHAT_LENGTH}
          onChange={(e) => setText(e.target.value)}
          onKeyDown={onKey}
          disabled={!connected}
          data-testid="chat-input"
        />
        <button className="btn btn-primary btn-square" type="submit" disabled={!connected || !text.trim()} aria-label="Send message" data-testid="chat-send">
          <SendIcon size={16} />
        </button>
      </form>
    </section>
  );
}
