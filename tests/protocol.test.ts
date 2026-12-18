import { describe, expect, it } from 'vitest';
import { ChatService } from '../src/chat/ChatService';
import { sanitizeFilename, sanitizeMimeType } from '../src/lib/filename';
import { formatBytes, formatDuration } from '../src/lib/format';
import { encodeControlMessage, parseControlMessage, type ControlMessage } from '../src/protocol/control';
import { decodeFrame, encodeBlockEndFrame, encodeChunkFrame, FRAME_BLOCK_END, FRAME_CHUNK } from '../src/protocol/frames';
import { buildRtcConfiguration, hasTurn } from '../src/rtc/iceConfig';
import { selectRoute } from '../src/rtc/stats';
import { chooseBlockSize, chooseChunkSize, TransferGeometry } from '../src/transfer/constants';
import { normalizePeerId } from '../shared/peerId';
import { parseClientMessage, parseServerMessage } from '../shared/signaling';

const ID = 'a1'.repeat(16);

describe('binary frames', () => {
  it('round-trips chunk and block-end frames', () => {
    const payload = new Uint8Array([1, 2, 3, 250]);
    const chunk = decodeFrame(encodeChunkFrame(0xfffffffe, 123456, payload).slice().buffer)!;
    expect(chunk).toMatchObject({ type: FRAME_CHUNK, stream: 0xfffffffe, index: 123456 });
    expect([...(chunk as { payload: Uint8Array }).payload]).toEqual([1, 2, 3, 250]);

    const hash = new Uint8Array(32).map((_, i) => i);
    const end = decodeFrame(encodeBlockEndFrame(7, 9, hash).slice().buffer)!;
    expect(end).toMatchObject({ type: FRAME_BLOCK_END, stream: 7, index: 9 });
    expect([...(end as { hash: Uint8Array }).hash]).toEqual([...hash]);
  });

  it('rejects malformed frames', () => {
    expect(decodeFrame(new ArrayBuffer(3))).toBeNull();
    expect(decodeFrame(new Uint8Array([1, 0, 0, 0, 1, 0, 0, 0, 0]).buffer)).toBeNull(); // empty chunk
    expect(decodeFrame(new Uint8Array(20).fill(0).map((_, i) => (i === 0 ? 2 : 0)).buffer)).toBeNull(); // short block-end
    expect(decodeFrame(new Uint8Array(20).fill(5).buffer)).toBeNull(); // unknown type
    expect(decodeFrame('text' as unknown as ArrayBuffer)).toBeNull();
  });
});

