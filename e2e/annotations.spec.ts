// SPDX-License-Identifier: AGPL-3.0-only
import { expect, test } from '@playwright/test';
import type { Page } from '@playwright/test';
import { OPEN_URL, boxOf, closeContexts, joinRoom, openLobby, uniqueRoom } from './helpers.ts';

test.afterEach(closeContexts);

// How many pixels of a screen share's drawing canvas have something on them.
const inkedPixels = (page: Page): Promise<number> =>
    page.locator('.tile.screen canvas.annotations').evaluate((canvas: HTMLCanvasElement) => {
        if (!canvas.width || !canvas.height) return 0;
        const { data } = canvas.getContext('2d')!.getImageData(0, 0, canvas.width, canvas.height);
        let count = 0;
        for (let i = 3; i < data.length; i += 4) if (data[i]) count++;
        return count;
    });

async function drawLine(page: Page): Promise<void> {
    const box = await boxOf(page.locator('.tile.screen canvas.annotations'));
    const cx = box.x + box.width / 2;
    const cy = box.y + box.height / 2;
    await page.mouse.move(cx - 60, cy);
    await page.mouse.down();
    for (let i = 1; i <= 12; i++) await page.mouse.move(cx - 60 + i * 10, cy + i * 3);
    await page.mouse.up();
}

test('viewers draw on a screen share, everyone sees it and it fades away', async ({ browser }) => {
    const room = uniqueRoom('annotate');
    const host = await openLobby(browser, OPEN_URL);
    await joinRoom(host, { name: 'Host', room });
    const guest = await openLobby(browser, OPEN_URL, { room });
    await joinRoom(guest, { name: 'Guest' });

    await guest.click('#btn-screen');
    await expect(host.locator('.tile.screen')).toBeVisible();
    await expect(guest.locator('.tile.screen')).toBeVisible();
    // Camera tiles have no pen.
    await expect(host.locator('.tile:not(.screen) .annotate-btn')).toHaveCount(0);

    const pen = host.locator('.tile.screen .annotate-btn');
    await pen.click();
    await expect(pen).toHaveAttribute('aria-pressed', 'true');
    await expect(host.locator('.tile.screen')).toHaveClass(/annotating/);

    await drawLine(host);
    // The sharer sees it on their own tile, and so does the one drawing.
    await expect.poll(() => inkedPixels(guest)).toBeGreaterThan(50);
    expect(await inkedPixels(host)).toBeGreaterThan(50);
    // Double-clicking while drawing doesn't go fullscreen.
    await host.locator('.tile.screen canvas.annotations').dblclick();
    expect(await host.evaluate(() => Boolean(document.fullscreenElement))).toBe(false);

    // Gone after a few seconds, with nothing to clear.
    await expect.poll(() => inkedPixels(guest), { timeout: 10_000 }).toBe(0);

    // Esc puts the pen away.
    await pen.focus();
    await host.keyboard.press('Escape');
    await expect(pen).toHaveAttribute('aria-pressed', 'false');
});

test('the host lets only hosts and co-hosts draw on shared screens', async ({ browser }) => {
    const room = uniqueRoom('annotate-mod');
    const host = await openLobby(browser, OPEN_URL);
    await joinRoom(host, { name: 'Host', room });
    const guest = await openLobby(browser, OPEN_URL, { room });
    await joinRoom(guest, { name: 'Guest' });

    await host.click('#btn-screen');
    const pen = guest.locator('.tile.screen .annotate-btn');
    await pen.click();
    await expect(pen).toHaveAttribute('aria-pressed', 'true');

    await host.click('#btn-people');
    await host.click('#btn-people-more');
    await host.click('#btn-moderation');
    const saved = host.waitForResponse((res) => res.url().endsWith('/api/host/moderation') && res.ok());
    await host.locator('#moderation-dialog [data-moderation="annotateHostsOnly"]').click();
    await saved;

    await expect(guest.locator('.toast').filter({ hasText: 'turned off drawing' })).toBeVisible();
    await expect(pen).toBeHidden();
    await expect(guest.locator('.tile.screen')).not.toHaveClass(/annotating/);
    await expect(host.locator('.tile.screen .annotate-btn')).toBeAttached();
    await expect(host.locator('.tile.screen .annotate-btn')).not.toHaveAttribute('hidden');
});
