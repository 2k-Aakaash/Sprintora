import { chromium, expect, test, type Page } from '@playwright/test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import { connect, fixture, openPeer, readResponsivenessProbe, saveAndHash, sha256File, startResponsivenessProbe, transferRow } from './helpers';

const MiB = 1024 * 1024;
const SIZES_MB = (process.env.SPRINTORA_PERF_SIZES ?? '1,10,100,500,1024').split(',').map(Number);

async function heapSampler(page: Page) {
  const cdp = await page.context().newCDPSession(page);
  await cdp.send('Performance.enable');
  let peak = 0;
  let running = true;
  const loop = (async () => {
    while (running) {
      const { metrics } = await cdp.send('Performance.getMetrics');
      const used = metrics.find((m) => m.name === 'JSHeapUsedSize')?.value ?? 0;
      peak = Math.max(peak, used);
      await new Promise((r) => setTimeout(r, 200));
    }
  })();
  return {
    async stop() {
      running = false;
      await loop;
      await cdp.detach();
      return peak;
    },
  };
}

/**
 * Measures, per file size (Chromium ↔ Chromium over loopback, production build):
 *  - throughput from acceptance to verified completion,
 *  - peak JS heap of the sending and receiving tabs (CDP, sampled every 200 ms),
 *  - main-thread long tasks and timer drift on the receiving tab,
 *  - byte-for-byte integrity of the saved download.
 * Loopback removes network limits, so this measures the app's own overhead.
 */
test('transfer performance and memory', async () => {
  test.setTimeout(30 * 60_000);
  const browser = await chromium.launch();
  // The receiver uses a persistent profile, like a normal browser window. Playwright's default
  // contexts are incognito-like, and their in-memory storage cannot hold large files.
  const profile = mkdtempSync(join(tmpdir(), 'sprintora-perf-'));
  const receiverContext = await chromium.launchPersistentContext(profile, { acceptDownloads: true });
  const rows: string[] = [];
  try {
    const page = receiverContext.pages()[0] ?? (await receiverContext.newPage());
    await page.goto('/');
    await expect(page.getByTestId('my-id')).toHaveText(/-/);
    const alice = { context: receiverContext, page, id: (await page.getByTestId('my-id').textContent())!, label: 'receiver' };
    const bob = await openPeer(browser, 'sender');
    await connect(bob, alice);

    for (const mb of SIZES_MB) {
      const path = fixture(`perf-${mb}MB.bin`, mb * MiB);
      const name = basename(path);
      const senderHeap = await heapSampler(bob.page);
      const receiverHeap = await heapSampler(alice.page);
      await startResponsivenessProbe(alice.page);

      await bob.page.getByTestId('file-input').setInputFiles(path);
      const row = transferRow(alice.page, name, 'incoming');
      await row.getByTestId('accept-file').click();
      const t0 = Date.now();
      // Stop at the first terminal state, so a failure surfaces at once instead of after a timeout.
      await expect(row).toHaveAttribute('data-state', /completed|failed|cancelled/, { timeout: 20 * 60_000 });
      const state = await row.getAttribute('data-state');
      // Read the error only on failure: textContent() waits for an element that a successful row never has.
      if (state !== 'completed') throw new Error(`${mb} MB transfer ${state}: ${await row.locator('.error-text').textContent({ timeout: 2000 }).catch(() => 'no error text')}`);
      const seconds = (Date.now() - t0) / 1000;

      const probe = await readResponsivenessProbe(alice.page);
      const peakSend = await senderHeap.stop();
      const peakRecv = await receiverHeap.stop();
      const saved = await saveAndHash(alice.page, name);
      const intact = saved.hash === (await sha256File(path));
      expect(intact).toBe(true);

      rows.push(
        `| ${mb} MB | ${seconds.toFixed(1)} s | ${(mb / seconds).toFixed(1)} MB/s | ${(peakSend / MiB).toFixed(0)} MB | ${(peakRecv / MiB).toFixed(0)} MB | ${probe.longTaskCount} (max ${probe.longestTaskMs} ms) | ${probe.maxTimerDriftMs} ms | ${intact ? 'yes' : 'NO'} |`,
      );
      console.log(rows.at(-1));
      // Free the receiver's stored copy before the next size.
      await row.getByRole('button', { name: /Remove/ }).click();
    }
  } finally {
    await receiverContext.close();
    await browser.close();
    rmSync(profile, { recursive: true, force: true });
  }
  console.log(
    [
      '| Size | Time | Throughput | Sender JS heap peak | Receiver JS heap peak | Receiver long tasks | Max timer drift | SHA-256 match |',
      '|---|---|---|---|---|---|---|---|',
      ...rows,
    ].join('\n'),
  );
});