describe('control protocol validation', () => {
  const valid: ControlMessage[] = [
    { t: 'hello', v: 1, app: 'sprintora' },
    { t: 'chat', id: ID, text: 'hi', ts: 1 },
    { t: 'file-offer', id: ID, stream: 1, name: 'a.txt', size: 10, mime: 'text/plain', lastModified: 0, chunkSize: 65536, blockSize: 1048576 },
    { t: 'file-ack', id: ID, blocks: [0, 1, 2] },
    { t: 'file-nack', id: ID, block: 4, reason: 'corrupt' },
    { t: 'file-end', id: ID, digest: 'f'.repeat(64) },
    { t: 'hello', v: 1, app: 'sprintora', media: true },
    { t: 'call-invite', id: ID, kind: 'video' },
    { t: 'call-invite', id: ID, kind: 'audio' },
    { t: 'call-accept', id: ID, video: false },
    { t: 'call-reject', id: ID, reason: 'busy' },
    { t: 'call-cancel', id: ID },
    { t: 'call-end', id: ID },
    { t: 'media-state', mic: true, cam: false, screen: true },
  ];
  it('accepts well-formed messages', () => {
    for (const m of valid) expect(parseControlMessage(encodeControlMessage(m))).toEqual(m);
  });

  it.each([
    ['not json', '{'],
    ['array', '[]'],
    ['unknown type', JSON.stringify({ t: 'exec', cmd: 'rm' })],
    ['bad id', JSON.stringify({ t: 'chat', id: '<script>', text: 'x', ts: 1 })],
    ['empty chat', JSON.stringify({ t: 'chat', id: ID, text: '', ts: 1 })],
    ['huge chat', JSON.stringify({ t: 'chat', id: ID, text: 'x'.repeat(5000), ts: 1 })],
    ['negative size', JSON.stringify({ ...valid[2], size: -1 })],
    ['fractional size', JSON.stringify({ ...valid[2], size: 1.5 })],
    ['chunk too big', JSON.stringify({ ...valid[2], chunkSize: 10_000_000, blockSize: 10_000_000 })],
    ['block not multiple of chunk', JSON.stringify({ ...valid[2], blockSize: 100_000 })],
    ['stream zero', JSON.stringify({ ...valid[2], stream: 0 })],
    ['ack with strings', JSON.stringify({ t: 'file-ack', id: ID, blocks: ['1'] })],
    ['empty ack', JSON.stringify({ t: 'file-ack', id: ID, blocks: [] })],
    ['bad digest', JSON.stringify({ t: 'file-end', id: ID, digest: 'xyz' })],
    ['non-string input', 42],
    ['hello with non-boolean media', JSON.stringify({ t: 'hello', v: 1, app: 'sprintora', media: 'yes' })],
    ['call of unknown kind', JSON.stringify({ t: 'call-invite', id: ID, kind: 'hologram' })],
    ['call with bad id', JSON.stringify({ t: 'call-end', id: '../x' })],
    ['accept without video flag', JSON.stringify({ t: 'call-accept', id: ID })],
    ['reject with free-text reason', JSON.stringify({ t: 'call-reject', id: ID, reason: '<b>no</b>' })],
    ['media-state with strings', JSON.stringify({ t: 'media-state', mic: 'on', cam: false, screen: false })],
  ])('rejects %s', (_label, raw) => {
    expect(parseControlMessage(raw)).toBeNull();
  });

  it('drops unknown fields from call messages', () => {
    const parsed = parseControlMessage(JSON.stringify({ t: 'call-invite', id: ID, kind: 'audio', html: '<img>' }));
    expect(parsed).toEqual({ t: 'call-invite', id: ID, kind: 'audio' });
  });

  it('rejects oversized raw messages before parsing', () => {
    expect(parseControlMessage('{"t":"bye","pad":"' + 'x'.repeat(70_000) + '"}')).toBeNull();
  });
});

describe('signaling validation', () => {
  it('accepts valid client messages and rejects invalid ones', () => {
    expect(parseClientMessage(JSON.stringify({ type: 'connect-request', to: 'falcon-7k3m9q' }))).not.toBeNull();
    expect(parseClientMessage(JSON.stringify({ type: 'connect-request', to: 'Falcon-7k3m9q' }))).toBeNull();
    expect(parseClientMessage(JSON.stringify({ type: 'connect-request', to: 'falcon-0000o1' }))).toBeNull();
    expect(parseClientMessage(JSON.stringify({ type: 'signal', to: 'falcon-7k3m9q', payload: { kind: 'evil' } }))).toBeNull();
    expect(parseClientMessage(JSON.stringify({ type: 'hello', protocol: 1, resume: { peerId: 'x', token: 't' } }))).toBeNull();
  });

  it('client rejects server messages carrying non-ICE URLs', () => {
    const welcome = { type: 'welcome', peerId: 'falcon-7k3m9q', resumeToken: 'tok', resumed: false, iceTtlSeconds: null };
    expect(parseServerMessage(JSON.stringify({ ...welcome, iceServers: [{ urls: ['stun:stun.example.org'] }] }))).not.toBeNull();
    expect(parseServerMessage(JSON.stringify({ ...welcome, iceServers: [{ urls: ['https://evil.example'] }] }))).toBeNull();
  });
});

