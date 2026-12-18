import { chromium, expect, test } from '@playwright/test';

const ROUNDS = Number(process.env.SPRINTORA_RELIABILITY_ROUNDS ?? 20);

/**
 * Connection-setup reliability: many fresh pairs in a row. Every round must reach Connected.
 * On failure the ICE diagnostic log of both sides is printed (?debug=1).
 */
test(`connection setup succeeds ${ROUNDS}× in a row`, async () => {
  test.setTimeout(ROUNDS * 60_000);
  const browser = await chromium.launch();
  const failures: string[] = [];
  const durations: number[] = [];
  try {
    for (let round = 1; round <= ROUNDS; round++) {
      const logs: string[] = [];
      const open = async (label: string) => {
        const context = await browser.newContext();
        const page = await context.newPage();
        page.on('console', (m) => logs.push(`${label}: ${m.text()}`));
        await page.goto('/?debug=1');
        await expect(page.getByTestId('my-id')).toHaveText(/-/);
        return { context, page, id: (await page.getByTestId('my-id').textContent())! };
      };
      const a = await open('A');
      const b = await open('B');
      const t0 = Date.now();
      await b.page.getByTestId('peer-input').fill(a.id);
      await b.page.getByTestId('connect-btn').click();
      await a.page.getByTestId('accept-request').click();
      try {
        await expect(b.page.getByTestId('session-phase')).toHaveText('Connected', { timeout: 35_000 });
        await expect(a.page.getByTestId('session-phase')).toHaveText('Connected', { timeout: 5_000 });
        durations.push(Date.now() - t0);
      } catch {
        failures.push(`round ${round}`);
        console.log(`---- round ${round} FAILED; diagnostics:\n${logs.filter((l) => l.includes('sprintora')).join('\n')}`);
      }
      await a.context.close();
      await b.context.close();
    }
  } finally {
    await browser.close();
  }
  durations.sort((x, y) => x - y);
  console.log(
    `connected ${durations.length}/${ROUNDS}; setup time median ${durations[Math.floor(durations.length / 2)]} ms, max ${durations.at(-1)} ms`,
  );
  expect(failures).toEqual([]);
});
