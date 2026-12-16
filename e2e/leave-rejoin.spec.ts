// SPDX-License-Identifier: AGPL-3.0-only
// Leaving a meeting must leave nothing behind: no handler left from the last room (everything would arrive twice
// after joining again), and no camera or microphone still capturing.
import { expect, test } from '@playwright/test';
import type { Page } from '@playwright/test';
import { OPEN_URL, boxOf, closeContexts, joinRoom, openLobby, uniqueRoom } from './helpers.ts';

test.afterEach(closeContexts);

async function leave(page: Page): Promise<void> {
    await page.click('#btn-leave');
    await expect(page.locator('#lobby')).toBeVisible();
}

test('after leaving and joining again twice, messages, reactions and the whiteboard arrive once', async ({
    browser,
}) => {
    const room = uniqueRoom('rejoin');
    const host = await openLobby(browser, OPEN_URL);
    await joinRoom(host, { name: 'Host', room });
    const guest = await openLobby(browser, OPEN_URL, { room });
    await joinRoom(guest, { name: 'Guest' });
    for (let i = 0; i < 2; i++) {
        await leave(guest);
        await joinRoom(guest, { name: 'Guest', room });
    }
    await expect(host.locator('#grid .tile')).toHaveCount(2);
    await expect(guest.locator('#grid .tile')).toHaveCount(2);

    // Chat (a text stream).
    await host.click('#btn-chat');
    await host.fill('#chat-input', 'hello after rejoining');
    await host.press('#chat-input', 'Enter');
    await guest.click('#btn-chat');
    const message = guest.locator('#chat-messages').getByText('hello after rejoining', { exact: true });
    await expect(message).toHaveCount(1);

    // A reaction (a data message).
    await host.click('#btn-reactions');
    await host.click('#reaction-picker button[aria-label="Celebrate"]');
    const reaction = guest.locator('#reactions .reaction').filter({ hasText: 'Host' });
    await expect(reaction).toHaveCount(1);
    await guest.waitForTimeout(500);
    await expect(reaction).toHaveCount(1);
    await expect(message).toHaveCount(1);

    // The whiteboard's handlers are on the new room: what the host draws gets to the guest. (A stream handler set
    // twice would throw, which closeContexts reports.)
    const opened = host.waitForResponse((res) => res.url().endsWith('/api/host/whiteboard') && res.ok());
    await host.click('#btn-whiteboard');
    await opened;
    const guestBoard = guest.locator('#whiteboard .excalidraw');
    await expect(guestBoard).toBeVisible();
    await host.locator('#whiteboard label', { has: host.locator('[data-testid="toolbar-rectangle"]') }).click();
    const box = await boxOf(host.locator('#whiteboard canvas.excalidraw__canvas.interactive'));
    const [x, y] = [box.x + box.width / 2, box.y + box.height / 2];
    await host.mouse.move(x - 60, y - 40);
    await host.mouse.down();
    await host.mouse.move(x + 60, y + 40, { steps: 8 });
    await host.mouse.up();
    await expect
        .poll(() =>
            guest.locator('#whiteboard canvas.excalidraw__canvas.static').evaluate((canvas: HTMLCanvasElement) => {
                if (!canvas.width || !canvas.height) return 0;
                const { data } = canvas.getContext('2d')!.getImageData(0, 0, canvas.width, canvas.height);
                let inked = 0;
                for (let i = 0; i < data.length; i += 4) if (data[i] !== data[0]) inked++;
                return inked;
            }),
        )
        .toBeGreaterThan(100);
});

// Every camera and microphone the page opened is recorded, so the test can see which are still capturing.
const recordTracks = () => {
    window.__tracks = [];
    const md = navigator.mediaDevices;
    // Init scripts also run in documents without media devices (e.g. about:blank).
    if (!md) return;
    const record =
        <A extends unknown[]>(open: (...args: A) => Promise<MediaStream>) =>
        async (...args: A) => {
            const stream = await open(...args);
            window.__tracks.push(...stream.getTracks());
            return stream;
        };
    md.getUserMedia = record(md.getUserMedia.bind(md));
    if (md.getDisplayMedia) md.getDisplayMedia = record(md.getDisplayMedia.bind(md));
};

test('leaving stops the camera and microphone the meeting used', async ({ browser }) => {
    const page = await openLobby(browser, OPEN_URL, { initScript: recordTracks });
    await joinRoom(page, { name: 'Solo', room: uniqueRoom('tracks') });
    await expect(page.locator('#btn-mic')).toHaveAttribute('aria-pressed', 'true');
    await expect(page.locator('#btn-cam')).toHaveAttribute('aria-pressed', 'true');
    const kinds = await page.evaluate(() => window.__tracks.filter((t) => t.readyState === 'live').map((t) => t.kind));
    expect(kinds.sort()).toEqual(['audio', 'video']);
    const inMeeting = await page.evaluate(() => window.__tracks.length);

    await leave(page);
    // The lobby's preview opens the camera again, as a new track; the meeting's tracks have all ended.
    await expect
        .poll(() => page.evaluate((n) => window.__tracks.slice(0, n).map((t) => t.readyState), inMeeting))
        .toEqual(Array(inMeeting).fill('ended'));
});
