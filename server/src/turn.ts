import { createHmac } from 'node:crypto';
import type { IceServerConfig } from '../../shared/signaling.js';
import type { ServerConfig } from './config.js';

/**
 * Builds the ICE server list handed to a client.
 *
 * TURN credentials:
 *  - `rest` mode implements the TURN REST API convention (draft-uberti-behave-turn-rest),
 *    supported by coturn (`use-auth-secret` + `static-auth-secret`), eturnal and others:
 *      username   = "<unix-expiry>:<peerId>"
 *      credential = base64(HMAC-SHA1(secret, username))
 *    The credentials expire, so a leaked one is only useful until its expiry.
 *  - `static` mode passes fixed credentials through. Every client of this server can
 *    read them, so use it only when the provider offers nothing better.
 *
 * The secret never leaves the server and is never part of the frontend bundle.
 */
export function buildIceServers(
  config: Pick<ServerConfig, 'stunUrls' | 'turn'>,
  peerId: string,
  nowMs: number = Date.now(),
): { iceServers: IceServerConfig[]; iceTtlSeconds: number | null } {
  const iceServers: IceServerConfig[] = [];
  if (config.stunUrls.length > 0) iceServers.push({ urls: [...config.stunUrls] });

  const turn = config.turn;
  if (!turn) return { iceServers, iceTtlSeconds: null };

  if (turn.mode === 'static') {
    iceServers.push({ urls: [...turn.urls], username: turn.username, credential: turn.credential });
    return { iceServers, iceTtlSeconds: null };
  }

  const expiry = Math.floor(nowMs / 1000) + turn.ttlSeconds;
  const username = `${expiry}:${peerId}`;
  const credential = turnRestCredential(turn.secret, username);
  iceServers.push({ urls: [...turn.urls], username, credential });
  return { iceServers, iceTtlSeconds: turn.ttlSeconds };
}

export function turnRestCredential(secret: string, username: string): string {
  return createHmac('sha1', secret).update(username).digest('base64');
}
