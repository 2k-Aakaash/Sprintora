# Deploying Sprintora

Sprintora has three independently deployable parts:

| Part | What it does | Carries file data? | Where |
|---|---|---|---|
| **Frontend** (Vite static build) | The app | No | Any static host: Vercel, Netlify, S3+CDN… |
| **Signaling server** (`server/`, Node + `ws`) | Issues IDs, routes consent, relays SDP/ICE, issues TURN credentials | **Never** | A host with long-lived WebSockets |
| **TURN server** (coturn or managed) | Relays encrypted traffic when no direct path exists | Yes, but only DTLS-encrypted bytes it cannot read, and only for relayed sessions | A VM with a public IP, or a provider |

STUN is a lightweight public service (Google STUN by default) and needs no deployment.

```
 browser ──HTTPS──▶ frontend (static)
 browser ──WSS────▶ signaling server ──(credentials only)──▶ browser
 browser ◀═══ DTLS/SCTP, direct P2P (preferred) ═══▶ browser
 browser ◀═══ DTLS/SCTP via TURN (fallback) ═══════▶ browser
```

## 1. Requirements that apply to everything

- **HTTPS is mandatory for the frontend.** WebCrypto, OPFS, the clipboard and the File System Access API exist only in
  secure contexts. Over plain HTTP the app shows an explanatory screen instead of running. `localhost` counts as
  secure for development.
- **WSS is mandatory for signaling in production.** An HTTPS page cannot open `ws://` (mixed content).
- Frontend and signaling may use different domains. Put the frontend's exact origin in the server's `ALLOWED_ORIGINS`.

## 2. Frontend (Vercel)

`vercel.json` is included. It sets the build command, an SPA rewrite and security headers (CSP, nosniff,
no-referrer, frame-ancestors none).

1. Import the repository in Vercel (framework preset: Vite).
2. Set the environment variables (Project → Settings → Environment Variables):

| Variable | Example | Notes |
|---|---|---|
| `VITE_SIGNALING_URL` | `wss://signal.sprintora.example/ws` | **Required.** If omitted, the app uses `wss://<same host>/ws`, which only works when the signaling server sits behind the same domain |
| `VITE_STUN_URLS` | `stun:stun.example.org:3478` | Optional extra STUN, merged with the server's list |
| `VITE_MAX_FILE_SIZE_MB` | `16384` | Largest file a user may send or accept |
| `VITE_MEMORY_RECEIVE_LIMIT_MB` | `512` | Cap for the in-memory fallback (no OPFS) |
| `VITE_CHUNK_SIZE_KB` | `64` | Capped automatically by the negotiated SCTP limit |
| `VITE_ICE_TRANSPORT_POLICY` | `all` | `relay` forces TURN; use only for testing |

> Every `VITE_*` value is compiled into the public JavaScript. **Never put a TURN credential in a `VITE_` variable.**
> The frontend gets TURN credentials from the signaling server at runtime.

3. Deploy. The CSP allows `connect-src 'self' wss:`. Fonts are bundled, so `font-src 'self'` is enough.
   `style-src` includes `'unsafe-inline'` because the toast library (Sonner) and the dialog scroll lock
   (Radix) insert `<style>` elements at runtime; scripts remain `'self'` only.

GitHub Pages or any static host works too: serve `dist/` with an SPA fallback to `index.html` and send the
same headers.

## 3. Signaling server

Vercel serverless functions **cannot** hold WebSockets open. Run the server on a platform with persistent
processes: Fly.io, Render, Railway, Google Cloud Run (WebSockets supported, set a request timeout ≥ 60 min), a VM, or
Kubernetes.

### Configuration (`server/.env.example`)

| Variable | Required | Purpose |
|---|---|---|
| `PORT` / `HOST` | – | Default `8787` / `0.0.0.0` |
| `ALLOWED_ORIGINS` | **yes** | Comma-separated exact origins, e.g. `https://sprintora.example`. Empty means any site may use your server (logged as a warning) |
| `SERVER_SECRET` | **yes** | Random 32+ bytes (`openssl rand -hex 32`). Signs resume tokens so users keep their ID across server restarts and redeploys |
| `TRUST_PROXY` | behind proxy | `true` to read the client IP from `X-Forwarded-For` (only behind a proxy you control) |
| `STUN_URLS` | – | Defaults to Google public STUN |
| `TURN_URLS` + `TURN_SECRET` | recommended | TURN REST API (see §4) |
| `TURN_TTL_SECONDS` | – | Credential lifetime, default 6 h. Clients refresh at 80 % of the TTL |
| `TURN_USERNAME` + `TURN_CREDENTIAL` | alternative | Static credentials. Every client can read them; prefer `TURN_SECRET` |
| `MAX_CONNECTIONS_PER_IP`, `MESSAGE_RATE`, `MESSAGE_BURST`, `REQUESTS_PER_MINUTE`, `REQUEST_BURST`, `MAX_PEERS`, `MAX_PENDING_INCOMING` | – | Abuse limits (defaults in `.env.example`) |
| `REQUEST_TTL_MS`, `RESUME_GRACE_MS`, `HEARTBEAT_MS` | – | Timing |

