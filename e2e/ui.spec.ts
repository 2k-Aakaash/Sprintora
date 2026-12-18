import { chromium, expect, test, type Browser, type Page } from '@playwright/test';
import { connect, openPeer, transferRow, type Peer } from './helpers';

/*
 * Interface behaviour that the transfer and connection specs do not cover: themes, copy
 * actions, validation, drag and drop, chat keyboard handling and independent scrolling.
 */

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

async function peer(label: string): Promise<Peer> {
  const p = await openPeer(browser, label);
  peers.push(p);
  return p;
}

const isLight = (page: Page) => page.evaluate(() => document.documentElement.classList.contains('light'));

async function pickTheme(page: Page, name: 'Dark' | 'Light' | 'System') {
  await page.getByRole('button', { name: 'Theme' }).click();
  await page.getByRole('menuitem', { name }).click();
}

test('theme: dark by default, light and system selectable, choice persists', async () => {
  const p = await peer('theme');
  expect(await isLight(p.page)).toBe(false);

  await pickTheme(p.page, 'Light');
  expect(await isLight(p.page)).toBe(true);
  await p.page.reload();
  await expect(p.page.getByTestId('my-id')).toHaveText(/-/);
  expect(await isLight(p.page)).toBe(true);

  await pickTheme(p.page, 'System');
  await p.page.emulateMedia({ colorScheme: 'light' });
  await expect.poll(() => isLight(p.page)).toBe(true);
  await p.page.emulateMedia({ colorScheme: 'dark' });
  await expect.poll(() => isLight(p.page)).toBe(false);
});

test('copy ID and invite link put the real values on the clipboard', async () => {
  const p = await peer('copy');
  await p.context.grantPermissions(['clipboard-read', 'clipboard-write']);
  const readClipboard = () => p.page.evaluate(() => navigator.clipboard.readText());

  await p.page.getByRole('button', { name: 'Copy ID' }).click();
  expect(await readClipboard()).toBe(p.id);
  await expect(p.page.getByRole('button', { name: 'Copied' })).toBeVisible();

  await p.page.getByRole('button', { name: 'Copy invite link' }).click();
  await expect(p.page.getByRole('button', { name: 'Invite link copied' })).toBeVisible();
  const link = new URL(await readClipboard());
  expect(link.searchParams.get('connect')).toBe(p.id);
});

test('an invalid peer ID is explained and cannot be submitted', async () => {
  const p = await peer('invalid');
  const input = p.page.getByTestId('peer-input');
  await input.fill('not an id');
  await input.blur();
  await expect(input).toHaveAttribute('aria-invalid', 'true');
  await expect(p.page.getByText('doesn’t look like an ID')).toBeVisible();
  await expect(p.page.getByTestId('connect-btn')).toBeDisabled();

  await input.fill('falcon-7k3m9q');
  await expect(input).not.toHaveAttribute('aria-invalid', 'true');
  await expect(p.page.getByTestId('connect-btn')).toBeEnabled();
});

test('files dropped anywhere on the window are offered to the peer', async () => {
  const alice = await peer('alice');
  const bob = await peer('bob');
  await connect(bob, alice);

  // Synthetic drag events carrying a real File, as the browser would dispatch them.
  await bob.page.evaluate(() => {
    const dt = new DataTransfer();
    dt.items.add(new File(['dropped content'], 'dropped.txt', { type: 'text/plain' }));
    (window as unknown as { __dt: DataTransfer }).__dt = dt;
    window.dispatchEvent(new DragEvent('dragenter', { dataTransfer: dt, bubbles: true, cancelable: true }));
  });
  await expect(bob.page.getByTestId('dropzone')).toHaveAttribute('data-dragging', 'true');
  await expect(bob.page.getByTestId('dropzone')).toContainText('Drop to send');

  await bob.page.evaluate(() => {
    const dt = (window as unknown as { __dt: DataTransfer }).__dt;
    window.dispatchEvent(new DragEvent('drop', { dataTransfer: dt, bubbles: true, cancelable: true }));
  });
  await expect(bob.page.getByTestId('dropzone')).not.toHaveAttribute('data-dragging', 'true');
  await expect(transferRow(alice.page, 'dropped.txt', 'incoming')).toHaveAttribute('data-state', 'offered');
});

test('chat: Shift+Enter adds a line, Enter sends, and the history scrolls on its own', async () => {
  const alice = await peer('alice');
  const bob = await peer('bob');
  await connect(bob, alice);

  const input = bob.page.getByTestId('chat-input');
  await input.fill('first line');
  await input.press('Shift+Enter');
  await input.pressSequentially('second line');
  await expect(input).toHaveValue('first line\nsecond line');
  await expect(alice.page.getByTestId('message')).toHaveCount(0);
  await input.press('Enter');
  await expect(input).toHaveValue('');
  await expect(alice.page.getByTestId('message').last()).toContainText('first line\nsecond line');

  // Narrow layout: the page itself scrolls (with Lenis), and the chat list must keep
  // scrolling independently instead of handing the wheel to the page.
  await alice.page.setViewportSize({ width: 700, height: 800 });
  for (let i = 0; i < 30; i++) {
    await input.fill(`message ${i}`);
    await input.press('Enter');
  }
  await expect(alice.page.getByTestId('message')).toHaveCount(31);
  await alice.page.getByRole('tab', { name: /Chat/ }).click();
  const list = alice.page.getByTestId('messages');
  await list.scrollIntoViewIfNeeded();
  await alice.page.waitForTimeout(600);
  const before = await list.evaluate((el) => ({ top: el.scrollTop, max: el.scrollHeight - el.clientHeight, page: window.scrollY }));
  expect(before.max).toBeGreaterThan(0);
  expect(before.top).toBeGreaterThan(before.max - 45); // pinned to the newest message

  const box = (await list.boundingBox())!;
  await alice.page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  await alice.page.mouse.wheel(0, -600);
  await alice.page.waitForTimeout(600);
  const after = await list.evaluate((el) => ({ top: el.scrollTop, page: window.scrollY }));
  expect(after.top).toBeLessThan(before.top - 200);
  expect(Math.abs(after.page - before.page)).toBeLessThan(2);
});
