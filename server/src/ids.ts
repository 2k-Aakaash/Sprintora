import { createHmac, randomInt, timingSafeEqual } from 'node:crypto';
import {
  PEER_ID_SUFFIX_ALPHABET,
  PEER_ID_SUFFIX_LENGTH,
  PEER_ID_WORDS,
  type PeerId,
} from '../../shared/peerId.js';

/** Generates a candidate peer ID using a CSPRNG. Uniqueness is checked by the caller. */
export function generatePeerId(): PeerId {
  const word = PEER_ID_WORDS[randomInt(PEER_ID_WORDS.length)];
  let suffix = '';
  for (let i = 0; i < PEER_ID_SUFFIX_LENGTH; i++) {
    suffix += PEER_ID_SUFFIX_ALPHABET[randomInt(PEER_ID_SUFFIX_ALPHABET.length)];
  }
  return `${word}-${suffix}`;
}

/**
 * Resume tokens are stateless: HMAC(serverSecret, peerId). A client that holds one can
 * reclaim its ID after a dropped socket, and after a server restart when SERVER_SECRET
 * is kept stable.
 */
export function resumeTokenFor(secret: string, peerId: string): string {
  return createHmac('sha256', secret).update(`sprintora-resume:${peerId}`).digest('base64url');
}

export function verifyResumeToken(secret: string, peerId: string, token: string): boolean {
  const expected = Buffer.from(resumeTokenFor(secret, peerId));
  const given = Buffer.from(token);
  return expected.length === given.length && timingSafeEqual(expected, given);
}
