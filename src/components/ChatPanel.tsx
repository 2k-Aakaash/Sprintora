import { memo, useEffect, useLayoutEffect, useRef, useState, type FormEvent, type KeyboardEvent } from 'react';
import { Check, CheckCheck, CircleAlert, Clock, MessageSquare, SendHorizontal } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Textarea } from '@/components/ui/textarea';
import { useAppState, useManager } from '@/hooks/useAppState';
import { formatTime } from '@/lib/format';
import { gsap, reducedMotion, useGSAP } from '@/lib/motion';
import { cn } from '@/lib/utils';
import type { ChatMessage } from '@/chat/ChatService';
import { MAX_CHAT_LENGTH } from '@/protocol/control';
import { EmptyState, PanelHeader, StatusDot } from './common';

function DeliveryStatus({ status }: { status: ChatMessage['status'] }) {
  const common = { role: 'img', className: 'size-3' } as const;
  switch (status) {
    case 'sending':
      return <Clock {...common} aria-label="sending" />;
    case 'sent':
      return <Check {...common} aria-label="sent" />;
    case 'delivered':
      return <CheckCheck {...common} aria-label="delivered" className="size-3 text-primary" />;
    case 'failed':
      return (
        <span className="inline-flex items-center gap-1 text-destructive">
          <CircleAlert {...common} aria-label="not delivered" /> Not delivered
        </span>
      );
  }
}

/** One message. Only messages that arrive while the panel is open animate in. */
const MessageItem = memo(function MessageItem({ m, showHeader }: { m: ChatMessage; showHeader: boolean }) {
  const ref = useRef<HTMLLIElement>(null);
  const mine = m.from === 'me';

  useGSAP(
    () => {
      if (reducedMotion() || Date.now() - m.ts > 2000) return;
      gsap.fromTo(ref.current, { opacity: 0, y: 6 }, { opacity: 1, y: 0, duration: 0.25, ease: 'power2.out', clearProps: 'transform,opacity' });
    },
    { scope: ref },
  );

  return (
    <li ref={ref} data-testid="message" className={cn('flex flex-col gap-1', mine ? 'items-end' : 'items-start', showHeader ? 'mt-3 first:mt-0' : 'mt-1')}>
      {showHeader && (
        <span className="px-1 text-[11px] text-muted-foreground">
          <span className={cn('font-medium', mine ? 'text-foreground' : 'font-mono text-foreground')}>{mine ? 'You' : m.peer}</span>
          <span className="tabular"> · {formatTime(m.ts)}</span>
        </span>
      )}
      {!showHeader && <span className="sr-only">{mine ? 'You' : m.peer}:</span>}
      <p
        className={cn(
          'bubble max-w-[85%] rounded-2xl px-3 py-2 text-sm leading-relaxed break-words whitespace-pre-wrap',
          mine ? 'rounded-br-md bg-primary text-primary-foreground' : 'rounded-bl-md border bg-elevated',
          m.status === 'failed' && 'opacity-70',
        )}
      >
        {m.text}
      </p>
      {mine && (
        <span className="flex items-center gap-1 px-1 text-[11px] text-subtle-foreground">
          <DeliveryStatus status={m.status} />
        </span>
      )}
    </li>
  );
});

export function ChatPanel({ className }: { className?: string }) {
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

  // Messages that arrive while the panel is hidden (the Chat tab on narrow screens) cannot be
  // scrolled into view, so re-pin when the list gets its size back. This also covers the list
  // shrinking when a mobile keyboard opens.
  useEffect(() => {
    const el = listRef.current;
    if (!el) return;
    const observer = new ResizeObserver(() => {
      if (stickToBottom.current && el.clientHeight > 0) el.scrollTop = el.scrollHeight;
    });
    observer.observe(el);
    return () => observer.disconnect();
  }, []);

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
    <section data-animate="column" aria-labelledby="chat-title" className={cn('flex min-h-0 flex-col', className)}>
      <PanelHeader title="Chat" id="chat-title" className="max-lg:sr-only">
        {peer && (
          <span className="flex min-w-0 items-center gap-1.5 text-xs text-muted-foreground">
            <StatusDot tone={connected ? 'online' : 'idle'} />
            <span className="truncate font-mono">{peer}</span>
            <span className="sr-only">{connected ? 'connected' : 'offline'}</span>
          </span>
        )}
      </PanelHeader>

      <ol
        ref={listRef}
        data-lenis-prevent
        data-testid="messages"
        aria-live="polite"
        aria-label="Messages"
        className="scroll-thin flex min-h-0 flex-1 flex-col overflow-y-auto px-4 py-4"
        onScroll={(e) => {
          const el = e.currentTarget;
          stickToBottom.current = el.scrollHeight - el.scrollTop - el.clientHeight < 40;
        }}
      >
        {messages.length === 0 ? (
          <li className="my-auto">
            <EmptyState icon={MessageSquare} title={connected ? 'No messages yet' : 'Chat opens when you connect'}>
              {connected ? 'Say hello. Chat stays responsive even during big transfers.' : 'Messages go directly to the person you are connected with.'}
            </EmptyState>
          </li>
        ) : (
          messages.map((m, i) => <MessageItem key={m.id} m={m} showHeader={i === 0 || messages[i - 1].from !== m.from || m.ts - messages[i - 1].ts > 5 * 60_000} />)
        )}
      </ol>

      <form onSubmit={send} className="flex shrink-0 items-end gap-2 border-t p-3">
        <label htmlFor="chat-input" className="sr-only">
          Message
        </label>
        <Textarea
          id="chat-input"
          data-testid="chat-input"
          rows={1}
          placeholder={connected ? 'Write a message…' : 'Connect to chat'}
          value={text}
          maxLength={MAX_CHAT_LENGTH}
          onChange={(e) => setText(e.target.value)}
          onKeyDown={onKey}
          disabled={!connected}
          enterKeyHint="send"
          className="max-h-32 min-h-9 resize-none py-2 text-sm"
        />
        <Button type="submit" size="icon" disabled={!connected || !text.trim()} aria-label="Send message" data-testid="chat-send" className="shrink-0">
          <SendHorizontal />
        </Button>
      </form>
      <p className="sr-only">Press Enter to send, Shift+Enter for a new line.</p>
    </section>
  );
}
