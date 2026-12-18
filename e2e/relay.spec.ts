import { chromium, expect, test } from '@playwright/test';
import { connect, fixture, openPeer, saveAndHash, sha256File, transferRow } from './helpers';

/**
 * TURN relay path. `?relay=1` forces iceTransportPolicy "relay": only relayed candidates may be
 * used, so connecting at all proves the TURN fallback works end to end (credentials issued by
 * the signaling server, allocation, relayed DTLS/SCTP). Uses the local test relay.
 */
test('connects and transfers through a TURN relay when direct paths are not allowed', async () => {
  const browser = await chromium.launch();
  try {
    const alice = await openPeer(browser, 'alice', '?relay=1');
    const bob = await openPeer(browser, 'bob', '?relay=1');
    await connect(bob, alice);
    await expect(alice.page.getByTestId('route')).toContainText('Relayed via TURN');
    await expect(bob.page.getByTestId('route')).toContainText('Relayed via TURN');

    await bob.page.getByTestId('chat-input').fill('via relay');
    await bob.page.getByTestId('chat-input').press('Enter');
    await expect(alice.page.getByTestId('message').last()).toContainText('via relay');

    const file = fixture('relayed.bin', 8 * 1024 * 1024 + 5);
    await bob.page.getByTestId('file-input').setInputFiles(file);
    await transferRow(alice.page, 'relayed.bin', 'incoming').getByTestId('accept-file').click();
    await expect(transferRow(alice.page, 'relayed.bin', 'incoming')).toHaveAttribute('data-state', 'completed', { timeout: 120_000 });
    expect((await saveAndHash(alice.page, 'relayed.bin')).hash).toBe(await sha256File(file));
  } finally {
    await browser.close();
  }
});
