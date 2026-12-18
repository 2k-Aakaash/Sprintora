import { randomBytes } from 'node:crypto';

export interface ServerConfig {
  port: number;
  host: string;
  /** Exact origins allowed to open a WebSocket. Empty = allow any (development only). */
  allowedOrigins: string[];
  /** Read the client IP from X-Forwarded-For (only behind a trusted reverse proxy). */
  trustProxy: boolean;
  /** HMAC key for resume tokens. Set it so IDs survive server restarts. */
  serverSecret: string;
  serverSecretIsEphemeral: boolean;
  stunUrls: string[];
  turn: TurnConfig | null;
  limits: {
    maxPeers: number;
    maxConnectionsPerIp: number;
    /** Sustained messages/second per socket and burst size. */
    messageRate: number;
    messageBurst: number;
    /** Connect requests per minute per socket and burst size. */
    requestsPerMinute: number;
    requestBurst: number;
    maxPendingIncoming: number;
  };
  timing: {
    requestTtlMs: number;
    resumeGraceMs: number;
    heartbeatMs: number;
  };
}

export type TurnConfig =
  | { mode: 'rest'; urls: string[]; secret: string; ttlSeconds: number }
  | { mode: 'static'; urls: string[]; username: string; credential: string };

function list(value: string | undefined): string[] {
  return (value ?? '')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
}

function int(value: string | undefined, fallback: number, min = 0): number {
  if (value === undefined || value.trim() === '') return fallback;
  const n = Number(value);
  if (!Number.isInteger(n) || n < min) {
    throw new Error(`Invalid integer configuration value: "${value}"`);
  }
  return n;
}

const DEFAULT_STUN = ['stun:stun.l.google.com:19302', 'stun:stun1.l.google.com:19302'];

export function loadConfig(env: NodeJS.ProcessEnv = process.env): ServerConfig {
  const turnUrls = list(env.TURN_URLS);
  let turn: TurnConfig | null = null;
  if (turnUrls.length > 0) {
    for (const u of turnUrls) {
      if (!/^turns?:/.test(u)) throw new Error(`TURN_URLS entry must start with turn: or turns: (${u})`);
    }
    if (env.TURN_SECRET) {
      turn = {
        mode: 'rest',
        urls: turnUrls,
        secret: env.TURN_SECRET,
        ttlSeconds: int(env.TURN_TTL_SECONDS, 6 * 3600, 60),
      };
    } else if (env.TURN_USERNAME && env.TURN_CREDENTIAL) {
      turn = {
        mode: 'static',
        urls: turnUrls,
        username: env.TURN_USERNAME,
        credential: env.TURN_CREDENTIAL,
      };
    } else {
      throw new Error('TURN_URLS is set but neither TURN_SECRET nor TURN_USERNAME/TURN_CREDENTIAL is.');
    }
  }

  const stunUrls = env.STUN_URLS === undefined ? DEFAULT_STUN : list(env.STUN_URLS);
  for (const u of stunUrls) {
    if (!/^stuns?:/.test(u)) throw new Error(`STUN_URLS entry must start with stun: (${u})`);
  }

  return {
    port: int(env.PORT, 8787),
    host: env.HOST ?? '0.0.0.0',
    allowedOrigins: list(env.ALLOWED_ORIGINS),
    trustProxy: env.TRUST_PROXY === 'true' || env.TRUST_PROXY === '1',
    serverSecret: env.SERVER_SECRET || randomBytes(32).toString('hex'),
    serverSecretIsEphemeral: !env.SERVER_SECRET,
    stunUrls,
    turn,
    limits: {
      maxPeers: int(env.MAX_PEERS, 10_000, 1),
      maxConnectionsPerIp: int(env.MAX_CONNECTIONS_PER_IP, 20, 1),
      messageRate: int(env.MESSAGE_RATE, 30, 1),
      messageBurst: int(env.MESSAGE_BURST, 200, 1),
      requestsPerMinute: int(env.REQUESTS_PER_MINUTE, 10, 1),
      requestBurst: int(env.REQUEST_BURST, 5, 1),
      maxPendingIncoming: int(env.MAX_PENDING_INCOMING, 10, 1),
    },
    timing: {
      requestTtlMs: int(env.REQUEST_TTL_MS, 60_000, 1000),
      resumeGraceMs: int(env.RESUME_GRACE_MS, 60_000, 1000),
      heartbeatMs: int(env.HEARTBEAT_MS, 25_000, 1000),
    },
  };
}
