// SPDX-License-Identifier: AGPL-3.0-only
import { expect, test } from '@playwright/test';
import type { Browser, Page } from '@playwright/test';
import { OPEN_URL, closeContexts, isPlaying, joinRoom, openLobby, uniqueRoom } from './helpers.ts';

test.afterEach(closeContexts);

async function openSettings(page: Page) {
    await page.click('#btn-more');
    await page.click('#btn-settings');
    await expect(page.locator('#settings-panel')).toBeVisible();
}

const cameraTile = (page: Page, name: string) =>
    page.locator('.tile:not(.screen)').filter({ has: page.locator('.tile-name', { hasText: name }) });

// What the page asked LiveKit for the first remote participant's camera.
const remoteCamera = (page: Page) =>
    page.evaluate(async () => {
        const { state } = await import('/js/core/state.ts');
        const { isCameraPublication } = await import('/js/infrastructure/livekit/index.ts');
        const peer = [...state.room!.remoteParticipants.values()][0];
        const pub = [...peer.trackPublications.values()].find(isCameraPublication);
        if (!pub) throw new Error('No remote camera');
        return { desired: pub.isDesired, quality: pub.videoQuality };
    });

async function joinTwo(browser: Browser, room: string) {
    const host = await openLobby(browser, OPEN_URL, { room });
    await joinRoom(host, { name: 'Host' });
    const guest = await openLobby(browser, OPEN_URL, { room });
    await joinRoom(guest, { name: 'Guest' });
    await expect(cameraTile(guest, 'Host')).toHaveClass(/has-video/);
    await expect(cameraTile(host, 'Guest')).toHaveClass(/has-video/);
    return { host, guest };
}

test('video from others can be lowered or turned off, is remembered, and comes back', async ({ browser }) => {
    const room = uniqueRoom('data-saver');
    const { host, guest } = await joinTwo(browser, room);
    const hostTile = cameraTile(guest, 'Host');
    const note = hostTile.locator('.data-saver-note');

    await openSettings(guest);
    await guest.selectOption('#data-saver-video', 'low');
    await expect.poll(() => remoteCamera(guest)).toEqual({ desired: true, quality: 0 });
    await expect(hostTile).toHaveClass(/has-video/);

    await guest.selectOption('#data-saver-video', 'off');
    await expect(hostTile).not.toHaveClass(/has-video/);
    await expect(note).toHaveText('Video paused to save data');
    await expect.poll(() => remoteCamera(guest)).toMatchObject({ desired: false });
    // Only the guest stops receiving: the host still gets the guest's camera.
    await expect.poll(() => isPlaying(cameraTile(host, 'Guest').locator('video'))).toBe(true);

    // Kept in this browser: joining again, the host's camera isn't received from the start.
    await guest.reload();
    await joinRoom(guest, { name: 'Guest' });
    await expect(cameraTile(guest, 'Host').locator('.data-saver-note')).toHaveText('Video paused to save data');
    await expect(cameraTile(guest, 'Host')).not.toHaveClass(/has-video/);

    await openSettings(guest);
    await expect(guest.locator('#data-saver-video')).toHaveValue('off');
    await guest.selectOption('#data-saver-video', 'high');
    await expect(cameraTile(guest, 'Host')).toHaveClass(/has-video/);
    await expect(cameraTile(guest, 'Host').locator('.data-saver-note')).toBeHidden();
    await expect.poll(() => isPlaying(cameraTile(guest, 'Host').locator('video'))).toBe(true);
});

test('hiding your own video hides it only from you', async ({ browser }) => {
    const { host, guest } = await joinTwo(browser, uniqueRoom('data-saver-self'));
    const ownTile = guest.locator('.tile.local:not(.screen)');

    await openSettings(guest);
    const toggle = guest.getByRole('switch', { name: 'Hide my own video' });
    await toggle.check();
    await expect(ownTile.locator('video')).toBeHidden();
    await expect(ownTile.locator('.data-saver-note')).toHaveText('Self view hidden');
    await expect.poll(() => isPlaying(cameraTile(host, 'Guest').locator('video'))).toBe(true);

    // With the camera off there's nothing to hide.
    await guest.click('#btn-cam');
    await expect(ownTile.locator('.data-saver-note')).toBeHidden();
    await guest.click('#btn-cam');
    await expect(ownTile.locator('.data-saver-note')).toBeVisible();

    await toggle.uncheck();
    await expect(ownTile.locator('video')).toBeVisible();
    await expect(ownTile.locator('.data-saver-note')).toBeHidden();
});

test('a poor connection offers to turn off video from others, once a meeting', async ({ browser }) => {
    const { guest } = await joinTwo(browser, uniqueRoom('data-saver-hint'));
    const hint = guest.locator('#data-saver-hint');
    const reportPoorConnection = () =>
        guest.evaluate(async () => {
            const { state } = await import('/js/core/state.ts');
            const { ConnectionQuality } = await import('/js/infrastructure/livekit/index.ts');
            const room = state.room!;
            room.emit('connectionQualityChanged', ConnectionQuality.Poor, room.localParticipant);
        });

    await expect(hint).toBeHidden();
    await reportPoorConnection();
    await expect(hint).toBeVisible();
    await hint.getByRole('button', { name: 'Turn off video' }).click();
    await expect(hint).toBeHidden();
    await expect(guest.locator('.toast').filter({ hasText: 'Video from others is off' })).toBeVisible();
    await expect(cameraTile(guest, 'Host').locator('.data-saver-note')).toHaveText('Video paused to save data');
    await expect(guest.locator('#data-saver-video')).toHaveValue('off');

    await reportPoorConnection();
    await expect(hint).toBeHidden();
});
