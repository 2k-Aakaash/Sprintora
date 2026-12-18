/**
 * Runtime configuration. Values come from VITE_* variables, which are compiled into the public
 * bundle. Nothing here is secret: TURN credentials come from the signaling server at runtime.
 */

const MiB = 1024 * 1024;

function num(value: string | undefined, fallback: number, min: number, max: number): number {
  const n = Number(value);
  if (value === undefined || value === '' || !Number.isFinite(n)) return fallback;
  return Math.min(max, Math.max(min, n));
}

function list(value: string | undefined): string[] {
  return (value ?? '')
    .split(',')
    .map((s) => s.trim())
    .filter((s) => /^stuns?:/.test(s));
}

function defaultSignalingUrl(): string {
  if (typeof location === 'undefined') return 'ws://localhost:8787/ws';
  const secure = location.protocol === 'https:';
  if (import.meta.env?.DEV) {
    return `${secure ? 'wss' : 'ws'}://${location.hostname}:8787/ws`;
  }
  return `${secure ? 'wss' : 'ws'}://${location.host}/ws`;
}

function relayForcedByUrl(): boolean {
  if (typeof location === 'undefined') return false;
  return new URLSearchParams(location.search).get('relay') === '1';
}

const env: Record<string, string | undefined> = import.meta.env ?? {};

export const config = {
  signalingUrl: env.VITE_SIGNALING_URL || defaultSignalingUrl(),
  extraStunUrls: list(env.VITE_STUN_URLS),
  /** `?relay=1` in the page URL forces TURN for manual relay testing. */
  iceTransportPolicy: (env.VITE_ICE_TRANSPORT_POLICY === 'relay' || relayForcedByUrl()
    ? 'relay'
    : 'all') as RTCIceTransportPolicy,
  maxFileSize: num(env.VITE_MAX_FILE_SIZE_MB, 16384, 1, 1024 * 1024) * MiB,
  memoryReceiveLimit: num(env.VITE_MEMORY_RECEIVE_LIMIT_MB, 512, 16, 4096) * MiB,
  preferredChunkSize: num(env.VITE_CHUNK_SIZE_KB, 64, 4, 240) * 1024,
  /** `?debug=1` logs connection diagnostics (candidate types, states) to the console. */
  debug: typeof location !== 'undefined' && new URLSearchParams(location.search).get('debug') === '1',
} as const;

export type AppConfig = typeof config;
