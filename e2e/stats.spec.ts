// SPDX-License-Identifier: AGPL-3.0-only
import { expect, test } from '@playwright/test';
import type { Page } from '@playwright/test';
import { OPEN_URL, closeContexts, joinRoom, openLobby, uniqueRoom } from './helpers.ts';

test.afterEach(closeContexts);

async function openStats(page: Page) {
    await page.click('#btn-more');
    await page.getByRole('button', { name: 'Stats', exact: true }).click();
    await expect(page.locator('#stats-panel')).toBeFocused();
}

test('a guest sees local and subscribed track statistics and stops sampling when the panel closes', async ({
    browser,
}) => {
    const room = uniqueRoom('stats');
    const host = await openLobby(browser, OPEN_URL, { room });
    await joinRoom(host, { name: 'Host' });
    const guest = await openLobby(browser, OPEN_URL, { room });
    await joinRoom(guest, { name: 'Guest' });

    await expect(guest.locator('.tile.local')).toHaveClass(/has-video/);

    // Count calls at the track API used by the panel. The SDK also monitors the receiver independently.
    await guest.evaluate(async () => {
        const { state } = await import('/js/core/state.ts');
        const { cameraOf } = await import('/js/infrastructure/livekit/index.ts');
        const track = cameraOf(state.room!.localParticipant)?.track;
        if (!track) throw new Error('No local camera');
        const getReport = track.getRTCStatsReport.bind(track);
        window.__statsReads = 0;
        track.getRTCStatsReport = () => {
            window.__statsReads++;
            return getReport();
        };
    });
    await openStats(guest);
    const panel = guest.getByRole('complementary', { name: 'Stats' });
    const local = panel.locator('section').filter({ has: guest.getByRole('heading', { name: 'Guest' }) });
    const remote = panel.locator('section').filter({ has: guest.getByRole('heading', { name: 'Host' }) });
    await expect(local).toContainText('Sending');
    await expect(remote).toContainText('Receiving');
    await expect(remote.locator('dl').first().locator('dd').first()).toHaveText(/[0-9]/);

    await expect(remote.locator('dl').last().locator('dd').last()).toHaveText(/\d+ × \d+/);

    // Independent read of the browser's inbound RTP report, bypassing the panel's formatting and sampler.
    const expected = await guest.evaluate(async () => {
        const { state } = await import('/js/core/state.ts');
        const { cameraOf } = await import('/js/infrastructure/livekit/index.ts');
        const peer = [...state.room!.remoteParticipants.values()][0];
        const report = await cameraOf(peer)?.track?.getRTCStatsReport();
        const video = [...(report?.values() ?? [])].find((s) => s.type === 'inbound-rtp' && s.frameWidth > 0);
        if (!video) throw new Error('Missing inbound video');
        return {
            size: [video.frameWidth, video.frameHeight].join(' × '),
            codec: String(report?.get(video.codecId)?.mimeType),
        };
    });
    await expect(remote).toContainText(expected.size);
    await expect(remote).toContainText(expected.codec);
    await host.click('#btn-cam');
    await expect(remote.getByText('Camera off')).toBeVisible();
    await expect(remote).not.toContainText(expected.size);
    await expect(remote.locator('dl').first()).toContainText(/audio\//i);

    await guest.keyboard.press('Escape');
    await expect(panel).toBeHidden();
    await expect(guest.locator('#btn-more')).toBeFocused();
    const reads = await guest.evaluate(() => window.__statsReads);
    expect(reads).toBeGreaterThan(0);
    await guest.waitForTimeout(2200);
    expect(await guest.evaluate(() => window.__statsReads)).toBe(reads);

    await openStats(guest);
    await guest.click('#btn-people');
    await expect(panel).toBeHidden();
    await openStats(guest);
    await guest.click('#btn-leave');
    await expect(guest.locator('#lobby')).toBeVisible();
    await expect(guest.locator('#stats-content')).toBeEmpty();
});

test('a view-only attendee can reopen Stats during a reconnect without retaining old measurements', async ({
    browser,
}) => {
    test.setTimeout(100_000);
    const room = uniqueRoom('stats-webinar');
    const host = await openLobby(browser, OPEN_URL, { room });
    await joinRoom(host, { name: 'Speaker' });
    await host.click('#btn-lock');
    await host.locator('#webinar-toggle').check();
    await expect(host.locator('#room-webinar')).toBeVisible();

    const viewer = await openLobby(browser, OPEN_URL, { room });
    await joinRoom(viewer, { name: 'Viewer' });
    await openStats(viewer);
    const panel = viewer.locator('#stats-panel');
    const own = panel.locator('section').filter({ has: viewer.getByRole('heading', { name: 'Viewer' }) });
    await expect(own.getByText('Microphone off')).toBeVisible();
    await expect(own.getByText('Camera off')).toBeVisible();
    const remote = panel.locator('section').filter({ has: viewer.getByRole('heading', { name: 'Speaker' }) });
    await expect(remote).toContainText(/video\//i);

    await viewer.context().setOffline(true);
    await expect(panel.getByText('Reconnecting...')).toBeVisible({ timeout: 30_000 });
    await expect(panel.locator('section')).toHaveCount(0);
    await viewer.click('#stats-close');
    await openStats(viewer);
    await expect(panel.getByText('Reconnecting...')).toBeVisible();
    await viewer.context().setOffline(false);
    await expect(panel.getByText('Reconnecting...')).toBeHidden({ timeout: 45_000 });
    await expect(remote).toContainText(/video\//i);

    await host.click('#lock-close');
    await host.click('#btn-leave');
    await host.click('#confirm-alt');
    await expect(remote).toHaveCount(0);
});

test('a lone participant sees their camera is not being sent until someone else joins', async ({ browser }) => {
    const room = uniqueRoom('stats-alone');
    const host = await openLobby(browser, OPEN_URL, { room });
    await joinRoom(host, { name: 'Host' });
    await expect(host.locator('.tile.local')).toHaveClass(/has-video/);
    await openStats(host);
    const own = host.locator('#stats-panel section').filter({ has: host.getByRole('heading', { name: 'Host' }) });
    const paused = own.getByText('Not being sent: nobody is watching');
    await expect(paused).toBeVisible({ timeout: 20_000 });

    const guest = await openLobby(browser, OPEN_URL, { room });
    await joinRoom(guest, { name: 'Guest' });
    await expect(paused).toBeHidden({ timeout: 20_000 });
    await expect(own.locator('dl').last().locator('dd').last()).toHaveText(/\d+ × \d+/);
});
