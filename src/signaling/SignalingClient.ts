import { Emitter } from '../lib/emitter';
import type { PeerId } from '../../shared/peerId';
import {
  parseServerMessage,
  SIGNALING_PROTOCOL_VERSION,
  type ClientMessage,
  type ServerMessage,
} from '../../shared/signaling';

export type SignalingStatus = 'connecting' | 'online' | 'reconnecting' | 'error';

type Welcome = Extract<ServerMessage, { type: 'welcome' }>;

interface SignalingEvents extends Record<string, unknown> {
  status: { status: SignalingStatus; error?: string };
  welcome: Welcome;
  message: ServerMessage;
}

interface ResumeState {
  peerId: PeerId;
  token: string;
}

const RESUME_KEY = 'sprintora.resume';
/** Close code the server uses when another connection took over this ID. */
const CLOSE_REPLACED = 4001;
const CLOSE_PROTOCOL = 4002;

export interface SignalingClientOptions {
  url: string;
  /** Returns the peer we are in a session with, so the server can restore it after a restart. */
  currentSessionPeer: () => PeerId | null;
  storage?: Pick<Storage, 'getItem' | 'setItem' | 'removeItem'> | null;
  WebSocketImpl?: typeof WebSocket;
}

/**
 * WebSocket signaling client.
 *
 * - Reconnects with exponential backoff and jitter (1 s up to 30 s), and immediately when
 *   the browser reports it is back online.
 * - Resumes the same peer ID with the token issued by the server (kept in sessionStorage,
 *   so it is per-tab and survives reloads but not tab close).
 * - Validates every server message before emitting it.
 */
export class SignalingClient extends Emitter<SignalingEvents> {
  private ws: WebSocket | null = null;
  private attempt = 0;
  private retryTimer: ReturnType<typeof setTimeout> | null = null;
  private stopped = false;
  private _status: SignalingStatus = 'connecting';
  private _peerId: PeerId | null = null;
  private readonly storage: SignalingClientOptions['storage'];
  private readonly WS: typeof WebSocket;

  constructor(private readonly opts: SignalingClientOptions) {
    super();
    this.storage = opts.storage === undefined ? safeSessionStorage() : opts.storage;
    this.WS = opts.WebSocketImpl ?? WebSocket;
  }

  get status(): SignalingStatus {
    return this._status;
  }

  get peerId(): PeerId | null {
    return this._peerId;
  }

  get isOnline(): boolean {
    return this._status === 'online';
  }

  start(): void {
    this.stopped = false;
    if (typeof window !== 'undefined') window.addEventListener('online', this.onBrowserOnline);
    this.open();
  }

  stop(): void {
    this.stopped = true;
    if (typeof window !== 'undefined') window.removeEventListener('online', this.onBrowserOnline);
    if (this.retryTimer) clearTimeout(this.retryTimer);
    this.retryTimer = null;
    const ws = this.ws;
    this.ws = null;
    if (ws) {
      ws.onopen = ws.onmessage = ws.onclose = ws.onerror = null;
      ws.close(1000, 'Client closing');
    }
  }

  /** Sends a message if the socket is open. Returns false if it could not be sent. */
  send(message: ClientMessage): boolean {
    if (!this.ws || this.ws.readyState !== this.WS.OPEN || this._status !== 'online') return false;
    this.ws.send(JSON.stringify(message));
    return true;
  }

  private open(): void {
    if (this.stopped) return;
    this.setStatus(this.attempt === 0 && !this._peerId ? 'connecting' : 'reconnecting');
    let ws: WebSocket;
    try {
      ws = new this.WS(this.opts.url);
    } catch (err) {
      this.setStatus('error', `Invalid signaling URL: ${(err as Error).message}`);
      return;
    }
    this.ws = ws;

    ws.onopen = () => {
      const resume = this.loadResume();
      const sessionWith = this.opts.currentSessionPeer();
      ws.send(
        JSON.stringify({
          type: 'hello',
          protocol: SIGNALING_PROTOCOL_VERSION,
          ...(resume ? { resume: { ...resume, ...(sessionWith ? { sessionWith } : {}) } } : {}),
        } satisfies ClientMessage),
      );
    };

    ws.onmessage = (event) => {
      if (typeof event.data !== 'string') return;
      const msg = parseServerMessage(event.data);
      if (!msg) {
        console.warn('[sprintora] ignored invalid signaling message');
        return;
      }
      if (msg.type === 'welcome') {
        this.attempt = 0;
        this._peerId = msg.peerId;
        this.saveResume({ peerId: msg.peerId, token: msg.resumeToken });
        this.setStatus('online');
        this.emit('welcome', msg);
        return;
      }
      if (msg.type === 'error' && msg.code === 'protocol-version') {
        this.stopped = true;
        this.setStatus('error', 'This version of Sprintora is out of date. Reload the page.');
        return;
      }
      this.emit('message', msg);
    };

    ws.onerror = () => {
      // The close event that always follows carries the details; nothing to do here.
    };

    ws.onclose = (event) => {
      if (this.ws !== ws) return;
      this.ws = null;
      if (event.code === CLOSE_REPLACED) {
        // Another tab or connection resumed our ID; take a fresh one instead of fighting over it.
        this.clearResume();
        this._peerId = null;
      }
      if (event.code === CLOSE_PROTOCOL) {
        this.stopped = true;
        this.setStatus('error', 'Signaling protocol mismatch. Reload the page.');
        return;
      }
      this.scheduleReconnect();
    };
  }

  private scheduleReconnect(): void {
    if (this.stopped) return;
    this.setStatus('reconnecting');
    const base = Math.min(30_000, 1000 * 2 ** Math.min(this.attempt, 5));
    const delay = base / 2 + Math.random() * (base / 2);
    this.attempt++;
    this.retryTimer = setTimeout(() => {
      this.retryTimer = null;
      this.open();
    }, delay);
  }

  private onBrowserOnline = (): void => {
    if (this.stopped || this.ws) return;
    if (this.retryTimer) clearTimeout(this.retryTimer);
    this.retryTimer = null;
    this.attempt = 0;
    this.open();
  };

  private setStatus(status: SignalingStatus, error?: string): void {
    this._status = status;
    this.emit('status', { status, error });
  }

  private loadResume(): ResumeState | null {
    try {
      const raw = this.storage?.getItem(RESUME_KEY);
      if (!raw) return null;
      const v = JSON.parse(raw) as Partial<ResumeState>;
      return typeof v.peerId === 'string' && typeof v.token === 'string'
        ? { peerId: v.peerId, token: v.token }
        : null;
    } catch {
      return null;
    }
  }

  private saveResume(state: ResumeState): void {
    try {
      this.storage?.setItem(RESUME_KEY, JSON.stringify(state));
    } catch {
      // Storage can be unavailable (privacy modes); resume is a convenience only.
    }
  }

  private clearResume(): void {
    try {
      this.storage?.removeItem(RESUME_KEY);
    } catch {
      /* see saveResume */
    }
  }
}

function safeSessionStorage(): Storage | null {
  try {
    return typeof sessionStorage !== 'undefined' ? sessionStorage : null;
  } catch {
    return null;
  }
}
