import { mkdirSync, writeFileSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { chromium, expect, test, type Browser, type BrowserContext, type Page } from '@playwright/test';
import { FIXTURES, type Peer } from './helpers';
import { qrMatrix } from '../src/lib/qr';

/*
 * QR invites through the real paths: the dialog's own PNG decoded from a file, and a live camera
 * feed (Chromium plays a Y4M video of the code as its fake camera) decoded frame by frame.
 */

const contexts: BrowserContext[] = [];
const browsers: Browser[] = [];
test.afterEach(async () => {
  for (const c of contexts.splice(0)) await c.close().catch(() => {});
  for (const b of browsers.splice(0)) await b.close().catch(() => {});
});

const TRACK_RECORDER = () => {
  const w = window as unknown as { __tracks: MediaStreamTrack[]; __failMedia?: string };
  w.__tracks = [];
  const md = navigator.mediaDevices;
  const original = md.getUserMedia.bind(md);
  md.getUserMedia = async (c?: MediaStreamConstraints) => {
    if (w.__failMedia) throw new DOMException('blocked by test', w.__failMedia);
    const stream = await original(c);
    w.__tracks.push(...stream.getTracks());
    return stream;
  };
};

async function launch(args: string[] = []): Promise<Browser> {
  const b = await chromium.launch({ args: ['--use-fake-ui-for-media-stream', ...args] });
  browsers.push(b);
  return b;
}

async function peer(b: Browser, label: string): Promise<Peer> {
  const context = await b.newContext({ acceptDownloads: true, permissions: ['camera'] });
  contexts.push(context);
  await context.addInitScript(TRACK_RECORDER);
  const page = await context.newPage();
  page.on('pageerror', (err) => console.error(`[${label}] page error:`, err.message));
  await page.goto('/');
  await expect(page.getByTestId('my-id')).toHaveText(/^[a-z]+-[a-z0-9]{6}$/);
  return { context, page, id: (await page.getByTestId('my-id').textContent())!, label };
}

const liveTracks = (page: Page) =>
  page.evaluate(() => (window as unknown as { __tracks: MediaStreamTrack[] }).__tracks.filter((t) => t.readyState === 'live').length);

/** A PNG of a QR code for `text`, drawn by the browser. */
async function qrPng(page: Page, text: string): Promise<Buffer> {
  const matrix = qrMatrix(text);
  const b64 = await page.evaluate((m) => {
    const cell = 8;
    const side = (m.length + 8) * cell;
    const canvas = document.createElement('canvas');
    canvas.width = canvas.height = side;
    const ctx = canvas.getContext('2d')!;
    ctx.fillStyle = '#fff';
    ctx.fillRect(0, 0, side, side);
    ctx.fillStyle = '#000';
    m.forEach((row, r) => row.forEach((d, c) => d && ctx.fillRect((c + 4) * cell, (r + 4) * cell, cell, cell)));
    return canvas.toDataURL('image/png').split(',')[1];
  }, matrix);
  return Buffer.from(b64, 'base64');
}

/** A short Y4M video (gray QR on white, centred) for Chromium's fake camera to loop. */
function qrVideo(text: string, name: string): string {
  const W = 640;
  const H = 480;
  const matrix = qrMatrix(text);
  const cell = Math.floor(360 / (matrix.length + 8));
  const side = (matrix.length + 8) * cell;
  const ox = Math.floor((W - side) / 2);
  const oy = Math.floor((H - side) / 2);
  const y = Buffer.alloc(W * H, 235);
  matrix.forEach((row, r) =>
    row.forEach((dark, c) => {
      if (!dark) return;
      for (let dy = 0; dy < cell; dy++) y.fill(16, (oy + (r + 4) * cell + dy) * W + ox + (c + 4) * cell, (oy + (r + 4) * cell + dy) * W + ox + (c + 5) * cell);
    }),
  );
  const chroma = Buffer.alloc((W / 2) * (H / 2), 128);
  const frame = Buffer.concat([Buffer.from('FRAME\n'), y, chroma, chroma]);
  mkdirSync(FIXTURES, { recursive: true });
  const path = join(FIXTURES, name);
  writeFileSync(path, Buffer.concat([Buffer.from(`YUV4MPEG2 W${W} H${H} F10:1 Ip A1:1 C420jpeg\n`), ...Array(10).fill(frame)]));
  return path;
}

test('invite QR: shows this site’s link, its saved image scans back to the ID, connecting still needs a click', async ({ baseURL }) => {
  const b = await launch(['--use-fake-device-for-media-stream']);
  const alice = await peer(b, 'alice');
  const bob = await peer(b, 'bob');

  await alice.page.getByTestId('show-qr').click();
  await expect(alice.page.getByTestId('qr-link')).toHaveText(`${baseURL}/?connect=${alice.id}`);
  await expect(alice.page.getByTestId('qr-svg')).toBeVisible();
  const [download] = await Promise.all([alice.page.waitForEvent('download'), alice.page.getByTestId('download-qr').click()]);
  expect(download.suggestedFilename()).toBe(`sprintora-${alice.id}.png`);
  const png = readFileSync(await download.path());

  await bob.page.getByTestId('scan-qr').click();
  await expect(bob.page.getByTestId('scan-video')).toBeVisible();
  await bob.page.getByTestId('qr-image-input').setInputFiles({ name: 'invite.png', mimeType: 'image/png', buffer: png });
  await expect(bob.page.getByTestId('scan-dialog')).toHaveCount(0);
  await expect(bob.page.getByTestId('peer-input')).toHaveValue(alice.id);
  await expect(bob.page.getByTestId('scan-filled')).toBeVisible();
  await expect(bob.page.getByTestId('connect-btn')).toBeFocused();
  // Scanner camera released when it closed.
  await expect.poll(() => liveTracks(bob.page)).toBe(0);

  // No request was sent by the scan itself.
  await alice.page.keyboard.press('Escape');
  await bob.page.waitForTimeout(1500);
  await expect(alice.page.getByTestId('accept-request')).toHaveCount(0);

  await bob.page.getByTestId('connect-btn').click();
  await alice.page.getByTestId('accept-request').click();
  await expect(bob.page.getByTestId('session-phase')).toHaveText('Connected');
});

test('camera scan: a live QR in front of the camera fills the ID', async () => {
  // Alice's ID is needed to make the video, so she runs in a plain browser first.
  const plain = await launch(['--use-fake-device-for-media-stream']);
  const alice = await peer(plain, 'alice');
  const origin = new URL(alice.page.url()).origin;
  const video = qrVideo(`${origin}/?connect=${alice.id}`, `qr-${alice.id}.y4m`);

  const cam = await launch(['--use-fake-device-for-media-stream', `--use-file-for-fake-video-capture=${video}`]);
  const bob = await peer(cam, 'bob');
  await bob.page.getByTestId('scan-qr').click();
  await expect(bob.page.getByTestId('peer-input')).toHaveValue(alice.id, { timeout: 15_000 });
  await expect(bob.page.getByTestId('scan-dialog')).toHaveCount(0);
  await expect.poll(() => liveTracks(bob.page)).toBe(0);
  await expect(alice.page.getByTestId('accept-request')).toHaveCount(0);
});

test('scanner refuses other sites, free text and its own code; camera denial and closing are handled', async () => {
  const b = await launch(['--use-fake-device-for-media-stream']);
  const bob = await peer(b, 'bob');
  await bob.page.getByTestId('scan-qr').click();
  const input = bob.page.getByTestId('qr-image-input');
  const message = bob.page.getByTestId('scan-message');

  await input.setInputFiles({ name: 'evil.png', mimeType: 'image/png', buffer: await qrPng(bob.page, 'https://evil.example/?connect=falcon-7k3m9q') });
  await expect(message).toContainText('points to evil.example');
  await input.setInputFiles({ name: 'wifi.png', mimeType: 'image/png', buffer: await qrPng(bob.page, 'WIFI:S:home;T:WPA;P:secret;;') });
  await expect(message).toContainText('not a Sprintora invite');
  await input.setInputFiles({ name: 'mine.png', mimeType: 'image/png', buffer: await qrPng(bob.page, bob.id) });
  await expect(message).toContainText('your own QR code');
  await input.setInputFiles({ name: 'blank.png', mimeType: 'image/png', buffer: await qrPng(bob.page, '').catch(() => Buffer.alloc(0)) });
  await expect(message).toContainText(/No QR code|could not be read/);
  await expect(bob.page.getByTestId('peer-input')).toHaveValue('');

  // Closing the dialog turns the camera off.
  expect(await liveTracks(bob.page)).toBe(1);
  await bob.page.keyboard.press('Escape');
  await expect.poll(() => liveTracks(bob.page)).toBe(0);

  // Camera blocked: an explanation, and the picture option still works.
  await bob.page.evaluate(() => ((window as unknown as { __failMedia: string }).__failMedia = 'NotAllowedError'));
  await bob.page.getByTestId('scan-qr').click();
  await expect(message).toContainText('was blocked');
  await input.setInputFiles({ name: 'id.png', mimeType: 'image/png', buffer: await qrPng(bob.page, 'falcon-7k3m9q') });
  await expect(bob.page.getByTestId('peer-input')).toHaveValue('falcon-7k3m9q');
});
