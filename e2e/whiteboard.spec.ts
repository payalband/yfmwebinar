// SPDX-License-Identifier: AGPL-3.0-only
import { expect, test } from '@playwright/test';
import type { Locator, Page } from '@playwright/test';
import { OPEN_URL, boxOf, closeContexts, joinRoom, openLobby, uniqueRoom } from './helpers.ts';

test.afterEach(closeContexts);

const board = (page: Page): Locator => page.locator('#whiteboard');

// How many pixels of the whiteboard differ from its background (its first pixel).
const inkedPixels = (page: Page): Promise<number> =>
    board(page)
        .locator('canvas.excalidraw__canvas.static')
        .evaluate((canvas: HTMLCanvasElement) => {
            if (!canvas.width || !canvas.height) return 0;
            const { data } = canvas.getContext('2d')!.getImageData(0, 0, canvas.width, canvas.height);
            let count = 0;
            for (let i = 0; i < data.length; i += 4) {
                if (data[i] !== data[0] || data[i + 1] !== data[1] || data[i + 2] !== data[2]) count++;
            }
            return count;
        });

const RECTANGLE_TOOL = '[data-testid="toolbar-rectangle"]';
const rectangleTool = (page: Page): Locator => board(page).locator(RECTANGLE_TOOL);

// Draws a rectangle with the toolbar's rectangle tool, `dx` px right of the board's centre.
async function drawRectangle(page: Page, dx = 0): Promise<void> {
    // The tool is a hidden radio button in its icon's label.
    await board(page)
        .locator('label', { has: page.locator(RECTANGLE_TOOL) })
        .click();
    const box = await boxOf(board(page).locator('canvas.excalidraw__canvas.interactive'));
    const x = box.x + box.width / 2 + dx;
    const y = box.y + box.height / 2;
    await page.mouse.move(x - 50, y - 40);
    await page.mouse.down();
    await page.mouse.move(x, y, { steps: 5 });
    await page.mouse.move(x + 50, y + 40, { steps: 5 });
    await page.mouse.up();
}

async function openForEveryone(host: Page): Promise<void> {
    const opened = host.waitForResponse((res) => res.url().endsWith('/api/host/whiteboard') && res.ok());
    await host.click('#btn-whiteboard');
    await opened;
    await expect(board(host).locator('.excalidraw')).toBeVisible();
}

test('the host opens the whiteboard for everyone and what anyone draws, everyone sees', async ({ browser }) => {
    const room = uniqueRoom('whiteboard');
    const host = await openLobby(browser, OPEN_URL);
    await joinRoom(host, { name: 'Host', room });
    const guest = await openLobby(browser, OPEN_URL, { room });
    await joinRoom(guest, { name: 'Guest' });

    // Only hosts can open it.
    await expect(guest.locator('#btn-whiteboard')).toBeHidden();
    await expect(host.locator('#btn-whiteboard')).toBeVisible();
    await openForEveryone(host);
    await expect(host.locator('#btn-whiteboard')).toHaveAttribute('aria-pressed', 'true');

    await expect(guest.locator('.toast').filter({ hasText: 'whiteboard is open' })).toBeVisible();
    await expect(board(guest).locator('.excalidraw')).toBeVisible();
    // The tiles move to the strip beside it.
    await expect(guest.locator('#spotlight')).toBeHidden();
    await expect(guest.locator('#grid .tile')).toHaveCount(2);

    await drawRectangle(host, -150);
    await expect.poll(() => inkedPixels(guest)).toBeGreaterThan(100);
    const hostInk = await inkedPixels(guest);
    await drawRectangle(guest, 150);
    await expect.poll(() => inkedPixels(host)).toBeGreaterThan(hostInk + 100);

    // Someone joining later gets the board from the others.
    const late = await openLobby(browser, OPEN_URL, { room });
    await joinRoom(late, { name: 'Late' });
    await expect(board(late).locator('.excalidraw')).toBeVisible();
    await expect.poll(() => inkedPixels(late)).toBeGreaterThan(hostInk + 100);

    // Anyone can hide it just for themselves.
    await guest.click('#btn-whiteboard');
    await expect(board(guest)).toBeHidden();
    await expect(board(host)).toBeVisible();
    await guest.click('#btn-whiteboard');
    await expect(board(guest)).toBeVisible();

    // The host closes it for everyone.
    await host.click('#btn-whiteboard');
    await host.locator('#confirm-dialog').getByRole('button', { name: 'Close for everyone' }).click();
    await expect(board(guest)).toBeHidden();
    await expect(board(host)).toBeHidden();
    await expect(guest.locator('#btn-whiteboard')).toBeHidden();
    await expect(guest.locator('.toast').filter({ hasText: 'whiteboard was closed' })).toBeVisible();
});

test('the host lets only hosts and co-hosts draw on the whiteboard', async ({ browser }) => {
    const room = uniqueRoom('whiteboard-mod');
    const host = await openLobby(browser, OPEN_URL);
    await joinRoom(host, { name: 'Host', room });
    const guest = await openLobby(browser, OPEN_URL, { room });
    await joinRoom(guest, { name: 'Guest' });
    await openForEveryone(host);
    await expect(rectangleTool(guest)).toBeAttached();

    await host.click('#btn-people');
    await host.click('#btn-people-more');
    await host.click('#btn-moderation');
    const saved = host.waitForResponse((res) => res.url().endsWith('/api/host/moderation') && res.ok());
    await host.locator('#moderation-dialog [data-moderation="whiteboardHostsOnly"]').click();
    await saved;

    await expect(guest.locator('.toast').filter({ hasText: 'turned off drawing on the whiteboard' })).toBeVisible();
    // Participants can only look; the host still draws.
    await expect(rectangleTool(guest)).toHaveCount(0);
    await host.keyboard.press('Escape');
    await drawRectangle(host);
    await expect.poll(() => inkedPixels(guest)).toBeGreaterThan(100);
});
