import { chromium, expect, firefox, test, type Browser, type BrowserContext, type Page } from '@playwright/test';
import { connect, fixture, transferRow, type Peer } from './helpers';

/*
 * Voice, video and screen sharing with real WebRTC media. Chromium's fake capture devices feed
 * a real test pattern and a beep through the real getUserMedia path; assertions measure what
 * actually arrives (audio energy through WebAudio, decoded video frames), not UI state.
 */

const MEDIA_ARGS = [
  '--use-fake-device-for-media-stream',
  '--use-fake-ui-for-media-stream',
  '--autoplay-policy=no-user-gesture-required',
  '--auto-select-desktop-capture-source=Entire screen',
];

let browser: Browser;
const contexts: BrowserContext[] = [];

test.beforeAll(async () => {
  browser = await chromium.launch({ args: MEDIA_ARGS });
});
test.afterAll(async () => {
  await browser.close();
});
test.afterEach(async () => {
  for (const c of contexts.splice(0)) await c.close().catch(() => {});
});

/** Records every captured track so the test can check that hardware is released. */
const TRACK_RECORDER = () => {
  const w = window as unknown as { __tracks: MediaStreamTrack[]; __failMedia?: string };
  w.__tracks = [];
  const md = navigator.mediaDevices;
  for (const name of ['getUserMedia', 'getDisplayMedia'] as const) {
    const original = md[name]?.bind(md);
    if (!original) continue;
    (md as unknown as Record<string, unknown>)[name] = async (c?: MediaStreamConstraints) => {
      if (name === 'getUserMedia' && w.__failMedia) throw new DOMException('blocked by test', w.__failMedia);
      const stream = await original(c as never);
      w.__tracks.push(...stream.getTracks());
      return stream;
    };
  }
};

async function mediaPeer(label: string, b: Browser = browser, firefoxBrowser = false): Promise<Peer> {
  const context = await b.newContext(firefoxBrowser ? {} : { permissions: ['camera', 'microphone'] });
  contexts.push(context);
  await context.addInitScript(TRACK_RECORDER);
  const page = await context.newPage();
  page.on('pageerror', (err) => console.error(`[${label}] page error:`, err.message));
  await page.goto('/');
  const idEl = page.getByTestId('my-id');
  await expect(idEl).toHaveText(/^[a-z]+-[a-z0-9]{6}$/);
  return { context, page, id: (await idEl.textContent())!, label };
}

const liveTracks = (page: Page) =>
  page.evaluate(() => (window as unknown as { __tracks: MediaStreamTrack[] }).__tracks.filter((t) => t.readyState === 'live').map((t) => t.kind));

/** RMS level of the call audio arriving in this page, measured over ~1 s with WebAudio. */
const remoteAudioLevel = (page: Page) =>
  page.evaluate(async () => {
    const el = document.querySelector('[data-testid="remote-audio"]') as HTMLAudioElement;
    const stream = el.srcObject as MediaStream | null;
    if (!stream) return 0;
    const ctx = new AudioContext();
    await ctx.resume();
    const analyser = ctx.createAnalyser();
    analyser.fftSize = 2048;
    ctx.createMediaStreamSource(stream).connect(analyser);
    const buf = new Float32Array(analyser.fftSize);
    let peak = 0;
    for (let i = 0; i < 20; i++) {
      await new Promise((r) => setTimeout(r, 50));
      analyser.getFloatTimeDomainData(buf);
      let sum = 0;
      for (const v of buf) sum += v * v;
      peak = Math.max(peak, Math.sqrt(sum / buf.length));
    }
    await ctx.close();
    return peak;
  });

/** True when the labelled remote video is decoding frames (size known and time advancing). */
const videoPlaying = (page: Page, label: RegExp) =>
  page.evaluate(async (source) => {
    const re = new RegExp(source, 'i');
    const v = [...document.querySelectorAll('[data-testid="call-stage"] video')].find((e) => re.test(e.getAttribute('aria-label') ?? '')) as HTMLVideoElement | undefined;
    if (!v) return false;
    const t0 = v.currentTime;
    await new Promise((r) => setTimeout(r, 600));
    return v.videoWidth > 0 && v.currentTime > t0;
  }, label.source);

async function pair(a: Peer, b: Peer) {
  await connect(b, a);
}

