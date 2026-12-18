/**
 * Random identifiers for transfers and chat messages.
 * Uses crypto.getRandomValues, which (unlike crypto.randomUUID) also exists outside secure contexts.
 */
export function randomId(bytes = 16): string {
  const buf = new Uint8Array(bytes);
  crypto.getRandomValues(buf);
  let out = '';
  for (const b of buf) out += b.toString(16).padStart(2, '0');
  return out;
}

export const ID_PATTERN = /^[0-9a-f]{16,64}$/;
