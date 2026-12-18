import { execFileSync } from 'node:child_process';
import { afterEach, describe, expect, it } from 'vitest';
import WebSocket from 'ws';
import type { ServerMessage } from '../../shared/signaling';
import { loadConfig, type ServerConfig } from '../src/config';
import { startSignalingServer, type RunningServer } from '../src/server';
import { buildIceServers, turnRestCredential } from '../src/turn';

interface Client {
  ws: WebSocket;
  inbox: ServerMessage[];
  closed: { code: number } | null;
  send(msg: unknown): void;
  next<T extends ServerMessage['type']>(type: T, timeoutMs?: number): Promise<Extract<ServerMessage, { type: T }>>;
  close(): Promise<void>;
}

const servers: RunningServer[] = [];
const clients: Client[] = [];

afterEach(async () => {
  for (const c of clients.splice(0)) c.ws.terminate();
  for (const s of servers.splice(0)) await s.close();
});

async function startServer(overrides: Partial<Record<string, string>> = {}): Promise<{ url: string; config: ServerConfig; server: RunningServer }> {
  const config = loadConfig({ PORT: '0', HOST: '127.0.0.1', SERVER_SECRET: 'test-secret', ...overrides });
  const server = startSignalingServer(config);
  servers.push(server);
  const port = await server.listening;
  return { url: `ws://127.0.0.1:${port}/ws`, config, server };
}

async function connect(url: string, origin?: string): Promise<Client> {
  const ws = new WebSocket(url, origin ? { origin } : undefined);
  const inbox: ServerMessage[] = [];
  const waiters: Array<() => void> = [];
  const client: Client = {
    ws,
    inbox,
    closed: null,
    send: (msg) => ws.send(JSON.stringify(msg)),
    async next(type, timeoutMs = 3000) {
      const deadline = Date.now() + timeoutMs;
      for (;;) {
        const i = inbox.findIndex((m) => m.type === type);
        if (i >= 0) return inbox.splice(i, 1)[0] as never;
        if (Date.now() > deadline) throw new Error(`No "${type}" message; inbox: ${JSON.stringify(inbox)}`);
        await new Promise<void>((r) => {
          waiters.push(r);
          setTimeout(r, 50);
        });
      }
    },
    close: () =>
      new Promise((resolve) => {
        if (ws.readyState === ws.CLOSED) return resolve();
        ws.once('close', () => resolve());
        ws.close();
      }),
  };
  ws.on('message', (data) => {
    inbox.push(JSON.parse(data.toString()));
    waiters.splice(0).forEach((w) => w());
  });
  ws.on('close', (code) => {
    client.closed = { code };
    waiters.splice(0).forEach((w) => w());
  });
  clients.push(client);
  await new Promise<void>((resolve, reject) => {
    ws.once('open', () => resolve());
    ws.once('error', reject);
  });
  return client;
}

async function register(url: string, resume?: object) {
  const c = await connect(url);
  c.send({ type: 'hello', protocol: 1, ...(resume ? { resume } : {}) });
  const welcome = await c.next('welcome');
  return { c, welcome, id: welcome.peerId };
}

async function pairUp(url: string) {
  const a = await register(url);
  const b = await register(url);
  a.c.send({ type: 'connect-request', to: b.id });
  await b.c.next('incoming-request');
  b.c.send({ type: 'respond', to: a.id, accept: true });
  const pa = await a.c.next('paired');
  const pb = await b.c.next('paired');
  return { a, b, pa, pb };
}

