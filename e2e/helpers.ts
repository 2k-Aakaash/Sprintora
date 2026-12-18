import { createHash, randomBytes } from 'node:crypto';
import { createReadStream, existsSync, mkdirSync, statSync, writeFileSync, openSync, writeSync, closeSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, type Browser, type BrowserContext, type Page } from '@playwright/test';

export const FIXTURES = join(tmpdir(), 'sprintora-e2e-fixtures');

export interface Peer {
  context: BrowserContext;
  page: Page;
  id: string;
  label: string;
}

export async function openPeer(browser: Browser, label: string, query = ''): Promise<Peer> {
  const context = await browser.newContext({ acceptDownloads: true });
  const page = await context.newPage();
  page.on('pageerror', (err) => console.error(`[${label}] page error:`, err.message));
  page.on('console', (msg) => {
    if (msg.type() === 'error') console.error(`[${label}] console:`, msg.text());
  });
  await page.goto(`/${query}`);
  const idEl = page.getByTestId('my-id');
  await expect(idEl).toHaveText(/^[a-z]+-[a-z0-9]{6}$/);
  return { context, page, id: (await idEl.textContent())!, label };
}

/** `from` requests a connection to `to`; `to` accepts; both must reach Connected. */
export async function connect(from: Peer, to: Peer): Promise<void> {
  await from.page.getByTestId('peer-input').fill(to.id);
  await from.page.getByTestId('connect-btn').click();
  await to.page.getByTestId('accept-request').click();
  await expect(from.page.getByTestId('session-phase')).toHaveText('Connected');
  await expect(to.page.getByTestId('session-phase')).toHaveText('Connected');
}

/** Creates a fixture file of `size` random bytes (streamed to disk) and returns its path. */
export function fixture(name: string, size: number): string {
  mkdirSync(FIXTURES, { recursive: true });
  const path = join(FIXTURES, name);
  if (existsSync(path) && statSync(path).size === size) return path;
  if (size <= 64 * 1024 * 1024) {
    writeFileSync(path, size === 0 ? Buffer.alloc(0) : randomBytes(size));
  } else {
    const fd = openSync(path, 'w');
    for (let left = size; left > 0; left -= 16 * 1024 * 1024) writeSync(fd, randomBytes(Math.min(left, 16 * 1024 * 1024)));
    closeSync(fd);
  }
  return path;
}

export function sha256File(path: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const hash = createHash('sha256');
    createReadStream(path)
      .on('data', (d) => hash.update(d))
      .on('end', () => resolve(hash.digest('hex')))
      .on('error', reject);
  });
}

export function transferRow(page: Page, name: string, direction: 'incoming' | 'outgoing') {
  return page.locator(`[data-testid="transfer"][data-direction="${direction}"][data-name="${name}"]`);
}

/** Saves a completed incoming file through the real download path and returns its SHA-256. */
export async function saveAndHash(page: Page, name: string): Promise<{ hash: string; suggested: string; size: number }> {
  const row = transferRow(page, name, 'incoming');
  const [download] = await Promise.all([page.waitForEvent('download', { timeout: 120_000 }), row.getByTestId('save-file').click()]);
  const path = await download.path();
  return { hash: await sha256File(path), suggested: download.suggestedFilename(), size: statSync(path).size };
}

/** Records main-thread stalls: long tasks and timer drift (how late a 50 ms interval fires). */
export async function startResponsivenessProbe(page: Page): Promise<void> {
  await page.evaluate(() => {
    const w = window as unknown as { __probe: { longTasks: number[]; maxDrift: number; stop: () => void } };
    const longTasks: number[] = [];
    let obs: PerformanceObserver | null = null;
    try {
      obs = new PerformanceObserver((list) => list.getEntries().forEach((e) => longTasks.push(e.duration)));
      obs.observe({ type: 'longtask', buffered: false });
    } catch {
      /* longtask not supported (Firefox) */
    }
    let last = performance.now();
    let maxDrift = 0;
    const timer = setInterval(() => {
      const now = performance.now();
      maxDrift = Math.max(maxDrift, now - last - 50);
      last = now;
    }, 50);
    w.__probe = {
      longTasks,
      get maxDrift() {
        return maxDrift;
      },
      stop: () => {
        clearInterval(timer);
        obs?.disconnect();
      },
    } as never;
  });
}

export async function readResponsivenessProbe(page: Page): Promise<{ longTaskCount: number; longestTaskMs: number; maxTimerDriftMs: number }> {
  return page.evaluate(() => {
    const p = (window as unknown as { __probe: { longTasks: number[]; maxDrift: number; stop: () => void } }).__probe;
    p.stop();
    return {
      longTaskCount: p.longTasks.length,
      longestTaskMs: Math.round(Math.max(0, ...p.longTasks)),
      maxTimerDriftMs: Math.round(p.maxDrift),
    };
  });
}
