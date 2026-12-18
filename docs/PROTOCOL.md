# Sprintora protocols

There are three layers. Each one validates every message it receives and drops anything malformed.

## 1. Signaling (WebSocket, JSON) — `shared/signaling.ts`

Client → server: `hello`, `connect-request`, `cancel-request`, `respond`, `signal`, `end-session`, `refresh-ice`.
Server → client: `welcome`, `incoming-request`, `request-cancelled`, `request-result`, `paired`, `signal`,
`session-ended`, `peer-presence`, `ice-servers`, `error`.

```
A                        server                        B
|-- hello -------------->|                             |
|<- welcome(id, token, iceServers) ---|                |
|-- connect-request(B) ->|-- incoming-request(A) ----->|
|                        |<-- respond(A, accept) ------|
|<- request-result(accepted)                           |
|<- paired(B, offerer) --|-- paired(A, answerer) ----->|
|-- signal(offer) ------>|-- signal(offer) ----------->|
|<- signal(answer) ------|<-- signal(answer) ----------|
|<=> signal(candidate)… trickle ICE, both directions ...>|
```

Rules enforced by the server:
- IDs are assigned by the server. A resume token (`HMAC(SERVER_SECRET, id)`) reclaims an ID after a reconnect or a
  server restart. When two connections hold the same token, the newer one wins and the old socket is closed with
  code 4001.
- `signal` is relayed **only** between two peers paired with each other. A pairing exists only after an explicit
  accept, a mutual request (both asked each other: the first requester becomes offerer), or mutual session claims
  after a server restart.
- One outgoing request and one pairing per peer. Requests expire (`REQUEST_TTL_MS`). Disconnected peers keep
  their ID and pairing for `RESUME_GRACE_MS`. After that their partner receives `session-ended(peer-gone)`.
- Limits: 64 KiB per message, token-bucket rates per socket, separate connect-request rate, concurrent sockets per
  IP, origin allow-list.

## 2. Control channel (RTCDataChannel `control`, id 0, ordered and reliable, JSON) — `src/protocol/control.ts`

| Message | Direction | Meaning |
|---|---|---|
| `hello {v, app}` | both | Handshake. The link counts as connected only after receiving it |
| `bye` | both | Graceful close |
| `chat {id, text, ts}` / `chat-ack {id}` | both | Chat, max 4,000 chars. The ack drives "delivered" |
| `file-offer {id, stream, name, size, mime, lastModified, chunkSize, blockSize}` | sender | Proposes a file. No data flows yet |
| `file-accept` / `file-reject {reason}` | receiver | Consent decision |
| `file-ack {blocks[]}` | receiver | Blocks verified (SHA-256) **and** written to storage |
| `file-nack {block, reason}` | receiver | Block incomplete or corrupt, so resend it |
| `file-end {digest}` | sender | All blocks acked. `digest` = SHA-256 of all block hashes |
| `file-done` | receiver | Whole-file digest and size verified. Transfer complete |
| `file-cancel` / `file-error {reason}` | both | Stop. Both sides free resources |

## 3. Bulk channel (RTCDataChannel `bulk`, id 1, ordered and reliable, binary) — `src/protocol/frames.ts`

```
CHUNK      [u8 1][u32 stream][u32 chunkIndex][payload]          9-byte header
BLOCK_END  [u8 2][u32 stream][u32 blockIndex][32-byte SHA-256]  41 bytes
```

- **Chunk** = one data-channel message: min(64 KiB, `sctp.maxMessageSize − 9`), or 16 KiB − 9 when the
  browser does not report the limit.
- **Block** = a whole number of chunks, about 1 MiB. It is the unit of hashing, acknowledgement and retransmission.
- **Sender flow control:** stops at `bufferedAmount > 4 MiB` and resumes on `bufferedamountlow` (threshold 1 MiB).
  At most 8 unacknowledged blocks per transfer. Transfers take turns block by block.
- **Receiver:** assembles each block in its own buffer (max 16 open per transfer). On BLOCK_END it checks that every
  chunk is present and the hash matches, writes to storage at the block's offset, then acks. Duplicates are ignored,
  and a duplicate BLOCK_END for a stored block is re-acked. Wrong-length or missing chunks are NACKed.
- Retransmission: up to 3 per block, after which the transfer fails. Stall watchdog: 45 s without progress while
  the link is healthy. Unanswered offers are withdrawn after 10 minutes.
- **Not resumable:** if the peer connection is lost, active transfers fail and partial data is deleted. On a short
  interruption the link attempts ICE restarts (up to 3), which by the WebRTC design keep the same data channels, so
  transfers pause and continue. This recovery path is implemented but **not covered by automated tests**: browser
  automation cannot cut one tab's UDP traffic. See the manual network-switch test in `TESTING.md`.
