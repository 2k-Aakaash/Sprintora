import { createServer, type IncomingMessage, type Server } from 'node:http';
import { WebSocketServer, type WebSocket } from 'ws';
import type { PeerId } from '../../shared/peerId.js';
import {
  parseClientMessage,
  SIGNALING_LIMITS,
  SIGNALING_PROTOCOL_VERSION,
  type ServerMessage,
} from '../../shared/signaling.js';
import type { ServerConfig } from './config.js';
import { ConnectionCounter, TokenBucket } from './rateLimit.js';
import { CLOSE_CODES, Registry, type ClientSocket } from './registry.js';
import { buildIceServers } from './turn.js';

export interface RunningServer {
  http: Server;
  registry: Registry;
  /** Resolves with the bound port. */
  listening: Promise<number>;
  close(): Promise<void>;
}

type Logger = (event: string, data?: Record<string, unknown>) => void;

export function startSignalingServer(config: ServerConfig, log: Logger = () => {}): RunningServer {
  const registry = new Registry({
    serverSecret: config.serverSecret,
    maxPeers: config.limits.maxPeers,
    maxPendingIncoming: config.limits.maxPendingIncoming,
    requestTtlMs: config.timing.requestTtlMs,
    resumeGraceMs: config.timing.resumeGraceMs,
    iceServersFor: (peerId) => buildIceServers(config, peerId),
    log,
  });
  const perIp = new ConnectionCounter(config.limits.maxConnectionsPerIp);

  const http = createServer((req, res) => {
    const path = (req.url ?? '/').split('?')[0];
    if (path === '/healthz') {
      res.writeHead(200, { 'content-type': 'application/json', 'cache-control': 'no-store' });
      res.end(JSON.stringify({ ok: true, peers: registry.size, online: registry.onlineCount }));
      return;
    }
    res.writeHead(404, { 'content-type': 'text/plain' });
    res.end('Sprintora signaling service. Connect with a WebSocket to /ws.\n');
  });

  const wss = new WebSocketServer({
    noServer: true,
    maxPayload: SIGNALING_LIMITS.maxMessageBytes,
    perMessageDeflate: false,
  });

  const clientIp = (req: IncomingMessage): string => {
    if (config.trustProxy) {
      const fwd = req.headers['x-forwarded-for'];
      const first = (Array.isArray(fwd) ? fwd[0] : fwd)?.split(',')[0]?.trim();
      if (first) return first;
    }
    return req.socket.remoteAddress ?? 'unknown';
  };

  const originAllowed = (origin: string | undefined): boolean =>
    config.allowedOrigins.length === 0 || (origin !== undefined && config.allowedOrigins.includes(origin));

  http.on('upgrade', (req, socket, head) => {
    const path = (req.url ?? '/').split('?')[0];
    const reject = (status: number, text: string) => {
      socket.write(`HTTP/1.1 ${status} ${text}\r\nConnection: close\r\n\r\n`);
      socket.destroy();
    };
    if (path !== '/ws') return reject(404, 'Not Found');
    if (!originAllowed(req.headers.origin)) {
      log('origin-rejected', { origin: req.headers.origin });
      return reject(403, 'Forbidden');
    }
    const ip = clientIp(req);
    if (!perIp.tryAcquire(ip)) {
      log('ip-limit', { ip });
      return reject(429, 'Too Many Requests');
    }
    wss.handleUpgrade(req, socket, head, (ws) => {
      ws.once('close', () => perIp.release(ip));
      onConnection(ws);
    });
  });

  const alive = new WeakMap<WebSocket, boolean>();

  function onConnection(ws: WebSocket): void {
    alive.set(ws, true);
    ws.on('pong', () => alive.set(ws, true));

    const messages = new TokenBucket(config.limits.messageBurst, config.limits.messageRate);
    const requests = new TokenBucket(config.limits.requestBurst, config.limits.requestsPerMinute / 60);
    let peerId: PeerId | null = null;

    const handle: ClientSocket = {
      send(message: ServerMessage) {
        if (ws.readyState === ws.OPEN) ws.send(JSON.stringify(message));
      },
      close(code, reason) {
        ws.close(code, reason);
      },
    };

    ws.on('message', (data, isBinary) => {
      if (!messages.take()) {
        handle.send({ type: 'error', code: 'rate-limited', message: 'Too many messages.' });
        ws.close(CLOSE_CODES.rateLimited, 'Rate limited');
        return;
      }
      if (isBinary) {
        handle.send({ type: 'error', code: 'bad-message', message: 'Binary frames are not accepted.' });
        return;
      }
      const msg = parseClientMessage(data.toString());
      if (!msg) {
        handle.send({ type: 'error', code: 'bad-message', message: 'Malformed or invalid message.' });
        return;
      }
      if (peerId === null) {
        if (msg.type !== 'hello') {
          handle.send({ type: 'error', code: 'not-registered', message: 'Send hello first.' });
          return;
        }
        if (msg.protocol !== SIGNALING_PROTOCOL_VERSION) {
          handle.send({
            type: 'error',
            code: 'protocol-version',
            message: `Unsupported protocol ${msg.protocol}; server speaks ${SIGNALING_PROTOCOL_VERSION}.`,
          });
          ws.close(CLOSE_CODES.badProtocol, 'Protocol version');
          return;
        }
        peerId = registry.register(handle, msg);
        return;
      }
      if (msg.type === 'connect-request' && !requests.take()) {
        handle.send({ type: 'error', code: 'rate-limited', message: 'Too many connection requests. Wait a moment.' });
        return;
      }
      registry.handle(peerId, msg);
    });

    ws.on('close', () => {
      if (peerId) registry.disconnect(peerId, handle);
    });
    ws.on('error', (err) => log('socket-error', { message: err.message }));
  }

  // Liveness: terminate sockets that miss a pong so their peers enter the grace period.
  const heartbeat = setInterval(() => {
    for (const ws of wss.clients) {
      if (alive.get(ws) === false) {
        ws.terminate();
        continue;
      }
      alive.set(ws, false);
      ws.ping();
    }
  }, config.timing.heartbeatMs);

  const listening = new Promise<number>((resolve, reject) => {
    http.once('error', reject);
    http.listen(config.port, config.host, () => {
      const addr = http.address();
      resolve(typeof addr === 'object' && addr ? addr.port : config.port);
    });
  });

  return {
    http,
    registry,
    listening,
    async close() {
      clearInterval(heartbeat);
      for (const ws of wss.clients) ws.terminate();
      registry.dispose();
      await new Promise<void>((resolve) => wss.close(() => resolve()));
      await new Promise<void>((resolve) => http.close(() => resolve()));
    },
  };
}
