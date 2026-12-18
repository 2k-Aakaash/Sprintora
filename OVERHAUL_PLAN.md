# Sprintora: Architecture Assessment & Overhaul Plan

This is the Phase 1 assessment. Every finding refers to the code as cloned from
`github.com/2k-Aakaash/Sprintora` (HEAD `802eb51 "Chat UI Updated"`), before any change.
Line numbers point at that revision.

---

## 1. What exists today

| File | Lines | Role |
|---|---|---|
| `src/main.jsx` | 10 | React 18 root inside `<StrictMode>` |
| `src/App.jsx` | 379 | **Everything**: peer creation, connect, accept/reject, file send, file receive, notifications, layout |
| `src/components/IDDisplay.jsx` | 41 | Shows own ID with a copy button |
| `src/components/FileTransfer.jsx` | 52 | Despite its name: only the "enter recipient ID + Connect" form |
| `src/components/ChatSidebar.jsx` | 82 | Chat list and input; attaches its own `conn.on('data')` |
| `src/index.css` | 138 | Fonts (Sharp Sans, Roc Grotesk from imagekit CDN), orange palette variables |
| `src/App.css` | 42 | Vite template leftovers; **not imported anywhere** |
| `src/assets/react.svg` | 0 bytes | Unused |
| `vite.config.js` | 8 | Default React-SWC config |
| `package.json` | | `antd`, `peerjs@1.5.4`, React 18; `deploy` script targets **gh-pages**, not Vercel |

There are no hooks, services, utilities, tests, env files, `vercel.json` or backend.
The README is the unmodified Vite template.

Dependencies: `antd` (UI kit) and `peerjs`. Production bundle: **850 KB JS (268 KB gzip)**,
most of it antd.

---

## 2. Execution flow as it actually runs

### 2.1 Start-up and peer ID
1. `App` mounts; `useEffect(..., [])` (`App.jsx:99-127`) calls `generateUniqueID()`:
   a random word from a 470-entry list plus 6 base-36 characters from `Math.random()` (`App.jsx:79-83`).
2. `new Peer(uniqueID)` with **no options** (`App.jsx:103`). PeerJS therefore uses:
   - the **public PeerJS cloud signaling server** `0.peerjs.com` (shared, rate-limited, no SLA);
   - its **default ICE config** (`node_modules/peerjs/dist/bundler.mjs:132-140`):
     `stun:stun.l.google.com:19302` plus `turn:{eu-0,us-0}.turn.peerjs.com:3478` with the
     public credentials `peerjs` / `peerjsp`. That TURN service is a free shared best-effort
     relay. It is not infrastructure the project controls or can rely on.
3. On `open` the ID is shown. There is **no effect cleanup** (`peer.destroy()` is never called).
   In development `<StrictMode>` runs the effect twice, so **two Peers are registered**. Both
   attach handlers. `peerInstance` is the second Peer, but `peerID` (the displayed ID) is whichever
   `open` fired last, so the displayed ID and the Peer used for outgoing calls can differ.
4. If the random ID is taken, PeerJS emits `unavailable-id`. The generic error handler
   (`App.jsx:121-124`) shows a toast and **never retries**, so the UI stays on "Loading...".
5. `peer.on('disconnected')` is never handled. If the signaling WebSocket drops, the user still
   sees their ID but can no longer receive connections, and nothing says so.

### 2.2 Connecting
1. User A types B's ID and clicks Connect: `peerInstance.connect(recipientID)` (`App.jsx:133`).
   There is no validation, no guard against repeated clicks (each click creates another
   `RTCPeerConnection`), and no timeout.
2. PeerJS sends an OFFER through the cloud server. On B, PeerJS **constructs the DataConnection and
   answers automatically** (`bundler.mjs:1636-1646` → `startConnection` → `_makeAnswer`) and *then*
   emits `connection`. The app's Accept/Reject modal (`App.jsx:115-119, 359-373`) is therefore
   cosmetic:
   - A's `open` fires as soon as ICE and DTLS complete, so **A sees "You're In!" and "Online"
     before B has clicked anything** (`App.jsx:135-141`).
   - "Reject" closes an already-established connection (`App.jsx:184`).
