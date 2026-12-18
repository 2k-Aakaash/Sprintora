# Sprintora peer communication architecture

How voice, video, screen sharing and QR connection fit into the existing app. Written after an audit of the code
as it is now. It is not based on the brief's assumptions, which do not all match the code.

## 1. What exists today (audit)

**No PeerJS.** The brief assumes PeerJS. The app replaced it with native WebRTC in the earlier overhaul. There is no
`Peer`, `DataConnection` or `MediaConnection` in the codebase.

| Concern | Where | How it works |
|---|---|---|
| Peer ID | `server/src/ids.ts`, `src/signaling/SignalingClient.ts` | Assigned by the Sprintora signaling server (`word-xxxxxx`), resumable with an HMAC token kept in sessionStorage |
| Signaling server | `server/` (Node + ws), protocol in `shared/signaling.ts` | WebSocket. Connection requests need consent; SDP and ICE are relayed only between paired peers. Rate limits and origin allow-list. Issues short-lived TURN credentials |
| Connection | `src/rtc/PeerLink.ts` | One `RTCPeerConnection` per session. **Fixed roles:** the requester is the offerer and the only side that ever creates offers, so offer glare cannot happen. There is no renegotiation, apart from ICE restarts, which are also offerer-only |
| Data channels | `PeerLink` | `control` (id 0, JSON, ordered) and `bulk` (id 1, binary). Both are pre-negotiated with fixed IDs |
| Chat | `src/chat/ChatService.ts` | Control channel, with delivery receipts |
| Files | `src/transfer/*` | Bulk channel with backpressure, SHA-256 per block, OPFS, disk or memory sinks |
| Session state | `src/session/SessionManager.ts` | External store read with `useSyncExternalStore`. One session at a time |
| Lifecycle | `PeerLink` | Connect timeout 30 s, 4 s disconnect grace, up to 3 ICE restarts. `connected` only after transport, both channels and an application `hello` |
| ICE | `src/rtc/iceConfig.ts`, server `turn.ts` | Google STUN by default. TURN comes from the signaling server (TURN REST API secret, or static); none is in the bundle |
| Diagnostics | `src/rtc/stats.ts` | `getStats()`: selected candidate pair, local and remote types, RTT |
| Security headers | `vercel.json` | **`Permissions-Policy: camera=(), microphone=()` disables media in production and must change** |

## 2. Decision: media rides the existing peer connection with pre-negotiated transceivers

**Chosen:** when the offerer creates the `RTCPeerConnection`, it adds three transceivers next to the data channels,
all `sendrecv` with **no track attached**:

| Slot | Kind | Purpose |
|---|---|---|
| 0 | audio | microphone |
| 1 | video | camera |
| 2 | video | screen share |

The answerer sets the matching transceivers to `sendrecv` before answering. From then on, starting, stopping or
switching any media is `RTCRtpSender.replaceTrack()`, **which does not require renegotiation**. Slots are told
apart by m-line order, which matches on both sides: audio first, then the two video slots in creation order. On
the answerer, `addTransceiver`-created and offer-created transceivers keep the same order.

**Why:**
- **One connection and one state.** Media shares the ICE/DTLS transport that chat and files already use. There is
  no second connection to set up, time out or diagnose, and "peer connected" means the same thing for every
  feature.
- **No renegotiation, so no glare.** The fixed-role design stays intact. A screen share can start while a camera is
  on, because each has its own sender. Track replacement is explicitly supported by `replaceTrack` for any track of
  the same kind, including `null`.
- **Ending a call never touches chat or files.** Senders go back to `null`; the connection and the data channels
  are untouched.
- **ICE restarts keep media.** A restart re-offers the same transceivers.

**Trade-offs, stated plainly:**
- **Larger SDP:** three idle media sections add a few kilobytes. The signaling limit is 48 KB. Idle transceivers
  send no RTP.
- **No video simulcast:** only one encoding per sender. Fine for two-person calls.
- **No screen-share audio:** there is one audio slot, the microphone. Tab or system audio from
  `getDisplayMedia` is not sent. This is a deliberate limitation.
- **Shared bandwidth:** media and file data share one network path. SCTP (files) and RTP (media) run separate
  congestion control, so a large transfer during a call can lower call quality. It does not break the call.
- **Old sessions:** sessions created by an older build have no media slots. Call buttons are disabled for them
  (the capability is checked, not assumed).

