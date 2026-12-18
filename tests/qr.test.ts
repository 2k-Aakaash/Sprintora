import { describe, expect, it } from 'vitest';
import jsQR from 'jsqr';
import { inviteLink, parseScannedInvite, qrMatrix, qrPath } from '../src/lib/qr';

const ORIGIN = 'https://sprintora.example';

/** Renders a module matrix to RGBA pixels, as a camera frame of a printed code would look. */
function render(matrix: boolean[][], cell = 4, margin = 4) {
  const side = (matrix.length + margin * 2) * cell;
  const data = new Uint8ClampedArray(side * side * 4).fill(255);
  matrix.forEach((row, r) =>
    row.forEach((dark, c) => {
      if (!dark) return;
      for (let y = 0; y < cell; y++)
        for (let x = 0; x < cell; x++) {
          const i = (((r + margin) * cell + y) * side + (c + margin) * cell + x) * 4;
          data[i] = data[i + 1] = data[i + 2] = 0;
        }
    }),
  );
  return { data, side };
}

describe('invite QR', () => {
  it('builds the invite link from the current site, not a fixed host', () => {
    expect(inviteLink('falcon-7k3m9q', { origin: 'http://localhost:5173', pathname: '/' })).toBe('http://localhost:5173/?connect=falcon-7k3m9q');
    expect(inviteLink('falcon-7k3m9q', { origin: ORIGIN, pathname: '/app/' })).toBe(`${ORIGIN}/app/?connect=falcon-7k3m9q`);
  });

  it('encodes a link that a real decoder reads back exactly', () => {
    const link = inviteLink('falcon-7k3m9q', { origin: ORIGIN, pathname: '/' });
    const matrix = qrMatrix(link);
    expect(matrix.length).toBeGreaterThanOrEqual(21);
    const { data, side } = render(matrix);
    expect(jsQR(data, side, side)?.data).toBe(link);
    expect(parseScannedInvite(jsQR(data, side, side)!.data, ORIGIN)).toEqual({ ok: true, peerId: 'falcon-7k3m9q' });
  });

  it('draws one path segment per run of dark modules inside the quiet zone', () => {
    expect(qrPath([[true, true, false, true]], 4)).toBe('M4 4h2v1h-2zM7 4h1v1h-1z');
  });
});

describe('parseScannedInvite', () => {
  it('accepts a same-site invite link or a bare ID', () => {
    expect(parseScannedInvite(`${ORIGIN}/?connect=falcon-7k3m9q`, ORIGIN)).toEqual({ ok: true, peerId: 'falcon-7k3m9q' });
    expect(parseScannedInvite(`${ORIGIN}/any/path?x=1&connect=FALCON-7K3M9Q#top`, ORIGIN)).toEqual({ ok: true, peerId: 'falcon-7k3m9q' });
    expect(parseScannedInvite('  Falcon-7k3m9q \n', ORIGIN)).toEqual({ ok: true, peerId: 'falcon-7k3m9q' });
  });

  it('refuses another site, even with a valid-looking ID', () => {
    const r = parseScannedInvite('https://evil.example/?connect=falcon-7k3m9q', ORIGIN);
    expect(r).toMatchObject({ ok: false, reason: 'other-site' });
    expect(r.ok === false && r.message).toContain('evil.example');
    // Same host on another scheme or port is another origin too.
    expect(parseScannedInvite('http://sprintora.example/?connect=falcon-7k3m9q', ORIGIN)).toMatchObject({ ok: false, reason: 'other-site' });
    expect(parseScannedInvite('https://sprintora.example:8443/?connect=falcon-7k3m9q', ORIGIN)).toMatchObject({ ok: false, reason: 'other-site' });
  });

  it('refuses things that are not Sprintora invites', () => {
    for (const text of ['hello world', 'WIFI:S:home;T:WPA;P:secret;;', 'javascript:alert(1)', 'data:text/html,<b>x</b>', '', 'falcon-7k3m9q extra']) {
      expect(parseScannedInvite(text, ORIGIN)).toMatchObject({ ok: false, reason: 'not-sprintora' });
    }
  });

  it('refuses a same-site link without a valid ID', () => {
    for (const text of [`${ORIGIN}/`, `${ORIGIN}/?connect=`, `${ORIGIN}/?connect=falcon-7k3m90`, `${ORIGIN}/?connect=%3Cscript%3E`]) {
      expect(parseScannedInvite(text, ORIGIN)).toMatchObject({ ok: false, reason: 'no-id' });
    }
  });
});