3. B's `handleAcceptConnection` sets `isOnline=true` immediately, whatever the real state
   (`App.jsx:165`). It attaches `open` *after* the connection has usually opened already, so that
   handler normally never runs (`App.jsx:168`).
4. "Connected" therefore means "PeerJS DataConnection open" on A and "user clicked Accept" on B.
   Neither checks ICE state.
5. ICE: trickle ICE is handled inside PeerJS. `iceConnectionState === 'disconnected'` is only
   logged; `failed` closes the connection (`bundler.mjs:790-806`). There is **no ICE restart and no
   reconnection**.
6. A second incoming connection overwrites `incomingConnection` (`App.jsx:117`). The first is
   orphaned and never closed.
7. **Simultaneous connect** (A→B while B→A) creates two RTCPeerConnections. `conn` holds whichever
   was stored last on each side. Chat listeners and sends can end up on different connections.

### 2.3 Messaging
- `ChatSidebar` registers `conn.on('data', ...)` inside an effect **with no cleanup**
  (`ChatSidebar.jsx:10-16`). Every show/hide of the chat mounts a new sidebar and adds another
  listener. History is lost on every hide, because the component unmounts.
- On A (the initiator) the chat is hidden by default, so **messages that arrive while it is hidden
  are lost**.
- Chat sends bare strings. Files send objects on the **same** DataConnection. Any object that
  reaches the chat listener is rendered as `<Text>{msg.text}</Text>` with `msg.text` being an
  object, so React throws "Objects are not valid as a React child". With no error boundary,
  **the whole app unmounts**. This happens:
  - on B every time a file arrives, because B's chat opens on accept and the chat listener is
    B's *only* data listener (B has no file handler at all, see 2.4);
  - on A when a file arrives while the chat is open;
  - for the `fileRejected` object sent on reject.
- There are no timestamps, delivery status or message IDs, and the list is keyed by index.

### 2.4 File transfer
**Sending** (`App.jsx:239-271`):
1. antd `Upload` passes a `File`. `FileReader.readAsArrayBuffer(file)` loads the **entire file**
   into memory.
2. The progress bar shows **disk read progress**, not network progress. `setUploading(false)` runs
   right after `send()` returns, so the bar disappears at once.
3. `conn.send({type:'file', name, size, content})` sends **one message containing the whole file**.
   PeerJS's default `binary` serialization then (`bundler.mjs:1376-1395, 9-37, 1264-1300`):
   - BinaryPack-encodes the whole object (a second full copy);
   - slices it into 16,300-byte pieces (a third copy), wraps and re-packs each (a fourth);
   - pushes all of them into a JS array, re-checking `bufferedAmount > 8 MiB` with a **50 ms
     `setTimeout` poll** rather than `bufferedamountlow`.
   Peak sender memory is about 3–4× the file size. A file of a few hundred MB can exhaust the tab.
4. "File Sent" is shown when `send()` returns, while the data is still queued.
5. If not connected, `conn` is `null` and `conn.send` throws inside `onload` (uncaught).
   The Select File button is always enabled.

**Receiving**:
1. PeerJS keeps every chunk in `_chunkedData[id].data[]`, concatenates them into one `Uint8Array`
   (a copy), unpacks it (another copy), and emits a single `data` event (`bundler.mjs:1352-1372`).
2. Only A's connection has a file handler (`App.jsx:148-152`). **B cannot receive files**:
   see the crash in 2.3.
3. The accept prompt appears **after the whole file has been received**, so rejecting saves nothing.
4. `new Blob([file.content], {type:'application/octet-stream'})` discards the MIME type. The
   object URL is **never revoked** (memory leak).
5. Reject on A calls `incomingConnection.send`, but on A `incomingConnection` is `null`, so it
   throws a TypeError. Nobody handles `fileRejected` anyway.
6. There is no size check, integrity check, filename sanitization, cancellation, multiple-file
   support, speed or ETA.

### 2.5 Smaller defects
- `showSprintNotification` reads `connectedID` from a stale closure, so it shows an empty ID on
  first connect (`App.jsx:136-140, 188-197`).
