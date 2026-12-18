# Peer communication expansion: progress

Voice calls, video calls, screen sharing and QR connection, added to Sprintora's existing native WebRTC
session. The design is in [PEER_COMMUNICATION_ARCHITECTURE.md](PEER_COMMUNICATION_ARCHITECTURE.md).

The brief assumed PeerJS, but the app has used native `RTCPeerConnection` since the overhaul. Media is built on
that same session instead, so there is still one peer connection per session and no PeerJS anywhere. The
orange palette stays (the brief named a violet accent).

## Status

| Phase | State | Tested by |
| --- | --- | --- |
| 1. Audit and architecture | Done | Review: `PEER_COMMUNICATION_ARCHITECTURE.md` |
| 2. Session foundation | Done | `tests/protocol.test.ts`; full E2E regression (26/26) with media transceivers present |
| 3. Voice calls | Done | `e2e/calls.spec.ts`: voice, decline/cancel/denied, both-call-at-once |
| 4. Video calls | Done | `e2e/calls.spec.ts`: video, Chromium ↔ Firefox |
| 5. Screen sharing | Done | `e2e/calls.spec.ts`: screen share |
| 6. QR connection | Done | `tests/qr.test.ts`, `e2e/qr.spec.ts` |
| 7. Unified UI | Done | Covered by the E2E specs above; `e2e/ui.spec.ts` still passes |
| 8. Testing and docs | Mostly done | See "Remaining work" |

## Phase 2: session foundation

- **`src/rtc/PeerLink.ts`.** The offerer adds three transceivers (audio, camera, screen) before the first
  offer. The answerer adopts them after applying that offer. From then on, media starts and stops with
  `replaceTrack`, so there is no renegotiation and no glare between offers. Each side's `hello` carries
  `media: true`, and calls are offered only when both sides set it.
- **`src/protocol/control.ts`.** New messages: `call-invite`, `call-accept`, `call-reject`, `call-cancel`,
  `call-end` and `media-state`. Validation is strict and drops unknown fields.
- **`src/call/CallManager.ts`.** The call state machine: idle → preparing → outgoing / incoming →
  connecting → active → ended.
  - "Connected" is shown only once `getStats` sees remote audio packets increase.
  - Tracks are attached to senders only after the call is accepted.
  - Stale permission results are released.
  - A busy side auto-rejects, and an unanswered call times out after 45 s.
  - When both sides call at once, the session's offerer keeps its call. If one side is still at its
    microphone prompt, it joins the other side's call once the prompt is granted.
- **`src/session/SessionManager.ts`.** Routes call messages and attaches and detaches the call manager with
  the session. A call ends when the session ends or the page is hidden.

## Phases 3–5: voice, video, screen

- **Media.** Microphone (echo cancellation, noise suppression, auto gain). Camera at 1280×720 ideal,
  30 fps max, capped at 1.2 Mbps. Screen via `getDisplayMedia`: `contentHint: 'detail'`, capped at 2.5 Mbps.
- **Hardware is released.** Turning the camera off stops the track, not just disables it. Muting uses
  `track.enabled`, so the microphone light stays on while in a call. Hanging up, a decline or a cancel
  stops every track.
- **Stopping a share.** The browser's own "Stop sharing" control (the track's `ended` event) stops sharing.
- **Devices.** Microphone, camera and speaker can be switched in a call. Speaker selection needs
  `setSinkId`.
- **Feature detection.** If a browser lacks `getUserMedia`, `getDisplayMedia` or `RTCRtpTransceiver`, the
  buttons are disabled and a tooltip says why.
- **Errors.** Permission and device errors are mapped to plain explanations (`src/call/mediaErrors.ts`).
- **Indicator.** The header shows an "in use" indicator whenever this tab holds the microphone, the
  camera or a screen capture.

## Phase 6: QR

- **Dependencies (evaluated):**
  - `qrcode-generator` (MIT, no dependencies) makes the codes. `qrcode` was rejected because it pulls in
    `yargs` and `pngjs`.
  - `jsqr` (Apache-2.0, no dependencies) reads them. It is loaded only when a scan starts, and only where
    the native `BarcodeDetector` cannot read QR codes.
- **Invite QR.** "QR" next to "Copy invite link" shows the invite link as a QR code. The link is
  `location.origin + pathname + ?connect=<id>`, so no host is hard-coded. The dialog can also copy the link
  and save the code as a PNG.
