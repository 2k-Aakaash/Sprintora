import { defineConfig } from '@playwright/test';

const SIGNALING_PORT = 8790;
const WEB_PORT = 4180;

/**
 * End-to-end tests run two real browser contexts against each other: real WebRTC
 * (ICE, DTLS, SCTP data channels), the real signaling server, and the production build.
 */
export default defineConfig({
  testDir: './e2e',
  timeout: 180_000,
  expect: { timeout: 30_000 },
  fullyParallel: false,
  workers: 1,
  reporter: [['list']],
  use: {
    baseURL: `http://localhost:${WEB_PORT}`,
    trace: 'retain-on-failure',
  },
  webServer: [
    {
      command: 'node e2e/turn-server.cjs',
      // UDP only, so there is no TCP port to probe: wait for its ready line instead.
      wait: { stdout: /TURN test relay listening/ },
      reuseExistingServer: false,
      timeout: 30_000,
    },
    {
      command: 'npm --prefix server run build && node server/dist/server/src/index.js',
      url: `http://127.0.0.1:${SIGNALING_PORT}/healthz`,
      env: {
        PORT: String(SIGNALING_PORT),
        HOST: '127.0.0.1',
        SERVER_SECRET: 'e2e-secret',
        RESUME_GRACE_MS: '5000',
        // Local test relay (e2e/turn-server.cjs) so the TURN path can be exercised with ?relay=1.
        TURN_URLS: 'turn:127.0.0.1:3479?transport=udp',
        TURN_USERNAME: 'e2euser',
        TURN_CREDENTIAL: 'e2epass',
      },
      reuseExistingServer: false,
      timeout: 120_000,
    },
    {
      command: `npx vite build && npx vite preview --port ${WEB_PORT} --strictPort`,
      url: `http://localhost:${WEB_PORT}`,
      env: { VITE_SIGNALING_URL: `ws://localhost:${SIGNALING_PORT}/ws` },
      reuseExistingServer: false,
      timeout: 180_000,
    },
  ],
  projects: [{ name: 'e2e' }],
});