- antd v5 deprecated `Modal visible` (`App.jsx:361`). `uploadProgress`, `downloadProgress` and
  `toggleChat` are unused.
- The favicon link uses `type="image/svg+xml"` for a PNG, and its path contains a space.
- `RocGrotesk` is loaded from a file named `FONTSPRINGDEMO-…`, a **demo font licence**. This is
  flagged, not changed: the brand decision belongs to the owner.
- `package.json` deploys to gh-pages, but the stated host is Vercel. There is no `vercel.json`.

---

## 3. Root causes of the observed limitations

| Symptom | Root cause (code) |
|---|---|
| Large files fail or freeze, even on LAN | The whole file is read into memory, sent as one message, copied 3–4× by BinaryPack and the chunker, and the receiver concatenates everything in memory (2.4) |
| Receiving side crashes or "nothing happens" | Files and chat share one untyped channel. The chat renders objects. B has no file handler (2.3, 2.4) |
| Connections across networks are unreliable | Only the public Google STUN server plus PeerJS's free shared TURN. No owned TURN, no ICE restart, no timeouts, no diagnostics (2.1, 2.2) |
| "Connected" shown when it is not | Status is set by click handlers, not by ICE, DTLS or DataChannel state (2.2) |
| Duplicate or stuck connections | No duplicate guard, no simultaneous-connect handling, no effect cleanup, orphaned incoming connections (2.1, 2.2) |

PeerJS is **not by itself** the root cause of the large-file failures. The app's "send the whole
file as one object" use of it is. But PeerJS's design (auto-answer before consent, internal
chunker, one serializer per connection, no ICE restart, dependence on the public cloud server)
blocks most of what the overhaul requires. See §5.

---

## 4. Technical debt summary
- One component (`App.jsx`) mixes transport, protocol, state and presentation.
- WebRTC objects live in React state, and closures go stale (`connectedID`, `incomingConnection`).
- No message protocol: strings and objects are mixed, and nothing is validated.
- No cleanup anywhere: Peer, listeners, object URLs.
- Large binary data passes through React event handlers and closures.
- No tests, no environment configuration, no deployment configuration for the real host.

---

## 5. Architecture decision: PeerJS versus native WebRTC

| Criterion | A. PeerJS + own PeerServer | B. Native RTCPeerConnection + own signaling |
|---|---|---|
| Consent before negotiation | No: PeerJS answers offers automatically | Yes: signaling routes request/accept *before* any SDP |
| ICE control (restart, policy, timeouts) | Hidden. No restart API; `disconnected` ignored | Full: `restartIce`, per-state timers, `iceTransportPolicy` |
| Data channels | One channel per DataConnection, fixed serializer | Several negotiated channels (control + bulk), raw binary |
| Binary performance | Extra BinaryPack framing and copies; its own 16 KB chunker | Raw ArrayBuffers with our own 9-byte header; chunk size from `sctp.maxMessageSize` |
| Backpressure | 50 ms polling against 8 MiB | `bufferedAmountLowThreshold` + `bufferedamountlow` events |
| Recovery | Close only | ICE restart through signaling; the session survives signaling reconnects |
| Authorization of signaling | PeerServer relays to any ID | The server forwards SDP/ICE only between peers whose pairing was accepted |
| TURN credentials | Static, in client options | Short-lived credentials issued by the signaling server (TURN REST API) |
| Maintainability | Library plus workarounds | ~1.5k lines we own, typed, unit-tested |
| Deployment | PeerServer (Node) needed anyway for reliability | One small Node `ws` server: same footprint as a PeerServer |

**Decision: B, native WebRTC with a dedicated WebSocket signaling server.** A reliable deployment
needs a self-hosted signaling server either way, so B costs no extra infrastructure, and it removes
every limitation in the left column.

### TypeScript
The rewrite replaces about 95% of the code: three protocol layers (signaling, control channel,
binary frames) plus state machines. Typing the protocol messages and shared signaling types (client
and server) prevents a whole class of bugs. The migration cost is close to zero because the old
code is being replaced anyway. **Decision: TypeScript** for the frontend and the server.