**Rejected:**
- *A second RTCPeerConnection for media:* doubles connection setup and failure modes, with two sources of truth
  for "connected".
- *`addTrack` plus renegotiation:* needs offers from either side, which breaks the glare-free fixed-role design and
  would need "perfect negotiation" over the data channel.
- *PeerJS MediaConnection:* PeerJS is no longer in the app.

## 3. Call signaling: control-channel messages

Calls are negotiated in-band on the existing `control` channel; the signaling server is not involved. New
messages, each strictly validated in `parseControlMessage`:

| Message | Meaning |
|---|---|
| `call-invite {id, kind: audio\|video}` | Caller wants a call (sent after the caller's own media permission succeeded) |
| `call-accept {id, video}` | Callee accepted; `video` says whether its camera is on |
| `call-reject {id, reason: declined\|busy\|no-device}` | Callee declined, is busy, or could not get a microphone |
| `call-cancel {id}` | Caller hung up before an answer, or the ring timed out (45 s) |
| `call-end {id}` | Either side hung up |
| `media-state {mic, cam, screen}` | What this side is currently sending. It drives the remote avatar, mute badges and the screen viewer |

**Privacy rule:** no local track is attached to a sender until the call is accepted. Accepting is a click by the
callee; screen sharing is a click plus the browser's own picker. A caller's camera preview stays local while the
call rings.

**Races:**
- **Both sides call at once:** the session's offerer keeps its invite. The answerer drops its own invite and
  accepts the offerer's with the media it already acquired, since it had asked to call anyway.
- **Invite during a call:** auto-rejected with `busy`.
- **Cancel during an accept:** an accept that arrives after a cancel or end is ignored.
- **Permission prompts:** a prompt that resolves after the call ended stops the new tracks immediately. Every async
  step checks that the call `id` is still current.
- **Session end or failure:** stops all local tracks (microphone, camera, screen) and resets call state.
- **Page hide:** same as session end.

## 4. State model

`CallManager` (`src/call/CallManager.ts`) owns all call and media state. It is created and driven by
`SessionManager`, and publishes two slices into the same app store:

```ts
type CallView =
  | { phase: 'idle' }
  | { phase: 'preparing'; id; kind; direction }          // waiting for this side's permission
  | { phase: 'outgoing'; id; kind; peer; since }          // ringing the other side
  | { phase: 'incoming'; id; kind; peer; since }
  | { phase: 'connecting'; id; kind; peer; direction; since }   // accepted, media not yet flowing
  | { phase: 'active'; id; kind; peer; direction; connectedAt }
  | { phase: 'ended'; id; kind; peer; outcome; reason; duration };

interface MediaView { local: { mic; cam; screen; micMuted }, remote: { mic; cam; screen }, … }
```

- **Media objects stay out of the store:** MediaStreams are not kept there. Components get them from the
  manager by subscribing to a `mediaVersion` counter.
- **Media flowing:** "connecting" becomes "active" only when remote RTP actually arrives (the receiver track's
  `unmute`), not on the accept message.

## 5. QR connection

- **Generation:** the QR code encodes the existing invite link, `<current origin><path>?connect=<peer-id>`. This
  is the same format as "Copy invite link", so it is never a hard-coded host. Library: `qrcode-generator` (MIT,
  no dependencies). It was chosen over `qrcode`, which pulls in `yargs` and `pngjs` for its CLI and Node use.
- **Scanning:** `BarcodeDetector`, where the browser has it (Chromium on Android, macOS and ChromeOS). Otherwise
  `jsQR` (Apache-2.0), loaded lazily only when the scanner opens.
- **Validation:** a scanned code must be a bare peer ID or an invite URL **from this same origin**. Codes from
  other sites, other formats and malformed URLs are rejected with a reason.
- **Picture fallback:** the scanner can also read a picture file. This covers desktops without a camera and
  denied camera permission.
- **No auto-connect:** a successful scan fills the ID field. Connecting still needs a click, and the other person
  still has to accept.

## 6. Infrastructure that the app cannot provide by itself

- **TURN:** a relay is required for users behind symmetric NAT or strict firewalls (see `docs/DEPLOYMENT.md`).
  Without one, those calls fail just as file transfers do, and the app says so.
- **Signaling host:** the signaling server must be hosted (see `docs/DEPLOYMENT.md`).
- **HTTPS:** media APIs work only in a secure context: HTTPS, or localhost in development.
