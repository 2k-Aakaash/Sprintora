/**
 * Integrity hashing with WebCrypto SHA-256. `crypto.subtle.digest` runs natively and
 * asynchronously, so hashing a 1 MiB block does not block the UI thread the way a
 * JavaScript hash implementation would.
 *
 * File digest = SHA-256(hash(block 0) || hash(block 1) || ...). Both sides compute it from
 * per-block hashes, so the whole file is verified without hashing it twice or holding it
 * in memory.
 */
export async function sha256(data: Uint8Array): Promise<Uint8Array> {
  return new Uint8Array(await crypto.subtle.digest('SHA-256', data));
}

export function toHex(bytes: Uint8Array): string {
  let out = '';
  for (const b of bytes) out += b.toString(16).padStart(2, '0');
  return out;
}

export function equalBytes(a: Uint8Array, b: Uint8Array): boolean {
  if (a.byteLength !== b.byteLength) return false;
  let diff = 0;
  for (let i = 0; i < a.byteLength; i++) diff |= a[i] ^ b[i];
  return diff === 0;
}

export async function fileDigest(blockHashes: Uint8Array): Promise<string> {
  return toHex(await sha256(blockHashes));
}