### UI kit
antd is about 75% of the current bundle, and the redesign needs custom layouts (drop zone, transfer
rows, chat). **Decision: remove antd**, write a small set of CSS-variable-driven components, and
keep the existing identity: orange palette (`--color-50…950`), Sharp Sans and Roc Grotesk fonts,
the "Sprintora" wordmark and the tagline.

---

## 6. Target architecture

```
 Browser A                                     Browser B
┌──────────────────────────┐               ┌──────────────────────────┐
│ React UI (presentational)│               │ React UI                 │
│   ▲ useSyncExternalStore │               │                          │
│ SessionManager (store)   │               │ SessionManager           │
│  ├ SignalingClient ──────┼── WSS ──┐ ┌───┼── SignalingClient        │
│  ├ PeerLink (RTCPeer...) │         ▼ ▼   │  PeerLink                │
│  │   ├ "control" DC ◄────┼─── DTLS/SCTP ─┼──► control DC (JSON)     │
│  │   └ "bulk"    DC ◄────┼─── (direct or ┼──► bulk DC (binary)      │
│  ├ ChatService           │    via TURN)  │                          │
│  └ TransferManager       │               │                          │
│      ├ BulkSender (backpressure, round-robin)                       │
│      └ IncomingTransfer → FileSink (OPFS worker | Disk | Memory)    │
└──────────────────────────┘               └──────────────────────────┘
                 Signaling server (Node + ws): IDs, consent, SDP/ICE relay,
                 TURN credential issuing, rate limits. Never sees file bytes.
```

### 6.1 Signaling (server/)
- WebSocket `/ws`. The server **assigns** IDs (`word-xxxxxx`, crypto-random). A resume token lets a
  client reclaim its ID after a network blip, within a grace period.
- `connect-request` → `incoming-request` → `accept`/`reject` → `paired`. SDP and ICE `signal`
  messages are forwarded **only inside an accepted pairing**.
- Simultaneous mutual requests are merged into one pairing with a deterministic initiator.
- Duplicate requests and requests to busy peers are refused. Pending requests expire.
- `welcome` carries ICE servers, including short-lived TURN credentials
  (`HMAC-SHA1(secret, expiry:id)`, the TURN REST API that coturn and most providers support).
- Per-connection token-bucket rate limits, per-IP connection caps, an origin allow-list,
  `maxPayload`, ping/pong liveness, and expiry of abandoned sessions.

### 6.2 Peer link (src/rtc/)
- Fixed roles: the requester is the offerer. No glare is possible. The responder asks the offerer
  to restart ICE when needed.
- Two **negotiated** channels created on both sides (no `ondatachannel` race):
  `control` (id 0, ordered and reliable, JSON) and `bulk` (id 1, ordered and reliable, binary).
- States: `signaling` → `negotiating` (ICE gathering/checking) → `connected` (pc connected **and**
  both channels open **and** an application `hello` exchanged) → `reconnecting` → `failed` | `closed`.
- Connection timeout, a disconnected grace period, ICE restart with a bounded number of attempts,
  and keepalive pings on the control channel.
- `getStats()` reads the selected candidate pair: host/host = **Direct (LAN)**, srflx/prflx =
  **Direct (NAT traversal via STUN)**, relay = **Relayed (TURN)**, plus RTT.

### 6.3 Transfer engine (src/transfer/)
- **Offer/accept first.** No byte moves until the receiver accepts and picks a sink.
- The sender reads the file in **blocks** (`Blob.slice().arrayBuffer()`, default 1 MiB), prefetching
  one block ahead, and computes SHA-256 per block with WebCrypto (native, async).
- Each block is split into **chunks**. Chunk size = min(configured default of 64 KiB,
  `pc.sctp.maxMessageSize − 9`). It falls back to 16 KiB when `maxMessageSize` is unknown.
- Bulk frames: `CHUNK [u8 type][u32 stream][u32 chunkIndex][payload]` and
  `BLOCK_END [u8 type][u32 stream][u32 blockIndex][32-byte SHA-256]`.
- **Backpressure:** pause above the high-water mark (4 MiB) and resume on `bufferedamountlow`
  (low-water 1 MiB). `send()` exceptions fail the transfer cleanly.
