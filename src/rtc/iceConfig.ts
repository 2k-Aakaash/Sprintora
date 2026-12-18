import type { IceServerConfig } from '../../shared/signaling';

/**
 * Merges the ICE servers issued by the signaling server (STUN + time-limited TURN
 * credentials) with any extra public STUN URLs configured for the frontend.
 */
export function buildRtcConfiguration(
  fromServer: IceServerConfig[],
  extraStunUrls: string[],
  iceTransportPolicy: RTCIceTransportPolicy,
): RTCConfiguration {
  const iceServers: RTCIceServer[] = fromServer.map((s) => ({
    urls: s.urls,
    ...(s.username !== undefined ? { username: s.username } : {}),
    ...(s.credential !== undefined ? { credential: s.credential } : {}),
  }));
  const known = new Set(fromServer.flatMap((s) => s.urls));
  const extra = extraStunUrls.filter((u) => !known.has(u));
  if (extra.length > 0) iceServers.push({ urls: extra });
  return {
    iceServers,
    iceTransportPolicy,
    bundlePolicy: 'max-bundle',
    // No iceCandidatePoolSize: with a pre-gathered pool (size 2), 4 of 25 Chromium↔Chromium
    // setups failed in e2e/reliability.spec.ts (the controlling side never left "checking").
    // Without it: 0 failures in 85 rounds. Gathering after the offer costs ~0 ms here anyway.
  };
}

export function hasTurn(config: RTCConfiguration): boolean {
  return (config.iceServers ?? []).some((s) =>
    (Array.isArray(s.urls) ? s.urls : [s.urls]).some((u) => /^turns?:/.test(u)),
  );
}
