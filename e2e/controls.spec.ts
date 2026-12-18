// SPDX-License-Identifier: AGPL-3.0-only
import { expect, test } from '@playwright/test';
import { OPEN_URL, closeContexts, joinRoom, openLobby, uniqueRoom } from './helpers.ts';

test.afterEach(closeContexts);

test('on a 320px screen every control fits and extras move into the More menu', async ({ browser }) => {
    const page = await openLobby(browser, OPEN_URL, { viewport: { width: 320, height: 640 } });
    await joinRoom(page, { name: 'Mobile', room: uniqueRoom('mobile') });

    const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
    expect(overflow).toBeLessThanOrEqual(0);
    for (const id of ['#btn-mic', '#btn-cam', '#btn-screen', '#btn-chat', '#btn-people', '#btn-more', '#btn-leave']) {
        await expect(page.locator(id)).toBeInViewport();
    }
    await expect(page.locator('#btn-settings')).toBeHidden();

    await page.click('#btn-more');
    await expect(page.locator('#more-menu')).toBeVisible();
    await expect(page.locator('#btn-more')).toHaveAttribute('aria-expanded', 'true');
    await page.click('#btn-settings');
    await expect(page.locator('#more-menu')).toBeHidden();
    await expect(page.locator('#settings-panel')).toBeVisible();

    // Growing the window puts the moved buttons back in the bar.
    await page.setViewportSize({ width: 1280, height: 720 });
    await expect(page.locator('.controls-center #btn-screen')).toBeVisible();
    await expect(page.locator('.controls-left #btn-invite')).toBeVisible();
});

test('on desktop the bar is grouped like Meet and extras open from the More menu', async ({ browser }) => {
    const room = uniqueRoom('desk');
    const page = await openLobby(browser, OPEN_URL);
    await joinRoom(page, { name: 'Desk', room });

    await expect(page.locator('.controls-left #btn-invite')).toBeVisible();
    await expect(page.locator('#bar-room')).toHaveText(room);
    for (const id of [
        '#btn-mic',
        '#btn-cam',
        '#btn-screen',
        '#btn-reactions',
        '#btn-hand',
        '#btn-more',
        '#btn-leave',
    ]) {
        await expect(page.locator(`.controls-center ${id}`)).toBeVisible();
    }
    for (const id of ['#btn-people', '#btn-chat', '#btn-lock']) {
        await expect(page.locator(`.controls-right ${id}`)).toBeVisible();
    }

    await page.hover('#btn-cam');
    await expect
        .poll(() => page.locator('#btn-cam').evaluate((el) => getComputedStyle(el, '::after').opacity))
        .toBe('1');

    await expect(page.locator('#btn-settings')).toBeHidden();
    await page.click('#btn-more');
    await expect(page.locator('#btn-settings')).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(page.locator('#more-menu')).toBeHidden();
});

// The fake camera plays a phone's front camera; asking for the back one ('environment', or its device id) gets it
// reported as the back camera.
function fakeFrontAndBackCamera() {
    const md = navigator.mediaDevices;
    // Init scripts also run in documents without media devices (e.g. about:blank).
    if (!md) return;
    const enumerate = md.enumerateDevices.bind(md);
    const getUserMedia = md.getUserMedia.bind(md);
    const BACK = 'fake-back-camera';
    md.enumerateDevices = async () => {
        const devices = await enumerate();
        if (!devices.some((d) => d.kind === 'videoinput' && d.deviceId)) return devices;
        const back = { kind: 'videoinput', deviceId: BACK, groupId: BACK, label: 'Back camera' } as const;
        return [...devices, { ...back, toJSON: () => back }];
    };
    md.getUserMedia = async (constraints) => {
        const video = constraints?.video;
        const wanted = (value: ConstrainDOMString | undefined) =>
            typeof value === 'object' && !Array.isArray(value) ? (value.exact ?? value.ideal) : value;
        const back =
            typeof video === 'object' &&
            (wanted(video.deviceId) === BACK ||
                (!(typeof video.deviceId === 'object' && !Array.isArray(video.deviceId) && video.deviceId.exact) &&
                    wanted(video.facingMode) === 'environment'));
        const { deviceId, ...rest } = typeof video === 'object' ? video : {};
        const stream = await getUserMedia({
            ...constraints,
            ...(video ? { video: back || wanted(deviceId) === BACK ? rest : video } : {}),
        });
        for (const track of stream.getVideoTracks()) {
            const settings = track.getSettings.bind(track);
            track.getSettings = () => ({
                ...settings(),
                facingMode: back ? 'environment' : 'user',
                ...(back ? { deviceId: BACK } : {}),
            });
        }
        return stream;
    };
}

test('on a phone one button switches between the front and back camera', async ({ browser }) => {
    const page = await openLobby(browser, OPEN_URL, {
        viewport: { width: 390, height: 844 },
        mobile: true,
        initScript: fakeFrontAndBackCamera,
    });
    const preview = page.locator('#preview-video');
    await expect(page.locator('#preview-switch-cam')).toBeEnabled();
    await expect(preview).not.toHaveClass(/back-camera/);
    await page.click('#preview-switch-cam');
    // The back camera films what you see, so it isn't mirrored.
    await expect(preview).toHaveClass(/back-camera/);

    await joinRoom(page, { name: 'Phone', room: uniqueRoom('flip') });
    const switchCam = page.locator('#btn-switch-cam');
    const ownVideo = page.locator('.tile.local:not(.screen) video');
    await expect(switchCam).toBeInViewport();
    await expect(ownVideo).toHaveClass(/back-camera/);
    await switchCam.click();
    await expect(ownVideo).not.toHaveClass(/back-camera/);
    await expect(ownVideo).toHaveCSS('transform', 'matrix(-1, 0, 0, 1, 0, 0)');
    await switchCam.click();
    await expect(ownVideo).toHaveClass(/back-camera/);

    await page.click('#btn-cam');
    await expect(switchCam).toHaveAttribute('aria-disabled', 'true');
});

test('holding Space while muted talks, and letting go mutes again', async ({ browser }) => {
    const page = await openLobby(browser, OPEN_URL);
    await joinRoom(page, { name: 'Talker', room: uniqueRoom('ptt') });
    const mic = page.locator('#btn-mic');
    await mic.click();
    await expect(mic).toHaveAttribute('aria-pressed', 'false');

    // On a focused button Space presses it, as usual.
    await mic.focus();
    await page.keyboard.press('Space');
    await expect(mic).toHaveAttribute('aria-pressed', 'true');
    await page.keyboard.press('Space');
    await expect(mic).toHaveAttribute('aria-pressed', 'false');

    await mic.evaluate((el) => el.blur());
    await page.keyboard.down('Space');
    await expect(mic).toHaveAttribute('aria-pressed', 'true');
    await page.keyboard.up('Space');
    await expect(mic).toHaveAttribute('aria-pressed', 'false');

    // A quick tap, released before unmuting finishes, still ends muted.
    await page.keyboard.press('Space');
    await expect(mic).toHaveAttribute('aria-pressed', 'false');
    await page.waitForTimeout(500);
    await expect(mic).toHaveAttribute('aria-pressed', 'false');
});

test('on desktop there is no switch camera button', async ({ browser }) => {
    const page = await openLobby(browser, OPEN_URL, { initScript: fakeFrontAndBackCamera });
    await expect(page.locator('#preview-video')).toHaveJSProperty('paused', false);
    await expect(page.locator('#preview-switch-cam')).toBeHidden();
    await joinRoom(page, { name: 'Desk', room: uniqueRoom('noflip') });
    await expect(page.locator('#btn-switch-cam')).toBeHidden();
});