- **Application flow control:** at most W (8) unacknowledged blocks per transfer. The receiver
  acknowledges a block only after it is **verified and written**, in coalesced ack messages. This
  bounds receiver memory to about W × block size, even when the disk is slower than the network.
- **Retry:** a hash mismatch or missing chunk produces a NACK, and the sender re-sends that block
  (bounded attempts).
- **Completion:** the receiver checks the total byte count and a file digest
  (SHA-256 over the concatenated block hashes) against the sender's, then confirms.
- **Receive sinks**, in order of preference:
  1. *Direct to disk* (`showSaveFilePicker`, Chromium desktop) when the user picks it. This is real
     streaming download with no size limit beyond disk.
  2. *OPFS* via a **Web Worker** using `createSyncAccessHandle` (Chrome 102+, Firefox 111+,
     Safari 15.2+). The final `File` is disk-backed, so "Save" does not load it into memory.
  3. *Memory*: Blob segments, capped by a configurable limit. Used where OPFS is unavailable
     (for example private windows).
- Many transfers at once: independent state, round-robin by block on one bulk channel.
  Cancel works per transfer. Chat travels on the control channel and is never queued behind file data.
- Watchdogs: stall timeout (no progress while the link is up) and an offer expiry. These are named,
  configurable constants.
- **No resume claim.** Verified blocks are retried within a live session. A transfer cut by a lost
  connection fails cleanly and frees its temporary storage.

### 6.4 State and UI
- `SessionManager` is a framework-free store (`subscribe`/`getSnapshot`) consumed through
  `useSyncExternalStore`. It is created once, outside React, so StrictMode cannot duplicate
  connections.
- Transfer progress is pushed to the store at most every ~200 ms. Binary data never enters React.
- Components: Header (signaling status), Identity card, Connect card plus incoming-request dialog,
  Session card (state, route, RTT), Files (drop zone, outgoing and incoming lists, accept/reject,
  save, cancel), Chat panel, Transfer history.

### 6.5 Security
- Validation at every boundary: signaling messages (server and client), control messages,
  binary frame headers, and file metadata (size limit, name sanitization, MIME pattern).
- Received files are only ever offered through `<a download>`. They are never opened or rendered.
- TURN secrets live only on the server. The client receives time-limited credentials.
  No `VITE_*` variable carries a TURN credential, because anything named `VITE_*` ends up in the
  public bundle.
- Temporary OPFS data sits in a per-tab directory guarded by a Web Lock. Abandoned directories
  from closed tabs are removed on start-up, and data is deleted on cancel, failure or removal.
- Claims are limited to what the transport provides: DTLS encryption of DataChannels. No extra
  end-to-end claims beyond that.

---

## 7. Proposed structure

```
shared/                 signaling protocol types + peer-ID rules (client & server)
server/                 Node + ws signaling service (own package.json, Dockerfile)
  src/ config.ts registry.ts server.ts turn.ts rateLimit.ts validate.ts index.ts
src/
  config/               runtime configuration from env
  lib/                  emitter, store, formatting, filename sanitization
  signaling/            SignalingClient (reconnect + resume)
  rtc/                  PeerLink, ICE config, stats
  protocol/             control-message schema/validators, binary frames
  transfer/             TransferManager, BulkSender, Outgoing/Incoming, sinks/, worker
  chat/                 ChatService
  session/              SessionManager (+ React hook)
  components/           presentational UI
tests/                  Vitest unit + integration (fake data channels, real signaling server)
e2e/                    Playwright: two real browsers, real WebRTC, real signaling
docs/                   DEPLOYMENT.md, TESTING.md, PROTOCOL.md
```

## 8. Phases
Phases follow the brief (1–10). Progress, files and open problems are tracked in
`OVERHAUL_PROGRESS.md`.

## 9. Known external dependencies (cannot be completed purely in code)
- **TURN server** (coturn or a managed provider) for networks without direct connectivity. The code
  issues credentials and was tested against a local TURN relay. Production needs a deployed one.
- **Cross-network verification** (different ISPs, mobile networks, corporate firewalls) needs two
  physical devices on those networks. See the manual procedure in `docs/TESTING.md`.
- **Signaling host** that supports long-lived WebSockets (Vercel serverless does not).
