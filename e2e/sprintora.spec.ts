import { chromium, expect, firefox, test, type Browser } from '@playwright/test';
import { basename } from 'node:path';
import { connect, fixture, openPeer, saveAndHash, sha256File, transferRow, type Peer } from './helpers';

const MiB = 1024 * 1024;
let browser: Browser;
const peers: Peer[] = [];

test.beforeAll(async () => {
  browser = await chromium.launch();
});
test.afterAll(async () => {
  await browser.close();
});
test.afterEach(async () => {
  for (const p of peers.splice(0)) await p.context.close().catch(() => {});
});

async function pair(): Promise<[Peer, Peer]> {
  const alice = await openPeer(browser, 'alice');
  const bob = await openPeer(browser, 'bob');
  peers.push(alice, bob);
  await connect(bob, alice);
  return [alice, bob];
}

test('two peers connect by ID only after consent, over a direct path', async () => {
  const [alice, bob] = await pair();
  expect(alice.id).not.toBe(bob.id);
  // Loopback: both sides use host candidates, so the route is direct.
  await expect(alice.page.getByTestId('route')).toContainText('Direct connection');
  await expect(bob.page.getByTestId('route')).toContainText('Direct connection');
});

test('chat works both ways with delivery receipts', async () => {
  const [alice, bob] = await pair();
  await bob.page.getByTestId('chat-input').fill('hello from bob');
  await bob.page.getByTestId('chat-input').press('Enter');
  await expect(alice.page.getByTestId('message').last()).toContainText('hello from bob');
  await expect(bob.page.getByTestId('message').last().locator('svg[aria-label="delivered"]')).toBeVisible();

  await alice.page.getByTestId('chat-input').fill('multi\nline <b>not html</b>');
  await alice.page.getByTestId('chat-send').click();
  await expect(bob.page.getByTestId('message').last()).toContainText('multi\nline <b>not html</b>');
  expect(await bob.page.locator('.bubble b').count()).toBe(0); // text, never rendered as HTML
});

test('multiple files of different types arrive byte-identical with original names', async () => {
  const [alice, bob] = await pair();
  const files = [
    fixture('notes.txt', 12_345),
    fixture('photo.png', 3 * MiB + 17),
    fixture('paper.pdf', 1 * MiB),
    fixture('empty.bin', 0),
    fixture('clip.mp4', 40 * MiB + 1),
  ];
  await bob.page.getByTestId('file-input').setInputFiles(files);
  for (const f of files) {
    await transferRow(alice.page, basename(f), 'incoming').getByTestId('accept-file').click();
  }
  for (const f of files) {
    await expect(transferRow(alice.page, basename(f), 'incoming')).toHaveAttribute('data-state', 'completed', { timeout: 120_000 });
    await expect(transferRow(bob.page, basename(f), 'outgoing')).toHaveAttribute('data-state', 'completed');
  }
  for (const f of files) {
    const saved = await saveAndHash(alice.page, basename(f));
    expect(saved.suggested).toBe(basename(f));
    expect(saved.hash).toBe(await sha256File(f));
  }
});

test('chat stays responsive while a large file is transferring', async () => {
  const [alice, bob] = await pair();
  const big = fixture('stream.bin', 150 * MiB);
  await bob.page.getByTestId('file-input').setInputFiles(big);
  await transferRow(alice.page, 'stream.bin', 'incoming').getByTestId('accept-file').click();
  await expect(transferRow(alice.page, 'stream.bin', 'incoming')).toHaveAttribute('data-state', 'transferring');
  const t0 = Date.now();
  await bob.page.getByTestId('chat-input').fill('ping during transfer');
  await bob.page.getByTestId('chat-input').press('Enter');
  await expect(alice.page.getByTestId('message').last()).toContainText('ping during transfer');
  const chatLatency = Date.now() - t0;
  const stillTransferring = await transferRow(alice.page, 'stream.bin', 'incoming').getAttribute('data-state');
  console.log(`chat delivered in ${chatLatency} ms while file state = ${stillTransferring}`);
  expect(chatLatency).toBeLessThan(2000);
  await expect(transferRow(alice.page, 'stream.bin', 'incoming')).toHaveAttribute('data-state', 'completed', { timeout: 120_000 });
});

test('receiver can decline; sender is told', async () => {
  const [alice, bob] = await pair();
  await bob.page.getByTestId('file-input').setInputFiles(fixture('unwanted.zip', 2 * MiB));
  await transferRow(alice.page, 'unwanted.zip', 'incoming').getByTestId('decline-file').click();
  await expect(transferRow(bob.page, 'unwanted.zip', 'outgoing')).toHaveAttribute('data-state', 'rejected');
  await expect(transferRow(bob.page, 'unwanted.zip', 'outgoing')).toContainText('Declined by the receiver');
});