- **Scanning.** The scan button next to the ID field reads a code from the camera or from a picture. The
  camera runs only while the dialog is open and stops as soon as a code is read or the dialog closes.
- **Validation (`src/lib/qr.ts`).** A scanned code is accepted only as a bare peer ID or an invite link from
  this same origin. Other sites, other schemes, free text, Wi-Fi codes and your own ID are refused with a
  reason. Nothing scanned is ever opened or followed.
- **No auto-connect.** A scan fills the ID field and moves focus to Connect. Connecting still needs a click,
  and the other person still has to accept.

## Phase 7: UI

- **Session panel:** Voice, Video and Share screen buttons. An incoming call opens an answer dialog with
  "Answer" and "Voice only" (for video calls) and says which permissions will be requested.
- **Call stage:** replaces the files area while a call or share is running, with a Files ↔ Call switch.
  - The main view shows the other side's screen first, then their camera, then an avatar.
  - Your own camera appears as a draggable preview that snaps to a corner.
  - Status, duration, live stats (RTT, kbps, loss, resolution) and a muted badge.
  - Picture-in-picture and full screen.
- **Remote audio** plays through one app-level element. If autoplay is blocked, a "Turn on call sound"
  button appears.
- **Production headers.** `vercel.json` `Permissions-Policy` now allows `camera`, `microphone` and
  `display-capture` for the app's own origin. It had them disabled, which would have blocked every call in
  production.

## Tests

- **Unit:** 94 tests before QR, plus 7 QR tests (`tests/qr.test.ts`). The QR tests include a real
  encode → jsQR decode round trip and the validation cases.
- **E2E (`e2e/calls.spec.ts`).** Real WebRTC media from Chromium's fake devices (a test pattern and a
  tone). Assertions measure what arrives, not UI state:
  - received audio level via WebAudio, and that it goes silent on mute;
  - remote video decoding (`videoWidth` and `currentTime` advancing);
  - every captured track ending after hang-up or camera-off, recorded by wrapping `getUserMedia`.
- **Calls covered:**
  - voice;
  - video with camera off and on;
  - decline, cancel and microphone blocked;
  - screen share with a file transfer running during it, stopped via the track's `ended` event;
  - both sides calling at once (6/6 repeated runs);
  - a Chromium ↔ Firefox video call.
- **E2E (`e2e/qr.spec.ts`):**
  - the invite dialog's own PNG is decoded via the picture picker;
  - a live camera scan reads a Y4M video of the code played as Chromium's fake camera;
  - other-site, Wi-Fi, own-ID and blank codes are refused;
  - the camera stops on close, and the picture path still works when the camera is blocked.
- **Full regression:** 26/26 (calls, performance, TURN relay, 20× reliability, core flows, interop, UI).

Bugs found and fixed by these tests:

- **Simultaneous calls.** When one side was still at its microphone prompt as the other's call arrived, its
  own call was dropped and the user saw a plain ringing dialog. It now joins the other call.
- **Scanner reopen.** Reopening the scanner within about 300 ms of closing it was dismissed by the closing
  dialog's outside-click handler.

## Known limitations

- **No screen-share audio.** There is one audio transceiver, used by the microphone.
- **TURN needed on strict networks.** Calls need the same connectivity as files: peers behind symmetric NAT
  or strict firewalls need a TURN relay (see `docs/DEPLOYMENT.md`). Nothing here improves on that.
- **Shared bandwidth.** Calls and file transfers share one connection. A large transfer during a video call
  can lower call quality.
- **Mobile browsers:** they generally have no `getDisplayMedia`, so screen sharing is disabled there.
- **Browser support varies.**
  - `setSinkId` (speaker choice): Chromium; Firefox behind support checks.
  - Picture-in-picture: varies.
  - `BarcodeDetector`: Chromium on Android, macOS and ChromeOS; jsQR elsewhere.
- **Older peers.** A peer on a build without media support (no `media` in `hello`) cannot be called. The
  buttons say so.
- **Privacy claims.** Media is encrypted in transit by WebRTC (DTLS-SRTP) between the two browsers, or
  through a TURN relay that cannot decrypt it. The app adds no separate end-to-end verification such as
  fingerprint comparison, so the UI makes no further privacy claims.
- **Not yet tested:** real phones and Safari/WebKit. Everything above ran in Chromium and Firefox on
  Windows.

## Remaining work

- Manual checks on real mobile devices and Safari.
- README and `docs/TESTING.md` sections for calls and QR (this file and the architecture doc cover them
  for now).