test('voice call: ring, answer, two-way audio, mute, hang up, hardware released', async () => {
  const alice = await mediaPeer('alice');
  const bob = await mediaPeer('bob');
  await pair(alice, bob);

  await bob.page.getByTestId('start-voice').click();
  await expect(alice.page.getByTestId('incoming-call')).toContainText('Incoming voice call');
  await expect(alice.page.getByTestId('incoming-call')).toContainText(bob.id);
  // Nothing captured on the callee before answering.
  expect(await liveTracks(alice.page)).toEqual([]);
  // Voice call: microphone only on the caller.
  expect(await liveTracks(bob.page)).toEqual(['audio']);

  await alice.page.getByTestId('accept-call').click();
  for (const p of [alice, bob]) {
    await expect(p.page.getByTestId('call-status')).toHaveText('Connected', { timeout: 15_000 });
    await expect(p.page.getByTestId('call-duration')).toHaveText(/^\d+:\d\d$/);
    await expect(p.page.getByTestId('media-in-use')).toBeVisible();
  }
  // Both sides really hear the other (fake device = continuous beep).
  expect(await remoteAudioLevel(alice.page)).toBeGreaterThan(0.01);
  expect(await remoteAudioLevel(bob.page)).toBeGreaterThan(0.01);

  // Bob mutes: Alice is told, and what she receives goes silent.
  await bob.page.getByTestId('toggle-mic').click();
  await expect(alice.page.getByText(`${bob.id} is muted`).or(alice.page.getByLabel('microphone off', { exact: true }))).toBeVisible();
  await expect.poll(() => remoteAudioLevel(alice.page), { timeout: 10_000 }).toBeLessThan(0.005);
  await bob.page.getByTestId('toggle-mic').click();
  await expect.poll(() => remoteAudioLevel(alice.page), { timeout: 10_000 }).toBeGreaterThan(0.01);

  // Chat keeps working during the call.
  await alice.page.getByTestId('chat-input').fill('talking and typing');
  await alice.page.getByTestId('chat-input').press('Enter');
  await expect(bob.page.getByTestId('message').last()).toContainText('talking and typing');

  await alice.page.getByTestId('end-call').click();
  await expect(bob.page.getByTestId('call-status')).toContainText('ended the call');
  for (const p of [alice, bob]) {
    await expect.poll(() => liveTracks(p.page)).toEqual([]);
    await expect(p.page.getByTestId('media-in-use')).toHaveCount(0);
    // The peer session survives the call.
    await expect(p.page.getByTestId('session-phase')).toHaveText('Connected');
  }
});

test('video call: both videos decode, camera off shows the avatar and frees the camera', async () => {
  const alice = await mediaPeer('alice');
  const bob = await mediaPeer('bob');
  await pair(alice, bob);

  await alice.page.getByTestId('start-video').click();
  await expect(bob.page.getByTestId('incoming-call')).toContainText('Incoming video call');
  await bob.page.getByTestId('accept-call').click();
  for (const p of [alice, bob]) await expect(p.page.getByTestId('call-status')).toHaveText('Connected', { timeout: 15_000 });

  await expect.poll(() => videoPlaying(alice.page, new RegExp(`${bob.id}'s camera`)), { timeout: 15_000 }).toBe(true);
  await expect.poll(() => videoPlaying(bob.page, new RegExp(`${alice.id}'s camera`)), { timeout: 15_000 }).toBe(true);
  await expect(alice.page.getByTestId('local-preview').locator('video')).toBeVisible();
  await expect(alice.page.getByTestId('call-stats')).toContainText('kbps');

  // Camera off: hardware released, the other side shows an avatar instead of black video.
  await bob.page.getByTestId('toggle-camera').click();
  await expect.poll(() => liveTracks(bob.page)).toEqual(['audio']);
  await expect(alice.page.getByText('Camera off')).toBeVisible();
  await expect(alice.page.locator(`video[aria-label="${bob.id}'s camera"]`)).toHaveCount(0);

  // And back on.
  await bob.page.getByTestId('toggle-camera').click();
  await expect.poll(() => videoPlaying(alice.page, new RegExp(`${bob.id}'s camera`)), { timeout: 15_000 }).toBe(true);

  await bob.page.getByTestId('end-call').click();
  for (const p of [alice, bob]) await expect.poll(() => liveTracks(p.page)).toEqual([]);
});

