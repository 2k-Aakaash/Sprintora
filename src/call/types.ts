import type { CallKind } from '../protocol/control';

export type { CallKind };
export type CallDirection = 'outgoing' | 'incoming';

/** How a call finished, shown briefly after it ends. */
export type CallOutcome = 'ended' | 'declined' | 'busy' | 'missed' | 'cancelled' | 'no-answer' | 'failed';

interface CallBase {
  id: string;
  kind: CallKind;
  peer: string;
  direction: CallDirection;
}

/**
 * One call's lifecycle. Exactly one of these at a time:
 *  - preparing:  waiting for this side's microphone/camera permission (caller before ringing,
 *                callee after clicking Accept)
 *  - outgoing:   ringing the other side
 *  - incoming:   the other side is ringing us
 *  - connecting: accepted, waiting for the first remote media packets
 *  - active:     remote media is arriving
 *  - ended:      finished; shown briefly, then back to idle
 */
export type CallView =
  | { phase: 'idle' }
  | (CallBase & { phase: 'preparing' })
  | (CallBase & { phase: 'outgoing'; since: number })
  | (CallBase & { phase: 'incoming'; since: number })
  | (CallBase & { phase: 'connecting'; since: number })
  | (CallBase & { phase: 'active'; connectedAt: number })
  | (CallBase & { phase: 'ended'; outcome: CallOutcome; reason: string; duration: number | null });

export type CallPhase = CallView['phase'];

export interface MediaDeviceOption {
  id: string;
  label: string;
}

export interface CallStats {
  rttMs: number | null;
  /** Total media bitrate this side sends / receives (kbit/s). */
  sendKbps: number;
  recvKbps: number;
  /** Estimated bandwidth available for sending, when the browser reports it (kbit/s). */
  availableSendKbps: number | null;
  /** Share of received audio/video packets reported lost since the call started (%). */
  lossPercent: number | null;
  /** Incoming camera or screen video, when present. */
  video: { width: number; height: number; fps: number | null } | null;
}

export interface MediaView {
  /** Both peers negotiated media and this browser has getUserMedia. */
  callsSupported: boolean;
  /** getDisplayMedia exists (desktop browsers; not iOS, rarely Android). */
  screenSupported: boolean;
  local: {
    /** A microphone track is held (live hardware). */
    mic: boolean;
    micMuted: boolean;
    /** A camera track is held (live hardware). */
    cam: boolean;
    /** This side is sharing its screen. */
    screen: boolean;
  };
  /** What the other side reports it is sending. */
  remote: { mic: boolean; cam: boolean; screen: boolean };
  devices: {
    mics: MediaDeviceOption[];
    cams: MediaDeviceOption[];
    speakers: MediaDeviceOption[];
    micId: string | null;
    camId: string | null;
    speakerId: string | null;
  };
  speakerSelectable: boolean;
  stats: CallStats | null;
  /** Bumped whenever a local or remote stream object changes, so media elements re-bind. */
  version: number;
}

export const INITIAL_MEDIA: MediaView = {
  callsSupported: false,
  screenSupported: false,
  local: { mic: false, micMuted: false, cam: false, screen: false },
  remote: { mic: false, cam: false, screen: false },
  devices: { mics: [], cams: [], speakers: [], micId: null, camId: null, speakerId: null },
  speakerSelectable: false,
  stats: null,
  version: 0,
};
