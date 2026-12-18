# Sprintora

**Work faster than your Wi-Fi buffering.** Send files and chat directly between two browsers, on any network.

Open Sprintora, share your ID (`falcon-7k3m9q`), and the other person connects. After you accept, you can chat and
send files of any size. Files and messages go **peer-to-peer** over encrypted WebRTC data channels. A TURN
relay is used only when the two networks cannot reach each other directly, and the data stays encrypted
end-to-end between the browsers.

## Features

- ID-based connections with explicit consent, on any two networks (direct P2P first, TURN relay as fallback)
- Live connection state and route: *Direct*, *Direct (NAT traversal)*, or *Relayed via TURN*, with round-trip time
- File transfer engine built for large files:
  - reads files incrementally (`Blob.slice`), never whole files into memory
  - real backpressure (`bufferedAmount` / `bufferedamountlow`) and an acknowledgement window
  - SHA-256 per 1 MiB block plus a whole-file digest; corrupt or missing blocks are re-sent automatically
  - receives into browser storage (OPFS, via a Web Worker), straight to disk (Chromium "Save to…"), or into memory
    as a fallback
  - several files at once, accept/decline per file, cancel either side, speed and time left
- Chat with delivery receipts that stays responsive during big transfers (separate data channel)
- Session history of transfers; files are only ever *downloaded*, never opened by the app

## Quick start (development)

```bash
npm ci
npm ci --prefix server
npm run dev:server      # signaling server on :8787
npm run dev             # app on http://localhost:5173
```

Open two browser windows (or two devices) at the app URL, copy one ID into the other and connect.
Other devices on your LAN need HTTPS: browsers only enable the required APIs on secure origins.
See [docs/TESTING.md](docs/TESTING.md#testing-on-real-devices).

## Commands

| Command | Does |
|---|---|
| `npm run dev` / `npm run dev:server` | Frontend dev server / signaling server |
| `npm run build` | Type-check and production build to `dist/` |
| `npm test` | Unit and integration tests (Vitest) |
| `npm run test:e2e` | Real-browser tests: Chromium and Firefox, real WebRTC, local TURN relay |
| `npm run test:perf` | 1 MB – 1 GB throughput, memory and responsiveness measurements |
| `npm run typecheck` / `npm run lint` | Static checks |

## Documentation

- [docs/DEPLOYMENT.md](docs/DEPLOYMENT.md): frontend (Vercel), signaling server, STUN/TURN, environment, costs
- [docs/PROTOCOL.md](docs/PROTOCOL.md): signaling, control and bulk-data protocols
- [docs/TESTING.md](docs/TESTING.md): test strategy, results, browser limitations, manual network tests
- [OVERHAUL_PLAN.md](OVERHAUL_PLAN.md): analysis of the original code and the architecture decisions
- [OVERHAUL_PROGRESS.md](OVERHAUL_PROGRESS.md): phase-by-phase progress log

## Project layout

```
shared/     signaling protocol and peer-ID rules (used by client and server)
server/     signaling service (Node + ws)
src/
  signaling/  WebSocket client with reconnect and ID resume
  rtc/        PeerLink (RTCPeerConnection lifecycle, ICE restart, stats)
  protocol/   control messages and binary frames
  transfer/   transfer engine, storage sinks, OPFS worker
  chat/       chat service
  session/    SessionManager: app state outside React
  components/ UI (React + shadcn/ui on Tailwind CSS v4; ui/ holds the shadcn primitives)
  lib/        helpers, theme store, GSAP/Lenis motion setup
  styles/     globals.css: design tokens for the dark and light themes
tests/      Vitest      e2e/  Playwright
```

## Security notes

DataChannels are encrypted with DTLS by WebRTC; Sprintora adds no further end-to-end cryptography and does not
claim to. Integrity hashes detect corruption, not tampering by a malicious peer. Received filenames are sanitized
and files are only offered for download. TURN credentials are issued at runtime by the signaling server and
expire; none are in the frontend bundle.