describe('signaling server', () => {
  it('assigns a valid unique ID with a resume token and ICE servers', async () => {
    const { url } = await startServer();
    const a = await register(url);
    const b = await register(url);
    expect(a.id).toMatch(/^[a-z]{2,24}-[23456789abcdefghjkmnpqrstuvwxyz]{6}$/);
    expect(a.id).not.toBe(b.id);
    expect(a.welcome.resumeToken.length).toBeGreaterThan(20);
    expect(a.welcome.iceServers[0].urls[0]).toMatch(/^stun:/);
  });

  it('requires hello before anything else and rejects malformed messages', async () => {
    const { url } = await startServer();
    const c = await connect(url);
    c.send({ type: 'connect-request', to: 'falcon-222222' });
    expect((await c.next('error')).code).toBe('not-registered');
    c.ws.send('{not json');
    expect((await c.next('error')).code).toBe('bad-message');
    c.send({ type: 'hello', protocol: 1 });
    await c.next('welcome');
    c.send({ type: 'connect-request', to: '../../etc/passwd' });
    expect((await c.next('error')).code).toBe('bad-message');
    c.send({ type: 'signal', to: 'falcon-222222', payload: { kind: 'description', description: { type: 'offer', sdp: 'x'.repeat(60_000) } } });
    expect((await c.next('error')).code).toBe('bad-message');
  });

  it('refuses unsupported protocol versions', async () => {
    const { url } = await startServer();
    const c = await connect(url);
    c.send({ type: 'hello', protocol: 99 });
    expect((await c.next('error')).code).toBe('protocol-version');
  });

  it('runs the consent flow: request, accept, paired with fixed roles', async () => {
    const { url } = await startServer();
    const { a, b, pa, pb } = await pairUp(url);
    expect(pa).toEqual({ type: 'paired', peer: b.id, role: 'offerer' });
    expect(pb).toEqual({ type: 'paired', peer: a.id, role: 'answerer' });
    expect((await a.c.next('request-result')).outcome).toBe('accepted');
  });

  it('reports rejection, unavailable peers, busy peers and self-connects', async () => {
    const { url } = await startServer();
    const a = await register(url);
    const b = await register(url);
    a.c.send({ type: 'connect-request', to: b.id });
    await b.c.next('incoming-request');
    b.c.send({ type: 'respond', to: a.id, accept: false });
    expect((await a.c.next('request-result')).outcome).toBe('rejected');

    a.c.send({ type: 'connect-request', to: 'nobody-222222' });
    expect((await a.c.next('request-result')).outcome).toBe('unavailable');

    a.c.send({ type: 'connect-request', to: a.id });
    expect((await a.c.next('error')).code).toBe('self-connect');

    const { a: x, b: y } = await pairUp(url);
    a.c.send({ type: 'connect-request', to: x.id });
    expect((await a.c.next('request-result')).outcome).toBe('busy');
    void y;
  });

  it('prevents duplicate requests and cancels a pending one', async () => {
    const { url } = await startServer();
    const a = await register(url);
    const b = await register(url);
    a.c.send({ type: 'connect-request', to: b.id });
    await b.c.next('incoming-request');
    a.c.send({ type: 'connect-request', to: b.id });
    expect((await a.c.next('error')).code).toBe('request-pending');
    a.c.send({ type: 'cancel-request', to: b.id });
    expect((await b.c.next('request-cancelled')).from).toBe(a.id);
    b.c.send({ type: 'respond', to: a.id, accept: true });
    expect((await b.c.next('error')).code).toBe('unknown-request');
  });

  it('turns simultaneous mutual requests into one pairing with a single offerer', async () => {
    const { url } = await startServer();
    const a = await register(url);
    const b = await register(url);
    a.c.send({ type: 'connect-request', to: b.id });
    await b.c.next('incoming-request');
    b.c.send({ type: 'connect-request', to: a.id });
    const pa = await a.c.next('paired');
    const pb = await b.c.next('paired');
    expect([pa.role, pb.role].sort()).toEqual(['answerer', 'offerer']);
    expect(pa.role).toBe('offerer'); // a asked first
  });

  it('relays signals only between paired peers', async () => {
    const { url } = await startServer();
    const { a, b } = await pairUp(url);
    const outsider = await register(url);
    const payload = { kind: 'candidate', candidate: { candidate: 'candidate:1 1 udp 1 192.0.2.1 5000 typ host', sdpMid: '0', sdpMLineIndex: 0 } };
    a.c.send({ type: 'signal', to: b.id, payload });
    expect(await b.c.next('signal')).toEqual({ type: 'signal', from: a.id, payload });
    outsider.c.send({ type: 'signal', to: b.id, payload });
    expect((await outsider.c.next('error')).code).toBe('not-paired');
    await new Promise((r) => setTimeout(r, 100));
    expect(b.c.inbox.filter((m) => m.type === 'signal')).toHaveLength(0);
  });

  it('ends a session for both sides', async () => {
    const { url } = await startServer();
    const { a, b } = await pairUp(url);
    a.c.send({ type: 'end-session', with: b.id });
    expect(await b.c.next('session-ended')).toEqual({ type: 'session-ended', peer: a.id, reason: 'ended' });
    a.c.send({ type: 'signal', to: b.id, payload: { kind: 'restart-ice' } });
    expect((await a.c.next('error')).code).toBe('not-paired');
  });

  it('keeps ID and pairing when a client reconnects within the grace period', async () => {
    const { url } = await startServer();
    const { a, b } = await pairUp(url);
    await a.c.close();
    expect(await b.c.next('peer-presence')).toMatchObject({ peer: a.id, online: false });
    const again = await register(url, { peerId: a.id, token: a.welcome.resumeToken });
    expect(again.id).toBe(a.id);
    expect(again.welcome.resumed).toBe(true);
    expect(await b.c.next('peer-presence')).toMatchObject({ peer: a.id, online: true });
    again.c.send({ type: 'signal', to: b.id, payload: { kind: 'restart-ice' } });
    expect((await b.c.next('signal')).from).toBe(a.id);
  });

  it('rejects forged resume tokens', async () => {
    const { url } = await startServer();
    const a = await register(url);
    const thief = await register(url, { peerId: a.id, token: 'forged-token-forged-token' });
    expect(thief.id).not.toBe(a.id);
    expect(thief.welcome.resumed).toBe(false);
  });

  it('closes the older socket when the same ID is resumed elsewhere', async () => {
    const { url } = await startServer();
    const a = await register(url);
    const b = await register(url, { peerId: a.id, token: a.welcome.resumeToken });
    expect(b.id).toBe(a.id);
    await new Promise((r) => setTimeout(r, 100));
    expect(a.c.closed?.code).toBe(4001);
  });

  it('restores a session after a server restart when both peers claim it', async () => {
    const first = await startServer();
    const { a, b } = await pairUp(first.url);
    await first.server.close();
    servers.splice(servers.indexOf(first.server), 1);

    const second = await startServer(); // same SERVER_SECRET
    const a2 = await register(second.url, { peerId: a.id, token: a.welcome.resumeToken, sessionWith: b.id });
    const b2 = await register(second.url, { peerId: b.id, token: b.welcome.resumeToken, sessionWith: a.id });
    expect([a2.id, b2.id]).toEqual([a.id, b.id]);
    a2.c.send({ type: 'signal', to: b.id, payload: { kind: 'restart-ice' } });
    expect((await b2.c.next('signal')).from).toBe(a.id);
  });

  it('expires abandoned peers after the grace period and tells their partner', async () => {
    const { url } = await startServer({ RESUME_GRACE_MS: '1000' });
    const { a, b } = await pairUp(url);
    await a.c.close();
    expect(await b.c.next('session-ended', 3000)).toMatchObject({ peer: a.id, reason: 'peer-gone' });
    b.c.send({ type: 'connect-request', to: a.id });
    expect((await b.c.next('request-result')).outcome).toBe('unavailable');
  });

  it('expires unanswered requests', async () => {
    const { url } = await startServer({ REQUEST_TTL_MS: '1000' });
    const a = await register(url);
    const b = await register(url);
    a.c.send({ type: 'connect-request', to: b.id });
    await b.c.next('incoming-request');
    expect((await a.c.next('request-result', 3000)).outcome).toBe('timeout');
    expect((await b.c.next('request-cancelled')).from).toBe(a.id);
  });

  it('rate-limits connection requests and message floods', async () => {
    const { url } = await startServer({ REQUEST_BURST: '2', MESSAGE_BURST: '20', MESSAGE_RATE: '5' });
    const a = await register(url);
    for (let i = 0; i < 3; i++) {
      a.c.send({ type: 'connect-request', to: 'nobody-22222' + (i + 2) });
    }
    await a.c.next('request-result');
    await a.c.next('request-result');
    expect((await a.c.next('error')).code).toBe('rate-limited');

    const flood = await register(url);
    for (let i = 0; i < 40; i++) flood.c.send({ type: 'refresh-ice' });
    await new Promise((r) => setTimeout(r, 300));
    expect(flood.c.closed?.code).toBe(4029);
  });

  it('enforces the origin allow-list and per-IP connection cap', async () => {
    const { url } = await startServer({ ALLOWED_ORIGINS: 'https://sprintora.example', MAX_CONNECTIONS_PER_IP: '2' });
    await expect(connect(url, 'https://evil.example')).rejects.toThrow(/403/);
    await connect(url, 'https://sprintora.example');
    await connect(url, 'https://sprintora.example');
    await expect(connect(url, 'https://sprintora.example')).rejects.toThrow(/429/);
  });

  it('serves a health endpoint', async () => {
    const { url } = await startServer();
    await register(url);
    const res = await fetch(url.replace('ws://', 'http://').replace('/ws', '/healthz'));
    expect(await res.json()).toEqual({ ok: true, peers: 1, online: 1 });
  });
});