test('declined, cancelled and permission-denied calls clean up and say why', async () => {
  const alice = await mediaPeer('alice');
  const bob = await mediaPeer('bob');
  await pair(alice, bob);

  // Declined.
  await bob.page.getByTestId('start-video').click();
  await alice.page.getByTestId('decline-call').click();
  await expect(bob.page.locator('.notice, [data-testid="call-status"]').filter({ hasText: 'declined' }).first()).toBeVisible();
  await expect.poll(() => liveTracks(bob.page)).toEqual([]);

  // Cancelled by the caller before an answer.
  await expect(bob.page.getByTestId('start-voice')).toBeEnabled({ timeout: 10_000 });
  await bob.page.getByTestId('start-voice').click();
  await expect(alice.page.getByTestId('incoming-call')).toBeVisible();
  await bob.page.getByTestId('end-call').click();
  await expect(alice.page.getByTestId('incoming-call')).toHaveCount(0);
  await expect.poll(() => liveTracks(bob.page)).toEqual([]);

  // Microphone blocked: an explanation, and no call reaches the other side.
  await expect(alice.page.getByTestId('start-voice')).toBeEnabled({ timeout: 10_000 });
  await alice.page.evaluate(() => ((window as unknown as { __failMedia: string }).__failMedia = 'NotAllowedError'));
  await alice.page.getByTestId('start-voice').click();
  await expect(alice.page.locator('.notice').filter({ hasText: 'was blocked' })).toBeVisible();
  await bob.page.waitForTimeout(1000);
  await expect(bob.page.getByTestId('incoming-call')).toHaveCount(0);
});

test('screen sharing reaches the viewer and stops cleanly without ending the session', async () => {
  const alice = await mediaPeer('alice');
  const bob = await mediaPeer('bob');
  await pair(alice, bob);

  await alice.page.getByTestId('share-screen').click();
  await expect(bob.page.getByTestId('call-status')).toContainText(`${alice.id} is sharing their screen`);
  await expect.poll(() => videoPlaying(bob.page, /screen/), { timeout: 15_000 }).toBe(true);
  await expect(alice.page.getByTestId('media-in-use')).toBeVisible();

  // A file transfer works while sharing.
  await bob.page.getByTestId('file-input').setInputFiles(fixture('during-share.bin', 2 * 1024 * 1024));
  await alice.page.getByTestId('call-stage').getByRole('button', { name: 'Files' }).click();
  await transferRow(alice.page, 'during-share.bin', 'incoming').getByTestId('accept-file').click();
  await expect(transferRow(alice.page, 'during-share.bin', 'incoming')).toHaveAttribute('data-state', 'completed');

  // The browser's own "Stop sharing" control ends the track with an `ended` event.
  await alice.page.evaluate(() => {
    const t = (window as unknown as { __tracks: MediaStreamTrack[] }).__tracks.find((x) => x.kind === 'video' && x.readyState === 'live')!;
    t.stop();
    t.dispatchEvent(new Event('ended'));
  });
  await expect(bob.page.getByTestId('call-stage')).toHaveCount(0);
  await expect.poll(() => liveTracks(alice.page)).toEqual([]);
  for (const p of [alice, bob]) await expect(p.page.getByTestId('session-phase')).toHaveText('Connected');
});

test('both sides calling at once ends in one call', async () => {
  const alice = await mediaPeer('alice');
  const bob = await mediaPeer('bob');
  await pair(alice, bob);
  // Click both from the DOM in the same moment (Playwright's click waits for actionability first,
  // which can let one invite arrive before the other side has clicked: that is a normal ring).
  await Promise.all([alice, bob].map((p) => p.page.getByTestId('start-voice').evaluate((el: HTMLElement) => el.click())));
  for (const p of [alice, bob]) await expect(p.page.getByTestId('call-status')).toHaveText('Connected', { timeout: 15_000 });
  await expect(alice.page.getByTestId('incoming-call')).toHaveCount(0);
  await expect(bob.page.getByTestId('incoming-call')).toHaveCount(0);
  await alice.page.getByTestId('end-call').click();
  for (const p of [alice, bob]) await expect.poll(() => liveTracks(p.page)).toEqual([]);
});

test('Chromium ↔ Firefox video call', async () => {
  const ff = await firefox.launch({
    firefoxUserPrefs: { 'media.navigator.streams.fake': true, 'media.navigator.permission.disabled': true, 'media.autoplay.default': 0 },
  });
  try {
    const alice = await mediaPeer('alice');
    const fox = await mediaPeer('firefox', ff, true);
    await connect(fox, alice);
    await fox.page.getByTestId('start-video').click();
    await alice.page.getByTestId('accept-call').click();
    for (const p of [alice, fox]) await expect(p.page.getByTestId('call-status')).toHaveText('Connected', { timeout: 20_000 });
    await expect.poll(() => videoPlaying(alice.page, new RegExp(`${fox.id}'s camera`)), { timeout: 20_000 }).toBe(true);
    await expect.poll(() => videoPlaying(fox.page, new RegExp(`${alice.id}'s camera`)), { timeout: 20_000 }).toBe(true);
    expect(await remoteAudioLevel(alice.page)).toBeGreaterThan(0.005);
    await fox.page.getByTestId('end-call').click();
    for (const p of [alice, fox]) await expect.poll(() => liveTracks(p.page)).toEqual([]);
  } finally {
    await ff.close();
  }
});
