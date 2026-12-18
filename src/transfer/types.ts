export type TransferDirection = 'outgoing' | 'incoming';

export type TransferState =
  /** Outgoing: waiting for the receiver to decide. Incoming: waiting for the local user. */
  | 'offered'
  /** Incoming: user accepted; preparing storage (e.g. save dialog open). */
  | 'preparing'
  | 'transferring'
  /** All blocks done; final whole-file verification in progress. */
  | 'verifying'
  | 'completed'
  | 'rejected'
  | 'cancelled'
  | 'failed';

export const TERMINAL_STATES: readonly TransferState[] = ['completed', 'rejected', 'cancelled', 'failed'];

export type SinkKind = 'opfs' | 'disk' | 'memory';

/** How the user chose to receive a file. `auto` = browser storage, falling back to memory. */
export type ReceiveMode = 'auto' | 'disk';

/** Immutable snapshot of one transfer for the UI. Contains no file data. */
export interface TransferView {
  id: string;
  direction: TransferDirection;
  peer: string;
  name: string;
  size: number;
  mime: string;
  state: TransferState;
  /** Bytes verified by the receiver (acknowledged, for the sender). */
  bytesDone: number;
  /** Bytes per second over the last few seconds. */
  speed: number;
  etaSeconds: number | null;
  createdAt: number;
  startedAt: number | null;
  finishedAt: number | null;
  error: string | null;
  sink: SinkKind | null;
  /** True when a completed incoming file can be saved with a download. */
  canSave: boolean;
  /** Retransmitted blocks (integrity failures recovered), for diagnostics. */
  retries: number;
}

/** The subset of RTCDataChannel the transfer engine uses (lets tests use a fake channel). */
export interface BulkChannelLike {
  readonly readyState: RTCDataChannelState;
  readonly bufferedAmount: number;
  bufferedAmountLowThreshold: number;
  send(data: Uint8Array): void;
  addEventListener(type: 'bufferedamountlow' | 'close', listener: () => void): void;
  addEventListener(type: 'message', listener: (event: MessageEvent) => void): void;
  removeEventListener(type: 'bufferedamountlow' | 'close', listener: () => void): void;
  removeEventListener(type: 'message', listener: (event: MessageEvent) => void): void;
}

/** Destination of an incoming file. Writes may arrive in any order (retransmitted blocks). */
export interface FileSink {
  readonly kind: SinkKind;
  write(offset: number, data: Uint8Array): Promise<void>;
  /** Commits the data and checks its size. Returns the stored file, or null if it was saved to disk. */
  finalize(expectedSize: number): Promise<Blob | null>;
  /** Discards partial data. Safe to call more than once. */
  abort(): Promise<void>;
  /** Deletes stored data after completion (user removed the entry, or the page is closing). */
  release(): Promise<void>;
}

export interface IncomingFileMeta {
  id: string;
  name: string;
  size: number;
  mime: string;
}

export type SinkFactory = (meta: IncomingFileMeta, mode: ReceiveMode) => Promise<FileSink>;

export class TransferError extends Error {
  constructor(
    readonly code: string,
    message: string,
  ) {
    super(message);
    this.name = 'TransferError';
  }
}
