/**
 * Binary frames on the "bulk" data channel. All integers are big-endian.
 *
 *   CHUNK      [u8 type=1][u32 stream][u32 chunkIndex][payload ...]      header 9 bytes
 *   BLOCK_END  [u8 type=2][u32 stream][u32 blockIndex][32-byte SHA-256]   41 bytes
 *
 * `stream` is the numeric ID announced in the transfer's `file-offer`, so frames of
 * concurrent transfers can be interleaved on one channel without ambiguity.
 */

export const FRAME_CHUNK = 1;
export const FRAME_BLOCK_END = 2;
export const CHUNK_HEADER_BYTES = 9;
export const BLOCK_END_BYTES = 41;
export const HASH_BYTES = 32;

export type Frame =
  | { type: typeof FRAME_CHUNK; stream: number; index: number; payload: Uint8Array }
  | { type: typeof FRAME_BLOCK_END; stream: number; index: number; hash: Uint8Array };

export function encodeChunkFrame(stream: number, chunkIndex: number, payload: Uint8Array): Uint8Array {
  const out = new Uint8Array(CHUNK_HEADER_BYTES + payload.byteLength);
  const view = new DataView(out.buffer);
  view.setUint8(0, FRAME_CHUNK);
  view.setUint32(1, stream);
  view.setUint32(5, chunkIndex);
  out.set(payload, CHUNK_HEADER_BYTES);
  return out;
}

export function encodeBlockEndFrame(stream: number, blockIndex: number, hash: Uint8Array): Uint8Array {
  if (hash.byteLength !== HASH_BYTES) throw new Error('Block hash must be 32 bytes');
  const out = new Uint8Array(BLOCK_END_BYTES);
  const view = new DataView(out.buffer);
  view.setUint8(0, FRAME_BLOCK_END);
  view.setUint32(1, stream);
  view.setUint32(5, blockIndex);
  out.set(hash, 9);
  return out;
}

/** Decodes a frame without copying the payload. Returns null if the frame is malformed. */
export function decodeFrame(data: ArrayBuffer): Frame | null {
  if (!(data instanceof ArrayBuffer) || data.byteLength < CHUNK_HEADER_BYTES) return null;
  const view = new DataView(data);
  const type = view.getUint8(0);
  const stream = view.getUint32(1);
  const index = view.getUint32(5);
  if (type === FRAME_CHUNK) {
    if (data.byteLength === CHUNK_HEADER_BYTES) return null; // empty chunks are never sent
    return { type, stream, index, payload: new Uint8Array(data, CHUNK_HEADER_BYTES) };
  }
  if (type === FRAME_BLOCK_END) {
    if (data.byteLength !== BLOCK_END_BYTES) return null;
    return { type, stream, index, hash: new Uint8Array(data, 9, HASH_BYTES) };
  }
  return null;
}