describe('TURN credentials', () => {
  it('issues TURN REST API credentials that match an independent HMAC implementation', () => {
    const config = loadConfig({
      TURN_URLS: 'turn:turn.example.com:3478,turns:turn.example.com:5349',
      TURN_SECRET: 's3cret',
      TURN_TTL_SECONDS: '3600',
    });
    const { iceServers, iceTtlSeconds } = buildIceServers(config, 'falcon-222222', 1_700_000_000_000);
    expect(iceTtlSeconds).toBe(3600);
    const turn = iceServers.find((s) => s.urls[0].startsWith('turn'))!;
    expect(turn.username).toBe('1700003600:falcon-222222');
    // Cross-check with OpenSSL, a separate implementation of HMAC-SHA1.
    let expected: string;
    try {
      expected = execFileSync('openssl', ['dgst', '-sha1', '-hmac', 's3cret', '-binary'], { input: turn.username })
        .toString('base64');
    } catch {
      expected = turnRestCredential('s3cret', turn.username); // OpenSSL not installed
    }
    expect(turn.credential).toBe(expected);
  });

  it('refuses half-configured TURN', () => {
    expect(() => loadConfig({ TURN_URLS: 'turn:x.example:3478' })).toThrow(/TURN_SECRET/);
    expect(() => loadConfig({ TURN_URLS: 'http://x', TURN_SECRET: 'a' })).toThrow(/turn:/);
  });
});