describe('peer IDs', () => {
  it('normalizes pasted input and invite links', () => {
    expect(normalizePeerId('  Falcon-7K3M9Q ')).toBe('falcon-7k3m9q');
    expect(normalizePeerId('https://sprintora.app/?connect=nova-abcdef')).toBe('nova-abcdef');
    expect(normalizePeerId('nova abcdef')).toBeNull();
    expect(normalizePeerId('')).toBeNull();
  });
});

describe('filename and MIME sanitization', () => {
  it.each([
    ['../../etc/passwd', 'passwd'],
    ['C:\\Windows\\system32\\evil.dll', 'evil.dll'],
    ['.bashrc', 'bashrc'],
    ['report.pdf. ', 'report.pdf'],
    ['CON', '_CON'],
    ['nul.txt', '_nul.txt'],
    ['a<b>c:d"e|f?g*h.txt', 'a_b_c_d_e_f_g_h.txt'],
    ['invoice\u202Efdp.exe', 'invoicefdp.exe'],
    ['tab\tand\nnewline.txt', 'tabandnewline.txt'],
    ['', 'file'],
    ['....', 'file'],
    ['photo.JPG', 'photo.JPG'],
  ])('%j -> %j', (input, expected) => {
    expect(sanitizeFilename(input)).toBe(expected);
  });

  it('caps long names and keeps the extension', () => {
    const name = sanitizeFilename('x'.repeat(500) + '.tar.gz');
    expect(name.length).toBeLessThanOrEqual(200);
    expect(name.endsWith('.gz')).toBe(true);
  });

  it('normalizes MIME types', () => {
    expect(sanitizeMimeType('Image/PNG')).toBe('image/png');
    expect(sanitizeMimeType('text/html; charset=utf-8')).toBe('text/html');
    expect(sanitizeMimeType('')).toBe('application/octet-stream');
    expect(sanitizeMimeType('not a mime')).toBe('application/octet-stream');
    expect(sanitizeMimeType(42)).toBe('application/octet-stream');
  });
});

describe('transfer geometry', () => {
  it('chooses chunk sizes within the message size limit', () => {
    expect(chooseChunkSize(65536, 262144)).toBe(65536);
    expect(chooseChunkSize(65536, 65536)).toBe(65527);
    expect(chooseChunkSize(65536, null)).toBe(16375);
    expect(chooseBlockSize(65536, 1048576)).toBe(1048576);
    expect(chooseBlockSize(16375, 1048576) % 16375).toBe(0);
  });

  it('computes block and chunk boundaries', () => {
    const g = new TransferGeometry(1048576 * 2 + 10, 65536, 1048576);
    expect(g.totalBlocks).toBe(3);
    expect(g.totalChunks).toBe(33);
    expect(g.blockLength(2)).toBe(10);
    expect(g.chunksInBlock(2)).toBe(1);
    expect(g.chunkLength(32)).toBe(10);
    expect(g.blockOfChunk(16)).toBe(1);
    const empty = new TransferGeometry(0, 65536, 1048576);
    expect([empty.totalBlocks, empty.totalChunks]).toEqual([0, 0]);
  });
});