### Run

```bash
# bare Node (>= 20)
npm ci --prefix server
npm --prefix server run build
ALLOWED_ORIGINS=https://sprintora.example SERVER_SECRET=... node server/dist/server/src/index.js

# Docker (build context = repository root, because the server shares /shared with the frontend)
docker build -f server/Dockerfile -t sprintora-signaling .
docker run -p 8787:8787 --env-file server/.env sprintora-signaling
```

Endpoints: `GET /healthz` returns `{ ok, peers, online }` for load balancer checks, and `/ws` is the WebSocket.

### Oracle Cloud Always Free (Docker Compose + Caddy)

Ready-made files are in `deploy/oracle/`: the signaling server, Caddy (automatic Let's Encrypt HTTPS) and an
optional coturn relay. Oracle's Always Free tier includes Arm (Ampere A1) VMs; all three images are multi-arch.
These files have been checked for YAML validity only. They were not run here (no Docker on the build machine),
so verify each step below.

1. **Create the VM.** Compute > Instances > Create. Image: Ubuntu 24.04. Shape: `VM.Standard.A1.Flex`
   (1 OCPU / 6 GB is plenty). Add your SSH key. Note the public IP and, under Primary VNIC, the private IP.
2. **Open ports in Oracle's network.** Instance > Subnet > Security List > Add Ingress Rules, source
   `0.0.0.0/0`: TCP 80, TCP 443. For TURN also: UDP 3478, TCP 3478, UDP 49152–49352.
3. **Open the same ports on the VM itself.** Oracle's Ubuntu images block them with iptables by default:

   ```sh
   sudo iptables -I INPUT 6 -p tcp -m multiport --dports 80,443 -j ACCEPT
   # TURN only:
   sudo iptables -I INPUT 6 -p tcp --dport 3478 -j ACCEPT
   sudo iptables -I INPUT 6 -p udp -m multiport --dports 3478,49152:49352 -j ACCEPT
   sudo netfilter-persistent save
   ```
4. **DNS.** Point an A record (for example `signal.yourdomain.com`, or a free DuckDNS name) at the public IP.
   Caddy cannot get a certificate until this resolves.
5. **Install Docker and get the code.**

   ```sh
   curl -fsSL https://get.docker.com | sudo sh
   sudo usermod -aG docker $USER && newgrp docker
   git clone https://github.com/2k-Aakaash/Sprintora.git && cd Sprintora/deploy/oracle
   cp .env.example .env && nano .env
   ```

   Set `SIGNALING_DOMAIN`, `ACME_EMAIL`, `ALLOWED_ORIGINS` (your Vercel URL) and `SERVER_SECRET`
   (`openssl rand -hex 32`). **`ALLOWED_ORIGINS` is required:** when empty, any website can use the server.
6. **Start it.**

   ```sh
   docker compose up -d --build
   docker compose logs -f caddy        # wait for "certificate obtained successfully"
   ```

   Check from your own computer: `curl -i https://signal.yourdomain.com/ws` should return `404` with the text
   "Sprintora signaling service. Connect with a WebSocket to /ws." That proves HTTPS, Caddy and the server work;
   a plain GET is not a WebSocket upgrade, so the 404 is expected. Any other path gets Caddy's own "Not found".
7. **Point the frontend at it.** In Vercel > Project > Settings > Environment Variables, set
   `VITE_SIGNALING_URL=wss://signal.yourdomain.com/ws`, then redeploy (the value is compiled into the bundle).
   The header should then show **Online** and an ID.
8. **Optional TURN.** In `.env` set `TURN_SECRET` (`openssl rand -hex 32`), `PUBLIC_IP`, `PRIVATE_IP` and
   `TURN_URLS=turn:signal.yourdomain.com:3478?transport=udp,turn:signal.yourdomain.com:3478?transport=tcp`, then
   `docker compose --profile turn up -d`. Test it by opening the app with `?relay=1` on two devices: the session
   must show **Relayed via TURN**. Only set `TURN_URLS` while coturn is running, or clients will be told to use a
   relay that is not there. This setup has no `turns:` (TLS) listener, so firewalls that allow only HTTPS
   traffic can still block the relay.

**Updating:** `git pull && docker compose up -d --build`. **Logs:** `docker compose logs -f signaling`.
**Restarts:** every service has `restart: unless-stopped`, and Docker starts on boot, so the stack comes back
after a VM reboot. Peer IDs survive restarts because `SERVER_SECRET` is fixed.

### TLS and proxies

Terminate TLS at your platform or reverse proxy and forward WebSocket upgrades. nginx example:

```nginx
location /ws {
  proxy_pass http://127.0.0.1:8787;
  proxy_http_version 1.1;
  proxy_set_header Upgrade $http_upgrade;
  proxy_set_header Connection "upgrade";
  proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
  proxy_read_timeout 1h;
}
```

### Scaling

State (IDs, pairings) lives in memory in one process. One small instance handles thousands of idle peers: each
peer is one WebSocket plus a few small messages per session. Running several instances behind a load balancer does
**not** work as-is, even with sticky sessions: two peers connected to different instances cannot reach each other.
Scaling out needs cross-instance routing, for example backing `Registry` (`server/src/registry.ts`) with Redis
pub/sub. Until that is needed, run a single instance and scale it vertically.

## 4. TURN

STUN lets peers discover their public addresses. That is enough for many home networks, but not for **symmetric
NATs, carrier-grade NAT on some mobile networks, and corporate firewalls that block UDP**. Those users can only
connect through a TURN relay. **Without TURN, a share of connections will fail.** The app then says so explicitly
("these networks probably need a TURN relay, and none is configured").

### coturn (self-hosted)

`/etc/turnserver.conf`:

```ini
listening-port=3478
tls-listening-port=5349
fingerprint
use-auth-secret
static-auth-secret=<same value as TURN_SECRET on the signaling server>
realm=turn.sprintora.example
cert=/etc/letsencrypt/live/turn.sprintora.example/fullchain.pem
pkey=/etc/letsencrypt/live/turn.sprintora.example/privkey.pem
total-quota=200
stale-nonce=600
no-cli
no-multicast-peers
# Do not let the relay reach private networks:
denied-peer-ip=10.0.0.0-10.255.255.255
denied-peer-ip=172.16.0.0-172.31.255.255
denied-peer-ip=192.168.0.0-192.168.255.255
denied-peer-ip=127.0.0.0-127.255.255.255
```

Open UDP+TCP 3478, TCP 5349, and the relay port range (default UDP 49152–65535). Then on the signaling server:

```
TURN_URLS=turn:turn.sprintora.example:3478?transport=udp,turn:turn.sprintora.example:3478?transport=tcp,turns:turn.sprintora.example:5349?transport=tcp
TURN_SECRET=<static-auth-secret>
```

`turns:` on 5349 (TLS over TCP) gets through most corporate firewalls that only allow HTTPS-like traffic. If
possible, also serve TURN-TLS on port 443 from a dedicated IP.

### Managed TURN

Any provider that supports the TURN REST API shared secret (coturn-compatible) works with `TURN_SECRET` as-is.
Providers with their own credential APIs (for example Cloudflare Realtime TURN or Twilio Network Traversal) need a
small adapter in `server/src/turn.ts` (`buildIceServers`), which is the single integration point. Calling the
provider's API there keeps their API key on the server. This adapter is **not implemented**, because it cannot be
tested without an account.

### Bandwidth and cost

- A relayed transfer passes through TURN **twice** (in from the sender, out to the receiver). Relaying a 1 GB file
  costs about **2 GB of TURN bandwidth**. Direct connections cost nothing.
- How many sessions need TURN depends on your users' networks. Watch your TURN server's traffic, or Sprintora's
  "Relayed via TURN" route indicator, to measure it.
- Managed TURN is usually billed per GB relayed. Check current provider pricing. Self-hosted coturn costs VM
  egress. Use `total-quota`, `user-quota` and `max-bps` to cap abuse.
- TURN credentials from `TURN_SECRET` are per peer and expire (`TURN_TTL_SECONDS`), which limits misuse of a
  leaked credential.

## 5. Domain layout (example)

| Name | Points to |
|---|---|
| `sprintora.example` | Vercel (frontend) |
| `signal.sprintora.example` | Signaling server (TLS terminated, WSS on `/ws`) |
| `turn.sprintora.example` | TURN VM public IP (TLS cert for `turns:`) |

Then `VITE_SIGNALING_URL=wss://signal.sprintora.example/ws` and `ALLOWED_ORIGINS=https://sprintora.example`.

## 6. Production checklist

- [ ] Frontend on HTTPS with the `vercel.json` headers
- [ ] `VITE_SIGNALING_URL` uses `wss://`
- [ ] `ALLOWED_ORIGINS` and `SERVER_SECRET` set on the signaling server
- [ ] `TRUST_PROXY=true` only if behind your own proxy
- [ ] TURN deployed (`turn:` UDP+TCP and `turns:` TLS), with `TURN_SECRET` matching
- [ ] Test with `?relay=1` on two devices: the session card must show **Relayed via TURN**
- [ ] `/healthz` monitored, and the signaling logs (JSON lines) collected
