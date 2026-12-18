# Overhaul progress

Branch `overhaul`. All test counts below are actual results from runs on the development machine
(Windows 11, Intel i5-13500, Node 26, Playwright 1.66 with Chromium and Firefox 162).

## Phase 1 — Repository analysis ✅
- Cloned the repository. The working folder was empty.
- Traced every flow in the original `App.jsx` and components, and checked PeerJS 1.5.4 internals in `node_modules`
  (auto-answer before consent, BinaryPack copies, 16,300-byte chunker, 50 ms buffer polling, no ICE restart).
- Wrote `OVERHAUL_PLAN.md`: architecture, defects with line references, root causes, and the decision for native
  WebRTC, TypeScript and dropping antd.

## Phase 2 — Signaling and connection architecture ✅
- New: `shared/peerId.ts`, `shared/signaling.ts`, `server/` (config, ids, registry, rateLimit, turn, server, index,
  Dockerfile, .env.example), `src/signaling/SignalingClient.ts`.
- Server-assigned IDs (CSPRNG, original word list), stateless resume tokens, consent-gated pairing,
  merged mutual requests, signal relay only inside a pairing, grace period, restore after a restart, rate limits,
  origin allow-list, per-IP cap, heartbeat, `/healthz`, TURN REST credentials.
- Tests: `server/test/signaling.test.ts`, **20/20**. Runs against the real WebSocket server; the TURN HMAC is
  cross-checked with OpenSSL.

## Phase 3 — WebRTC data channels ✅
- New: `src/rtc/PeerLink.ts`, `iceConfig.ts`, `stats.ts`.
- Fixed offerer/answerer roles (no glare), negotiated `control` and `bulk` channels, trickle ICE with a candidate
  queue, connect timeout, disconnect grace, bounded ICE restarts, app-level `hello` before "connected",
  selected-pair route classification, `?debug=1` diagnostics.
- **Bug found by the reliability test and fixed:** `iceCandidatePoolSize: 2` caused 4/25 failed setups in
  Chromium. Without it: 0 failures in 85 consecutive rounds (`e2e/reliability.spec.ts`, median setup ≈ 180 ms).

## Phase 4 — File transfer engine ✅
- New: `src/protocol/frames.ts`, `src/protocol/control.ts`, `src/transfer/*` (TransferManager, BulkSender,
  Outgoing/IncomingTransfer, constants, hashing, ProgressMeter, sinks: OPFS worker, disk, memory, storage service).
- Tests: `tests/transfer.test.ts`, **22/22**. Real engine over a simulated data channel with backpressure, buffer
  overflow and fault injection. Covers integrity, boundary sizes, empty file, 48 MiB with bounded buffer,
  chunk-size negotiation, concurrency fairness, reject, cancel either side, missing, corrupt, wrong-length and
  duplicate frames, retry exhaustion, link loss, storage failure, size limit, stall, offer expiry, malformed
  frames, cleanup, offer flooding.
- **Bug found and fixed:** a duplicate BLOCK_END arriving while the first copy was still being hashed caused
  needless retransmissions. Fixed with a per-block state (receiving → verifying → stored).

## Phase 5 — Chat ✅
- New: `src/chat/ChatService.ts`. IDs, timestamps (local receive time), sending → sent → delivered or failed,
  dedupe, 500-message history, failure marking on disconnect. Runs on the control channel.
- E2E: chat delivered in **43–57 ms while a 150 MB transfer was in progress**.

## Phase 6 — Recovery and error handling ✅
- `SessionManager`: signaling reconnect with backoff and ID resume, ICE restart while reconnecting, transfers
  paused (watchdogs suspended) during reconnects, clean teardown, actionable error texts (for example "probably
  needs a TURN relay, and none is configured"), "Connect again", warning before leaving during a transfer.

## Phase 7 — UI ✅
- New `src/App.tsx`, `src/components/*`, `src/styles/app.css`. Removed the old JSX and antd.
- Kept the identity: palette, Sharp Sans and Roc Grotesk, wordmark, tagline, favicon. Responsive: 3 columns,
  then tabs, then a single column.
- Bundle: **850 KB → 228 KB JS (268 → 72 KB gzip)**.

## Phase 8 — Performance ✅ (see table in docs/TESTING.md)
- Measured 1 MB – 1 GB in real Chromium (1 GB: 31.8 s, 32.2 MB/s, receiver heap peak 10 MB, zero long tasks, SHA-256 match; see docs/TESTING.md). TURN relay E2E test passes against a local relay. JS heap stays flat at about 5 MB regardless of size, with zero long tasks.
- Investigated the slow first transfer of a session: the sender finishes in about 0.2 s, but the bytes reach the
  receiver's data channel in bursts about 2 s apart, before any app code runs. The delay is in the browser's SCTP
  transport on a fresh association, not in the engine. Likely cause: early packet loss on loopback recovered by
  retransmission timeouts (not proven with a packet capture). It is documented and not worked around.
- Switched ack coalescing from `setTimeout` to a microtask, so background-tab timer throttling cannot delay acks.

## Phase 9 — Security ✅
- Validation at all three protocol layers and on the server. Filename and MIME sanitization (including bidi
  tricks). Downloads only. Offer-flood cap (100). Receiver memory bound per transfer. No credentials in the bundle
  (verified by scanning `dist/`). CSP and security headers in `vercel.json`. Abandoned OPFS data cleaned up with
  Web Locks.

## Phase 10 — Testing and deployment docs ✅
- `docs/DEPLOYMENT.md`, `docs/PROTOCOL.md`, `docs/TESTING.md`, `README.md`, `vercel.json`, `server/Dockerfile`.

## Outstanding problems / not done
- **Cross-network tests on physical devices** (different ISPs, mobile data, CGNAT, corporate firewall) need two
  real devices and a deployed TURN server. Procedure: `docs/TESTING.md`. Not performed.
- **ICE restart recovery** is implemented but not covered by an automated test.
- **Direct-to-disk ("Save to…")** cannot be automated, because Playwright cannot drive the native save dialog.
  Manual check only.
- **Safari** was not tested. Playwright's WebKit on Windows has no WebRTC data channels. Needs a Mac or iOS
  device. OPFS sync access handles are supported from Safari 15.2.
- **Managed-TURN providers** with their own credential APIs need an adapter in `server/src/turn.ts`.
- **Horizontal scaling** of signaling needs shared state (for example Redis). A single instance only.
- **Font licence:** Roc Grotesk is loaded from a "FONTSPRINGDEMO" file, which is a demo licence. Owner decision.