test('sender can cancel mid-transfer; receiver sees cancellation', async () => {
  const [alice, bob] = await pair();
  await bob.page.getByTestId('file-input').setInputFiles(fixture('cancel-me.bin', 300 * MiB));
  await transferRow(alice.page, 'cancel-me.bin', 'incoming').getByTestId('accept-file').click();
  await expect(transferRow(alice.page, 'cancel-me.bin', 'incoming')).toHaveAttribute('data-state', 'transferring');
  await transferRow(bob.page, 'cancel-me.bin', 'outgoing').getByTestId('cancel-file').click();
  await expect(transferRow(bob.page, 'cancel-me.bin', 'outgoing')).toHaveAttribute('data-state', 'cancelled');
  await expect(transferRow(alice.page, 'cancel-me.bin', 'incoming')).toHaveAttribute('data-state', 'cancelled');
});

test('peer closing the tab ends the session and fails the active transfer', async () => {
  const [alice, bob] = await pair();
  await bob.page.getByTestId('file-input').setInputFiles(fixture('interrupted.bin', 300 * MiB));
  await transferRow(alice.page, 'interrupted.bin', 'incoming').getByTestId('accept-file').click();
  await expect(transferRow(alice.page, 'interrupted.bin', 'incoming')).toHaveAttribute('data-state', 'transferring');
  await bob.page.close();
  await expect(alice.page.getByTestId('session-phase')).toHaveText(/Disconnected|Failed/, { timeout: 45_000 });
  await expect(transferRow(alice.page, 'interrupted.bin', 'incoming')).toHaveAttribute('data-state', 'failed');
});

test('ending a session is reflected on both sides', async () => {
  const [alice, bob] = await pair();
  await alice.page.getByTestId('end-session').click();
  await expect(alice.page.getByTestId('session-phase')).toHaveText('Disconnected');
  await expect(bob.page.getByTestId('session-phase')).toHaveText('Disconnected');
  await expect(bob.page.getByTestId('session-end-reason')).toContainText(/left|ended/);
});

test('invalid, unknown and own IDs are handled', async () => {
  const alice = await openPeer(browser, 'alice');
  peers.push(alice);
  await alice.page.getByTestId('peer-input').fill('not an id');
  await expect(alice.page.getByTestId('connect-btn')).toBeDisabled();
  await alice.page.getByTestId('peer-input').fill('nobody-abcdef');
  await alice.page.getByTestId('connect-btn').click();
  await expect(alice.page.locator('.notice')).toContainText('is not online');
  await alice.page.getByTestId('peer-input').fill(alice.id);
  await alice.page.getByTestId('connect-btn').click();
  await expect(alice.page.locator('.notice').last()).toContainText('your own ID');
});

test('declined connection request leaves both sides unconnected', async () => {
  const alice = await openPeer(browser, 'alice');
  const bob = await openPeer(browser, 'bob');
  peers.push(alice, bob);
  await bob.page.getByTestId('peer-input').fill(alice.id);
  await bob.page.getByTestId('connect-btn').click();
  await alice.page.getByTestId('decline-request').click();
  await expect(bob.page.locator('.notice')).toContainText('declined');
  await expect(bob.page.getByTestId('session-card')).toHaveCount(0);
  await expect(alice.page.getByTestId('session-card')).toHaveCount(0);
});

test('invite link pre-fills the ID but does not auto-connect', async () => {
  const alice = await openPeer(browser, 'alice');
  const bob = await openPeer(browser, 'bob', `?connect=${'falcon-222222'}`);
  peers.push(alice, bob);
  await expect(bob.page.getByTestId('peer-input')).toHaveValue('falcon-222222');
  await expect(bob.page.getByTestId('session-card')).toHaveCount(0);
});

test('Chromium ↔ Firefox interoperability (chat and files)', async () => {
  const ff = await firefox.launch();
  try {
    const alice = await openPeer(browser, 'chromium');
    const fox = await openPeer(ff, 'firefox');
    peers.push(alice, fox);
    await connect(fox, alice);
    await fox.page.getByTestId('chat-input').fill('hi from firefox');
    await fox.page.getByTestId('chat-input').press('Enter');
    await expect(alice.page.getByTestId('message').last()).toContainText('hi from firefox');

    // Both directions, sizes off chunk/block boundaries.
    const toChrome = fixture('ff-to-chrome.bin', 7 * MiB + 333);
    const toFirefox = fixture('chrome-to-ff.bin', 9 * MiB + 1);
    await fox.page.getByTestId('file-input').setInputFiles(toChrome);
    await alice.page.getByTestId('file-input').setInputFiles(toFirefox);
    await transferRow(alice.page, 'ff-to-chrome.bin', 'incoming').getByTestId('accept-file').click();
    await transferRow(fox.page, 'chrome-to-ff.bin', 'incoming').getByTestId('accept-file').click();
    await expect(transferRow(alice.page, 'ff-to-chrome.bin', 'incoming')).toHaveAttribute('data-state', 'completed', { timeout: 120_000 });
    await expect(transferRow(fox.page, 'chrome-to-ff.bin', 'incoming')).toHaveAttribute('data-state', 'completed', { timeout: 120_000 });
    expect((await saveAndHash(alice.page, 'ff-to-chrome.bin')).hash).toBe(await sha256File(toChrome));
    expect((await saveAndHash(fox.page, 'chrome-to-ff.bin')).hash).toBe(await sha256File(toFirefox));
  } finally {
    for (const p of peers.splice(0)) await p.context.close().catch(() => {});
    await ff.close();
  }
});
