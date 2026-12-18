export type CandidateType = 'host' | 'srflx' | 'prflx' | 'relay' | 'unknown';

/**
 * How the selected ICE candidate pair routes traffic:
 *  - direct-lan: host↔host candidates (same network or directly reachable addresses)
 *  - direct-nat: at least one side reached through NAT traversal (STUN-discovered
 *                server-reflexive or peer-reflexive address), still peer-to-peer
 *  - relay:      traffic flows through a TURN server
 */
export type RouteKind = 'direct-lan' | 'direct-nat' | 'relay';

export interface RouteInfo {
  kind: RouteKind;
  localType: CandidateType;
  remoteType: CandidateType;
  /** Transport between this browser and its candidate (udp/tcp). For relay: to the TURN server. */
  protocol: string | null;
  relayProtocol: string | null;
  /** Round-trip time of the selected pair in milliseconds, when reported. */
  rttMs: number | null;
}

type Report = Record<string, unknown> & { id: string; type: string };

function candidateType(v: unknown): CandidateType {
  return v === 'host' || v === 'srflx' || v === 'prflx' || v === 'relay' ? v : 'unknown';
}

/**
 * Finds the selected candidate pair in an RTCStatsReport across browsers:
 * Chromium/Safari expose `transport.selectedCandidatePairId`; Firefox marks the pair
 * with `selected: true`. Falls back to a nominated, succeeded pair.
 */
export function selectRoute(stats: RTCStatsReport): RouteInfo | null {
  const reports = new Map<string, Report>();
  stats.forEach((r: Report) => reports.set(r.id, r));

  let pair: Report | undefined;
  for (const r of reports.values()) {
    if (r.type === 'transport' && typeof r.selectedCandidatePairId === 'string') {
      pair = reports.get(r.selectedCandidatePairId);
      if (pair) break;
    }
  }
  if (!pair) {
    for (const r of reports.values()) {
      if (r.type === 'candidate-pair' && r.selected === true) pair = r;
    }
  }
  if (!pair) {
    for (const r of reports.values()) {
      if (r.type === 'candidate-pair' && r.nominated === true && r.state === 'succeeded') pair = r;
    }
  }
  if (!pair) return null;

  const local = reports.get(String(pair.localCandidateId));
  const remote = reports.get(String(pair.remoteCandidateId));
  const localType = candidateType(local?.candidateType);
  const remoteType = candidateType(remote?.candidateType);
  const kind: RouteKind =
    localType === 'relay' || remoteType === 'relay'
      ? 'relay'
      : localType === 'host' && remoteType === 'host'
        ? 'direct-lan'
        : 'direct-nat';
  const rtt = pair.currentRoundTripTime;
  return {
    kind,
    localType,
    remoteType,
    protocol: typeof local?.protocol === 'string' ? local.protocol : null,
    relayProtocol: typeof local?.relayProtocol === 'string' ? local.relayProtocol : null,
    rttMs: typeof rtt === 'number' ? Math.round(rtt * 1000) : null,
  };
}
