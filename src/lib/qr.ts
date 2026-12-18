import qrcode from 'qrcode-generator';
import { isValidPeerId, type PeerId } from '../../shared/peerId';

/**
 * The invite link for `peerId` on the site this page was served from. Never a fixed host:
 * a QR made on a preview deployment or on localhost points back at that same deployment.
 */
export function inviteLink(peerId: string, loc: Pick<Location, 'origin' | 'pathname'> = location): string {
  return `${loc.origin}${loc.pathname}?connect=${encodeURIComponent(peerId)}`;
}

/** Dark/light modules of a QR code for `text` (error correction M, smallest version that fits). */
export function qrMatrix(text: string): boolean[][] {
  const qr = qrcode(0, 'M');
  qr.addData(text, 'Byte');
  qr.make();
  const n = qr.getModuleCount();
  return Array.from({ length: n }, (_, r) => Array.from({ length: n }, (_, c) => qr.isDark(r, c)));
}

/** An SVG path covering every dark module, offset by a quiet zone of `margin` modules. */
export function qrPath(matrix: boolean[][], margin = 4): string {
  let d = '';
  matrix.forEach((row, r) => {
    let c = 0;
    while (c < row.length) {
      if (!row[c]) {
        c++;
        continue;
      }
      const start = c;
      while (c < row.length && row[c]) c++;
      d += `M${start + margin} ${r + margin}h${c - start}v1h${start - c}z`;
    }
  });
  return d;
}

export type ScanResult =
  | { ok: true; peerId: PeerId }
  | { ok: false; reason: 'not-sprintora' | 'other-site' | 'no-id'; message: string };

/**
 * Accepts only what a Sprintora QR can contain: an invite link for this same site, or a bare
 * peer ID. Anything else (another site's URL, free text, a link with a malformed ID) is
 * refused with an explanation, and nothing is opened or followed.
 */
export function parseScannedInvite(raw: string, origin: string = location.origin): ScanResult {
  const text = raw.trim();
  const bare = text.toLowerCase();
  if (isValidPeerId(bare)) return { ok: true, peerId: bare };

  let url: URL;
  try {
    url = new URL(text);
  } catch {
    return { ok: false, reason: 'not-sprintora', message: 'That QR code is not a Sprintora invite.' };
  }
  if (url.protocol !== 'https:' && url.protocol !== 'http:') {
    return { ok: false, reason: 'not-sprintora', message: 'That QR code is not a Sprintora invite.' };
  }
  if (url.origin !== origin) {
    return {
      ok: false,
      reason: 'other-site',
      message: `That QR code points to ${url.host}, not this Sprintora site, so it was not used.`,
    };
  }
  const id = (url.searchParams.get('connect') ?? '').trim().toLowerCase();
  if (!isValidPeerId(id)) return { ok: false, reason: 'no-id', message: 'That link has no valid Sprintora ID in it.' };
  return { ok: true, peerId: id };
}
