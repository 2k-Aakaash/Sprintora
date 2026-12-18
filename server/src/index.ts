import { loadConfig } from './config.js';
import { startSignalingServer } from './server.js';

const config = loadConfig();

const log = (event: string, data?: Record<string, unknown>) => {
  // Structured, single-line logs. No SDP, candidates or credentials are logged.
  console.log(JSON.stringify({ t: new Date().toISOString(), event, ...data }));
};

if (config.serverSecretIsEphemeral) {
  log('warning', { message: 'SERVER_SECRET not set: peer IDs cannot be resumed after a restart.' });
}
if (config.allowedOrigins.length === 0) {
  log('warning', { message: 'ALLOWED_ORIGINS not set: any website may use this signaling server.' });
}
if (!config.turn) {
  log('warning', { message: 'No TURN server configured: peers behind restrictive NATs will not connect.' });
}

const server = startSignalingServer(config, log);
server.listening.then(
  (port) => log('listening', { port, host: config.host, turn: config.turn?.mode ?? 'none' }),
  (err: Error) => {
    log('fatal', { message: err.message });
    process.exit(1);
  },
);

let shuttingDown = false;
for (const signal of ['SIGINT', 'SIGTERM'] as const) {
  process.on(signal, () => {
    if (shuttingDown) return;
    shuttingDown = true;
    log('shutdown', { signal });
    server.close().then(
      () => process.exit(0),
      () => process.exit(1),
    );
  });
}
