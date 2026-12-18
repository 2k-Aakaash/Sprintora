# Testing Sprintora

## Automated tests

| Suite | Command | What is real | Count |
|---|---|---|---|
| Transfer engine | `npm test` (`tests/transfer.test.ts`) | Real engine, hashing, sinks. Simulated data channel with backpressure, overflow and fault injection | 22 |
| Protocol and units | `npm test` (`tests/protocol.test.ts`) | Validators, frames, sanitization, IDs, route classification, chat | 45 |
| Signaling server | `npm test` (`server/test/signaling.test.ts`) | Real HTTP and WebSocket server and clients | 20 |
| End to end | `npm run test:e2e` | Production build, real signaling server, real WebRTC between browser contexts, Chromium and Firefox, local TURN relay | 19 |
| Performance | `npm run test:perf` | As E2E, with CDP heap sampling | 1 (5 sizes) |

The E2E suite starts its own signaling server (port 8790), static preview (4180) and a **test-only** TURN relay
(`e2e/turn-server.cjs`, node-turn, UDP 3479).

### E2E coverage

Connection with consent, decline, invalid, unknown and own IDs, invite link, end session from either side, peer
closing the tab mid-transfer, chat both ways with receipts and HTML-escaping, chat latency during a 150 MB
transfer, multiple files (text, PNG, PDF, empty, 40 MB video) verified by SHA-256 of the actual download, receiver
decline, sender cancel, Chromium↔Firefox both directions, forced **TURN relay** (connect, chat, 8 MB file), and
connection-setup reliability (repeated rounds; set `SPRINTORA_RELIABILITY_ROUNDS`).

`e2e/ui.spec.ts` covers the interface itself: dark default, light and system themes and their persistence, copy ID
and invite link (read back from the real clipboard), invalid-ID feedback, window-wide drag and drop, chat
Enter / Shift+Enter, and the chat history scrolling independently of the page on narrow layouts (with Lenis active).

## Measured performance

Chromium ↔ Chromium over loopback, production build, receiving into OPFS. Loopback removes network limits, so this
is the app's own overhead; real throughput is bounded by the network path.

| Size | Time | Throughput | Sender JS heap peak | Receiver JS heap peak | Receiver long tasks | Max timer drift | SHA-256 match |
|---|---|---|---|---|---|---|---|
| 1 MB | 0.2 s | — | ~5 MB | ~5 MB | 0 | 15 ms | yes |
| 10 MB | 2.8 s (first transfer of the session; 0.8 s when repeated) | 3.6 MB/s (12.5 MB/s repeated) | ~5 MB | ~5 MB | 0 | 15 ms | yes |
| 100 MB | 3.3 s | 30.1 MB/s | ~5 MB | ~5 MB | 0 | 15 ms | yes |
| 500 MB | 16.0 s | 31.2 MB/s | ~5 MB | ~5 MB | 0 | 15 ms | yes |
| 1 GB (1024 MB) | 31.8 s | 32.2 MB/s | 7 MB | 10 MB | 0 | 7 ms | yes |

Rows up to 500 MB were measured with the previous UI; the 1 GB row was measured after the shadcn/GSAP redesign (the
heap is a few MB higher from the larger UI bundle, still flat with file size). The receiver runs in a persistent
profile: Playwright's default context is incognito-like, and its in-memory storage cannot hold 1 GB (an earlier
attempt failed with `QuotaExceededError`). Private windows have the same limit for real users; the app tells them
to use "Save to…" or a normal window.

- **Memory:** the sending and receiving tabs' JS heaps stay at about 5 MB whatever the file size. Files are read
  1 MiB at a time and written to disk as they are verified.
- **Responsiveness:** zero long tasks (≥ 50 ms) on the receiving tab during any transfer. A 50 ms interval
  timer was never more than about 15 ms late.
- **First transfer of a session:** about 2 s of extra latency. The sender's data is handed to the browser within
  about 0.2 s, but reaches the receiving data channel in bursts about 2 s apart: the delay is inside the browser's
  SCTP transport on a fresh association. Likely cause: early packet loss on loopback recovered by retransmission
  timeouts. That has not been confirmed with a packet capture. Later transfers are not affected.

## Browser support and limitations

| | Chromium (Chrome, Edge) | Firefox | Safari |
|---|---|---|---|
| Tested here | ✅ automated | ✅ automated (with Chromium) | ❌ not tested (no WebRTC in Playwright WebKit on Windows) |
| Receive into OPFS | 102+ | 111+ (not in private windows) | 15.2+ (expected; untested) |
| Save directly to disk ("Save to…") | ✅ desktop | ❌ | ❌ |
| Fallback without OPFS | in memory, up to `VITE_MEMORY_RECEIVE_LIMIT_MB` (512 MB) | same | same |

- Max file size is bounded by `VITE_MAX_FILE_SIZE_MB` and by the receiver's free storage quota. OPFS quota is a
  share of free disk; Sprintora checks it before accepting. With "Save to…" only disk space limits it.
- Mobile browsers may suspend background tabs, which pauses or breaks a transfer. Keep Sprintora in the
  foreground on phones.
- Pages must be served over HTTPS (or `localhost`).

## Manual tests that need real devices

Automation runs on one machine, so it can't produce different NATs, ISPs or mobile networks. Use two devices
and a deployed stack (see DEPLOYMENT.md). For every scenario, record the session card's **route** line and the
**Connection diagnostics** panel.

| # | Scenario | Expected route |
|---|---|---|
| 1 | Both on the same Wi-Fi | Direct connection |
| 2 | Different Wi-Fi networks (two homes or offices) | Direct (NAT traversal) for most home routers |
| 3 | Phone on mobile data ↔ laptop on Wi-Fi | Direct (NAT traversal), or Relayed via TURN on carrier-grade NAT |
| 4 | Both on different mobile carriers | Often Relayed via TURN |
| 5 | One side on a corporate network that blocks UDP | Relayed via TURN (`turns:` on 5349 or 443) |
| 6 | Any of the above with `?relay=1` on both sides | Must show Relayed via TURN. Proves the TURN fallback |
| 7 | No TURN configured, restrictive NAT | Fails within about 30 s with the "needs a TURN relay" message |

Per scenario:
1. Open the app on both devices, connect, accept, then exchange a chat message both ways.
2. Send a 100 MB file and a group of small files. Check the speed display, then save and compare checksums
   (`certutil -hashfile file SHA256` / `shasum -a 256 file`).
3. **Network switch (ICE restart):** during a 500 MB transfer, turn Wi-Fi off on the phone so it moves to mobile
   data. Expected: status "Reconnecting", then "Connection recovered", and the transfer continues. If recovery is
   impossible: "could not be recovered" and the transfer fails cleanly.
4. Cancel a transfer from each side, and decline an offer.
5. Close one tab mid-transfer. The other side must show Disconnected, and the transfer Failed.

### Testing on real devices during development

Phones reach your dev machine over the LAN, but `http://192.168.x.x` is not a secure context. Use an HTTPS tunnel
for **both** ports (app and signaling) or a TLS dev certificate, and set `VITE_SIGNALING_URL` to the `wss://` tunnel
URL.

## Running the suites

```bash
npm ci && npm ci --prefix server
npx playwright install chromium firefox
npm test
npm run test:e2e
SPRINTORA_PERF_SIZES=1,10,100,500,1024 npm run test:perf
```