describe('route classification from getStats()', () => {
  const report = (entries: Array<Record<string, unknown>>) =>
    ({ forEach: (cb: (r: unknown) => void) => entries.forEach(cb) }) as unknown as RTCStatsReport;

  it('Chromium-style transport.selectedCandidatePairId', () => {
    const r = selectRoute(report([
      { id: 'T', type: 'transport', selectedCandidatePairId: 'P' },
      { id: 'P', type: 'candidate-pair', localCandidateId: 'L', remoteCandidateId: 'R', currentRoundTripTime: 0.042 },
      { id: 'L', type: 'local-candidate', candidateType: 'srflx', protocol: 'udp' },
      { id: 'R', type: 'remote-candidate', candidateType: 'host' },
    ]));
    expect(r).toMatchObject({ kind: 'direct-nat', rttMs: 42, protocol: 'udp' });
  });

  it('Firefox-style selected pair, relayed', () => {
    const r = selectRoute(report([
      { id: 'P', type: 'candidate-pair', selected: true, localCandidateId: 'L', remoteCandidateId: 'R' },
      { id: 'L', type: 'local-candidate', candidateType: 'relay', protocol: 'udp', relayProtocol: 'tcp' },
      { id: 'R', type: 'remote-candidate', candidateType: 'srflx' },
    ]));
    expect(r).toMatchObject({ kind: 'relay', relayProtocol: 'tcp' });
  });

  it('host to host is direct LAN; no pair yields null', () => {
    const r = selectRoute(report([
      { id: 'P', type: 'candidate-pair', nominated: true, state: 'succeeded', localCandidateId: 'L', remoteCandidateId: 'R' },
      { id: 'L', type: 'local-candidate', candidateType: 'host' },
      { id: 'R', type: 'remote-candidate', candidateType: 'host' },
    ]));
    expect(r?.kind).toBe('direct-lan');
    expect(selectRoute(report([]))).toBeNull();
  });
});

describe('ICE configuration', () => {
  it('merges server-issued servers with extra STUN and detects TURN', () => {
    const cfg = buildRtcConfiguration(
      [{ urls: ['stun:a.example:3478'] }, { urls: ['turn:t.example:3478'], username: 'u', credential: 'c' }],
      ['stun:a.example:3478', 'stun:b.example:3478'],
      'all',
    );
    expect(cfg.iceServers).toHaveLength(3);
    expect(cfg.iceServers![2].urls).toEqual(['stun:b.example:3478']);
    expect(hasTurn(cfg)).toBe(true);
    expect(hasTurn(buildRtcConfiguration([{ urls: ['stun:x.example'] }], [], 'all'))).toBe(false);
  });
});

describe('chat service', () => {
  it('tracks sending → sent → delivered and dedupes incoming messages', () => {
    let list: ReturnType<ChatService['list']['slice']> = [];
    const chat = new ChatService((l) => (list = l));
    const outbox: ControlMessage[] = [];
    const msg = chat.send('  hello  ', 'bob-222222', (m) => (outbox.push(m), true))!;
    expect(list[0]).toMatchObject({ text: 'hello', status: 'sent', from: 'me' });
    chat.handle({ t: 'chat-ack', id: msg.id }, 'bob-222222', () => true);
    expect(list[0].status).toBe('delivered');

    const acks: ControlMessage[] = [];
    const incoming = { t: 'chat' as const, id: ID, text: 'yo', ts: 5 };
    chat.handle(incoming, 'bob-222222', (m) => (acks.push(m), true));
    chat.handle(incoming, 'bob-222222', (m) => (acks.push(m), true));
    expect(list.filter((m) => m.from === 'peer')).toHaveLength(1);
    expect(acks).toHaveLength(2); // duplicates are still acknowledged
  });

  it('marks unsendable and unconfirmed messages as failed', () => {
    let list: ReturnType<ChatService['list']['slice']> = [];
    const chat = new ChatService((l) => (list = l));
    chat.send('offline', 'p', () => false);
    expect(list[0].status).toBe('failed');
    chat.send('pending', 'p', () => true);
    chat.markUnconfirmedFailed();
    expect(list[1].status).toBe('failed');
    expect(chat.send('   ', 'p', () => true)).toBeNull();
  });
});

describe('formatting', () => {
  it('formats sizes and durations', () => {
    expect(formatBytes(0)).toBe('0 B');
    expect(formatBytes(1536)).toBe('1.5 KB');
    expect(formatBytes(1024 ** 3 * 2.25)).toBe('2.3 GB');
    expect(formatDuration(75)).toBe('1m 15s');
    expect(formatDuration(3725)).toBe('1h 2m');
  });
});
