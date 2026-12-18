import { randomId } from '../lib/ids';
import { MAX_CHAT_LENGTH, type ControlMessage } from '../protocol/control';

/**
 * sending   – queued locally, not yet handed to the data channel
 * sent      – handed to the reliable, ordered data channel (SCTP retransmits until delivered or the link dies)
 * delivered – the peer's app acknowledged it (chat-ack)
 * failed    – could not be sent (no connection), or the link closed before the peer acknowledged it
 */
export type ChatStatus = 'sending' | 'sent' | 'delivered' | 'failed';

export interface ChatMessage {
  id: string;
  from: 'me' | 'peer';
  peer: string;
  text: string;
  ts: number;
  status: ChatStatus;
}

export const MAX_CHAT_HISTORY = 500;

/**
 * Chat over the control channel. Holds history for the current session; the list is
 * immutable (each change produces a new array) so React re-renders only when it changes.
 */
export class ChatService {
  private messages: ChatMessage[] = [];
  private readonly seen = new Set<string>();

  constructor(
    private readonly onChange: (messages: ChatMessage[]) => void,
    private readonly now: () => number = Date.now,
  ) {}

  get list(): ChatMessage[] {
    return this.messages;
  }

  reset(): void {
    this.messages = [];
    this.seen.clear();
    this.onChange(this.messages);
  }

  /** Sends a message. `send` returns false if the channel is not open. */
  send(text: string, peer: string, send: (msg: ControlMessage) => boolean): ChatMessage | null {
    const clean = text.replace(/\r\n/g, '\n').trim();
    if (!clean) return null;
    const body = clean.slice(0, MAX_CHAT_LENGTH);
    const msg: ChatMessage = { id: randomId(), from: 'me', peer, text: body, ts: this.now(), status: 'sending' };
    this.push(msg);
    const ok = send({ t: 'chat', id: msg.id, text: body, ts: msg.ts });
    this.setStatus(msg.id, ok ? 'sent' : 'failed');
    return msg;
  }

  /** Handles chat control messages. Returns false for anything else. */
  handle(msg: ControlMessage, peer: string, send: (msg: ControlMessage) => boolean): boolean {
    if (msg.t === 'chat') {
      // Always acknowledge, even duplicates, so the sender's status settles.
      send({ t: 'chat-ack', id: msg.id });
      if (this.seen.has(msg.id)) return true;
      this.seen.add(msg.id);
      // Use local receive time for ordering. The peer's clock may differ, and its timestamp
      // is untrusted input.
      this.push({ id: msg.id, from: 'peer', peer, text: msg.text, ts: this.now(), status: 'delivered' });
      return true;
    }
    if (msg.t === 'chat-ack') {
      const m = this.messages.find((x) => x.id === msg.id && x.from === 'me');
      if (m && m.status !== 'delivered') this.setStatus(msg.id, 'delivered');
      return true;
    }
    return false;
  }

  /** Link closed: messages never acknowledged cannot be confirmed any more. */
  markUnconfirmedFailed(): void {
    if (!this.messages.some((m) => m.from === 'me' && (m.status === 'sending' || m.status === 'sent'))) return;
    this.messages = this.messages.map((m) =>
      m.from === 'me' && (m.status === 'sending' || m.status === 'sent') ? { ...m, status: 'failed' } : m,
    );
    this.onChange(this.messages);
  }

  private push(msg: ChatMessage): void {
    this.seen.add(msg.id);
    const next = [...this.messages, msg];
    this.messages = next.length > MAX_CHAT_HISTORY ? next.slice(-MAX_CHAT_HISTORY) : next;
    this.onChange(this.messages);
  }

  private setStatus(id: string, status: ChatStatus): void {
    this.messages = this.messages.map((m) => (m.id === id ? { ...m, status } : m));
    this.onChange(this.messages);
  }
}
