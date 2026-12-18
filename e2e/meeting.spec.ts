// SPDX-License-Identifier: AGPL-3.0-only
import fs from 'node:fs/promises';
import { expect, test } from '@playwright/test';
import {
    AUTH_URL,
    HOST_USER,
    OPEN_URL,
    boxOf,
    closeContexts,
    isPlaying,
    joinRoom,
    openLobby,
    uniqueRoom,
} from './helpers.ts';

test.afterEach(closeContexts);

test('lobby shows the camera preview and a live feed in Settings', async ({ browser }) => {
    const page = await openLobby(browser, OPEN_URL);
    await expect.poll(() => isPlaying(page.locator('#preview-video'))).toBe(true);

    await page.click('#preview-settings');
    await expect(page.locator('#settings-dialog')).toBeVisible();
    await expect.poll(() => isPlaying(page.locator('#settings-video'))).toBe(true);
    await expect(page.locator('#select-videoinput option')).not.toHaveCount(0);

    await page.click('#settings-dialog .primary-btn');
    await expect(page.locator('#settings-dialog')).toBeHidden();
    await expect.poll(() => page.locator('#settings-video').evaluate((v: HTMLVideoElement) => v.srcObject)).toBeNull();
});

test('a site embedding the lobby in a hidden iframe gets no camera or microphone prompt until it shows it', async ({
    browser,
}) => {
    const page = await openLobby(browser, OPEN_URL, {
        initScript: () => {
            window.__mediaRequests = 0;
            const md = navigator.mediaDevices;
            // Init scripts also run in documents without media devices (e.g. about:blank).
            if (!md) return;
            const getUserMedia = md.getUserMedia.bind(md);
            md.getUserMedia = (constraints) => {
                window.__mediaRequests++;
                return getUserMedia(constraints);
            };
        },
    });
    await page.evaluate(() => {
        const iframe = document.createElement('iframe');
        iframe.id = 'embedded';
        iframe.allow = 'camera; microphone';
        iframe.style.cssText = 'display: none; position: fixed; inset: 0; width: 100%; height: 100%';
        iframe.src = '/';
        document.body.append(iframe);
    });
    const frame = page.frameLocator('#embedded');
    const mediaRequests = () => frame.locator('html').evaluate(() => window.__mediaRequests);
    await expect(frame.locator('#join-btn')).toHaveText('Join meeting');
    // Nothing visible to wait for: give a preview started on load the time to ask.
    await page.waitForTimeout(1000);
    expect(await mediaRequests()).toBe(0);

    await page.locator('#embedded').evaluate((iframe: HTMLIFrameElement) => (iframe.style.display = 'block'));
    await expect.poll(() => isPlaying(frame.locator('#preview-video'))).toBe(true);
    expect(await mediaRequests()).toBeGreaterThan(0);
});

test('a screen picked in the lobby is shared as soon as you join, and can be dropped before', async ({ browser }) => {
    const room = uniqueRoom('lobby-screen');
    const host = await openLobby(browser, OPEN_URL);
    await joinRoom(host, { name: 'Host', room });
    const guest = await openLobby(browser, OPEN_URL, { room });

    // Picking a screen and dropping it again leaves nothing to share.
    await guest.click('#preview-screen');
    await expect(guest.locator('#preview-screen')).toHaveAttribute('aria-pressed', 'true');
    await expect.poll(() => isPlaying(guest.locator('#preview-screen-video'))).toBe(true);
    // The screen takes the preview, the camera moves to a small window in the corner.
    const screenBox = await boxOf(guest.locator('#preview-screen-video'));
    const cameraBox = await boxOf(guest.locator('#preview-video'));
    expect(cameraBox.width).toBeLessThan(screenBox.width / 2);
    expect(cameraBox.x).toBeGreaterThan(screenBox.x + screenBox.width / 2);
    await guest.click('#preview-screen');
    await expect(guest.locator('#preview-screen')).toHaveAttribute('aria-pressed', 'false');
    await expect(guest.locator('#preview-screen-video')).toBeHidden();

    await guest.click('#preview-screen');
    await expect(guest.locator('#preview-screen')).toHaveAttribute('aria-pressed', 'true');
    await joinRoom(guest, { name: 'Guest' });
    await expect(guest.locator('#btn-screen')).toHaveAttribute('aria-pressed', 'true');
    await expect.poll(() => isPlaying(host.locator('.tile.screen video'))).toBe(true);

    // Leaving stops it, and the lobby has nothing picked for the next meeting.
    await guest.click('#btn-leave');
    await expect(guest.locator('#lobby')).toBeVisible();
    await expect(host.locator('.tile.screen')).toHaveCount(0);
    // Their sound goes too.
    await expect(host.locator('#audio-sink audio')).toHaveCount(0);
    await expect(guest.locator('#preview-screen')).toHaveAttribute('aria-pressed', 'false');
});

test('Settings keeps the camera off when it is turned off in the lobby', async ({ browser }) => {
    const page = await openLobby(browser, OPEN_URL);
    await expect.poll(() => isPlaying(page.locator('#preview-video'))).toBe(true);
    await page.click('#preview-cam');
    await expect(page.locator('#preview-placeholder')).toContainText('Camera is off');

    await page.click('#preview-settings');
    await expect(page.locator('#settings-video-placeholder')).toContainText('Camera is off');
    await page.click('.bg-option[data-background="beach"]');
    await expect(page.locator('#background-hint')).toBeVisible();
    expect(await page.locator('#settings-video').evaluate((v: HTMLVideoElement) => v.srcObject)).toBeNull();
});

test('the lobby shows the microphone off when the browser blocks it', async ({ browser }) => {
    const page = await openLobby(browser, OPEN_URL, {
        initScript: () => {
            const md = navigator.mediaDevices;
            // Init scripts also run in documents without media devices (e.g. about:blank).
            if (!md) return;
            const getUserMedia = md.getUserMedia.bind(md);
            md.getUserMedia = (constraints) =>
                constraints?.audio
                    ? Promise.reject(new DOMException('Permission denied', 'NotAllowedError'))
                    : getUserMedia(constraints);
        },
    });
    await expect(page.locator('#preview-mic')).toHaveAttribute('aria-pressed', 'false');
    await expect.poll(() => isPlaying(page.locator('#preview-video'))).toBe(true);
    await expect(page.locator('#preview-cam')).toHaveAttribute('aria-pressed', 'true');
});

test('a virtual background picked in Settings is applied to the camera and remembered', async ({ browser }) => {
    const page = await openLobby(browser, OPEN_URL);
    const previewTrackId = () =>
        page
            .locator('#preview-video')
            .evaluate((v: HTMLVideoElement) =>
                v.srcObject instanceof MediaStream ? v.srcObject.getVideoTracks()[0]?.id || null : null,
            );
    await expect.poll(previewTrackId).toBeTruthy();
    const cameraTrackId = await previewTrackId();

    await page.click('#preview-settings');
    const beach = page.locator('.bg-option[data-background="beach"]');
    await beach.click();
    await expect(beach).toHaveAttribute('aria-checked', 'true');
    // The effect's processed track replaces the raw camera in the preview.
    await expect.poll(previewTrackId).not.toBe(cameraTrackId);
    // Chrome pauses muted videos scrolled out of view, as clicking a lower background can do.
    await page.locator('#settings-video').scrollIntoViewIfNeeded();
    await expect.poll(() => isPlaying(page.locator('#settings-video'))).toBe(true);

    await page.reload();
    await page.click('#preview-settings');
    await expect(beach).toHaveAttribute('aria-checked', 'true');
});

test('an uploaded background is applied, kept across reloads and can be deleted', async ({ browser }) => {
    const page = await openLobby(browser, OPEN_URL);
    await page.click('#preview-settings');
    const png = await page.evaluate(async () => {
        const canvas = Object.assign(document.createElement('canvas'), { width: 64, height: 48 });
        canvas.getContext('2d')!.fillRect(0, 0, 64, 48);
        const blob = await new Promise<Blob | null>((r) => canvas.toBlob(r, 'image/png'));
        if (!blob) throw new Error('the canvas has no PNG');
        return [...new Uint8Array(await blob.arrayBuffer())];
    });
    await page.setInputFiles('#background-upload', {
        name: 'my-room.png',
        mimeType: 'image/png',
        buffer: Buffer.from(png),
    });

    const custom = page.locator('.bg-item .bg-option');
    await expect(custom).toHaveCount(1);
    await expect(custom).toHaveAttribute('aria-checked', 'true');
    await expect(custom).toHaveAttribute('aria-label', 'my-room');

    await page.reload();
    await page.click('#preview-settings');
    await expect(custom).toHaveAttribute('aria-checked', 'true');

    await page.click('.bg-delete');
    await page.click('#confirm-ok');
    await expect(custom).toHaveCount(0);
    await expect(page.locator('.bg-option[data-background="none"]')).toHaveAttribute('aria-checked', 'true');
});

test('host and guest meet, chat, and settings opens as a side panel', async ({ browser }) => {
    const room = uniqueRoom('meet');
    const host = await openLobby(browser, OPEN_URL);
    await joinRoom(host, { name: 'Host', room });
    await expect(host.locator('#host-badge')).toBeVisible();
    // While alone, the host gets a "meeting ready" card with the invite link; it goes away once someone joins.
    await expect(host.locator('#share-card')).toBeVisible();
    await expect(host.locator('#share-card-url')).toContainText(`?room=${room}`);
    // The QR code lets the host scan the link and join from their phone.
    await expect(host.locator('#share-card-qr')).toBeHidden();
    await host.click('#share-card-qr-toggle');
    await expect(host.locator('#share-card-qr')).toBeVisible();
    await expect(host.locator('#share-card-qr-toggle')).toHaveAttribute('aria-expanded', 'true');
    await expect(host.locator('#share-card-qr-img')).toHaveAttribute('src', /^data:image\/svg\+xml,/);
    await expect
        .poll(() => host.locator('#share-card-qr-img').evaluate((img: HTMLImageElement) => img.naturalWidth))
        .toBeGreaterThan(0);

    const guest = await openLobby(browser, OPEN_URL, { room });
    await joinRoom(guest, { name: 'Guest' });
    await expect(guest.locator('#host-badge')).toBeHidden();
    await expect(host.locator('#grid .tile')).toHaveCount(2);
    await expect(guest.locator('#grid .tile')).toHaveCount(2);
    await expect(host.locator('#share-card')).toBeHidden();
    await expect(guest.locator('#share-card')).toBeHidden();

    await guest.click('#btn-chat');
    await guest.fill('#chat-input', 'hello from the guest');
    await guest.press('#chat-input', 'Enter');
    await host.click('#btn-chat');
    await expect(host.locator('#chat-messages')).toContainText('hello from the guest');

    // Settings replaces the chat panel and reuses the published camera for its preview.
    await host.click('#btn-more');
    await host.click('#btn-settings');
    await expect(host.locator('#settings-panel')).toBeVisible();
    await expect(host.locator('#chat-panel')).toBeHidden();
    await expect.poll(() => isPlaying(host.locator('#settings-video'))).toBe(true);
    await host.click('#btn-people');
    await expect(host.locator('#settings-panel')).toBeHidden();
    await expect(host.locator('#people-list .person')).toHaveCount(2);

    // Real-time search, case- and accent-insensitive; Esc clears it.
    const visibleRows = host.locator('#people-list .person:visible');
    await host.fill('#people-search', 'GUÉ');
    await expect(visibleRows).toHaveCount(1);
    await expect(visibleRows).toContainText('Guest');
    await host.fill('#people-search', 'nobody');
    await expect(visibleRows).toHaveCount(0);
    await expect(host.locator('#people-empty')).toContainText('No participants match "nobody"');
    await host.press('#people-search', 'Escape');
    await expect(visibleRows).toHaveCount(2);
    await expect(host.locator('#people-panel')).toBeVisible();

    // A second "guest" can't join under the same name.
    const twin = await openLobby(browser, OPEN_URL, { room });
    await twin.fill('#name-input', 'guest');
    await twin.click('#join-btn');
    await expect(twin.locator('#join-error')).toContainText('already in this meeting');
    await expect(twin.locator('#name-input')).toBeFocused();
});

// Opened mailto: links are recorded instead of followed (they need an email app).
const recordMailto = () => {
    window.__opened = [];
    const click = HTMLAnchorElement.prototype.click;
    HTMLAnchorElement.prototype.click = function () {
        if (this.href.startsWith('mailto:')) return window.__opened.push(this.href);
        return click.call(this);
    };
};

test('the meeting ready card opens Invite people to add the meeting to a calendar and email it', async ({
    browser,
}) => {
    const room = uniqueRoom('cal');
    const host = await openLobby(browser, OPEN_URL, { initScript: recordMailto });
    await host.context().grantPermissions(['clipboard-read', 'clipboard-write']);
    await joinRoom(host, { name: 'Host', room });
    await expect(host.locator('#share-card')).toBeVisible();
    await host.click('#share-card-calendar');
    const dialog = host.locator('#invite-dialog');
    await expect(dialog).toBeVisible();
    await expect(host.locator('#invite-copy')).toBeFocused();
    await expect(host.locator('#invite-url')).toContainText(`?room=${room}`);
    await expect(host.locator('#invite-cal-title')).toHaveValue(`Meeting: ${room}`);
    // Without host sign-in, a meeting later on comes with a reminder that the first person in becomes host.
    await expect(host.locator('#invite-host-note')).toBeHidden();

    await host.fill('#invite-cal-title', 'Weekly sync');
    await host.fill('#invite-cal-date', '2030-06-14');
    await host.fill('#invite-cal-time', '09:30');
    await host.selectOption('#invite-cal-duration', '90');
    await host.selectOption('#invite-cal-tz', 'America/New_York');
    await expect(host.locator('#invite-cal-when')).toContainText('Friday, June 14, 2030');
    await expect(host.locator('#invite-cal-when')).toContainText('America/New York (GMT-04:00)');
    await expect(host.locator('#invite-host-note')).toBeVisible();

    const google = new URL((await host.locator('#invite-cal-google').getAttribute('href')) ?? '');
    expect(google.searchParams.get('dates')).toBe('20300614T133000Z/20300614T150000Z');
    expect(google.searchParams.get('text')).toBe('Weekly sync');
    expect(google.searchParams.get('ctz')).toBe('America/New_York');
    expect(google.searchParams.get('location')).toBe(`${OPEN_URL}/?room=${room}`);
    const outlook = new URL((await host.locator('#invite-cal-outlook').getAttribute('href')) ?? '');
    expect(outlook.searchParams.get('startdt')).toBe('2030-06-14T13:30:00Z');
    expect(outlook.searchParams.get('enddt')).toBe('2030-06-14T15:00:00Z');

    const [download] = await Promise.all([host.waitForEvent('download'), host.click('#invite-cal-ics')]);
    expect(download.suggestedFilename()).toBe('weekly-sync.ics');
    const ics = (await fs.readFile(await download.path(), 'utf8')).replace(/\r\n /g, '');
    expect(ics).toContain('DTSTART:20300614T133000Z');
    expect(ics).toContain('DTEND:20300614T150000Z');
    expect(ics).toContain(`LOCATION:${OPEN_URL}/?room=${room}`);

    await host.click('#invite-cal-copy');
    const copied = await host.evaluate(() => navigator.clipboard.readText());
    expect(copied).toContain('Weekly sync');
    expect(copied).toContain(`${OPEN_URL}/?room=${room}`);

    await host.fill('#invite-email', 'ann@example.com, not-an-email');
    await host.click('#invite-email-send');
    await expect(host.locator('#invite-email-error')).toContainText('not-an-email');
    await expect(host.locator('#invite-email')).toHaveAttribute('aria-invalid', 'true');
    await host.fill('#invite-email', 'ann@example.com; bob@example.org');
    await host.press('#invite-email', 'Enter');
    await expect(host.locator('#invite-email-error')).toBeHidden();
    const [mailto] = await host.evaluate(() => window.__opened);
    expect(mailto).toMatch(/^mailto:ann@example\.com,bob@example\.org\?subject=Invitation%3A%20Weekly%20sync/);
    expect(decodeURIComponent(mailto)).toContain(`${OPEN_URL}/?room=${room}`);

    // An incomplete date can't make an event.
    await host.fill('#invite-cal-date', '');
    await expect(host.locator('#invite-cal-when')).toHaveText('Choose a valid date and start time');
    await expect(host.locator('#invite-cal-google')).toHaveAttribute('aria-disabled', 'true');

    // Escape closes the dialog and focus goes back to the card; what was entered is kept for this room.
    await host.keyboard.press('Escape');
    await expect(dialog).toBeHidden();
    await expect(host.locator('#share-card-calendar')).toBeFocused();
    await host.click('#share-card-calendar');
    await expect(host.locator('#invite-cal-title')).toHaveValue('Weekly sync');
});

test('everyone can open Invite people from the bar once the meeting ready card is gone', async ({ browser }) => {
    const room = uniqueRoom('inv');
    const host = await openLobby(browser, OPEN_URL);
    await joinRoom(host, { name: 'Host', room });
    const guest = await openLobby(browser, OPEN_URL, { room });
    await joinRoom(guest, { name: 'Guest' });
    await expect(host.locator('#share-card')).toBeHidden();

    await guest.click('#btn-invite');
    await expect(guest.locator('#invite-dialog')).toBeVisible();
    await expect(guest.locator('#invite-url')).toContainText(`?room=${room}`);
    await expect(guest.locator('#invite-cal-title')).toHaveValue(`Meeting: ${room}`);
    await guest.click('#invite-qr-toggle');
    await expect(guest.locator('#invite-qr-img')).toHaveAttribute('src', /^data:image\/svg\+xml,/);
    await guest.click('#invite-close');
    await expect(guest.locator('#invite-dialog')).toBeHidden();
    await expect(guest.locator('#btn-invite')).toBeFocused();
});

test('the lobby folds the security options away until needed, and shows the microphone hears you', async ({
    browser,
}) => {
    const page = await openLobby(browser, OPEN_URL);
    const micLevel = () =>
        page
            .locator('#preview-mic')
            .evaluate((el) => Number(getComputedStyle(el).getPropertyValue('--mic-level') || 0));
    await expect(page.locator('#password-input')).toBeHidden();
    await expect(page.locator('#lobby-security .icon-unlocked')).toBeVisible();
    // The fake microphone beeps every 500 ms. Polling faster than that: the default 1 s polls can keep landing
    // in the silence between beeps.
    await page.click('#name-input');
    await expect.poll(micLevel, { timeout: 10_000, intervals: [50] }).toBeGreaterThan(0);
    await page.click('#preview-mic');
    await expect.poll(micLevel).toBe(0);

    await page.click('#lobby-security summary');
    await page.fill('#password-input', 'secret-pass');
    await expect(page.locator('#lobby-security .icon-locked')).toBeVisible();
    await page.fill('#password-input', '');
    await expect(page.locator('#lobby-security .icon-unlocked')).toBeVisible();
});

test('the lobby schedules a meeting for later without joining it', async ({ browser }) => {
    const room = uniqueRoom('later');
    const page = await openLobby(browser, OPEN_URL);
    await page.fill('#room-input', 'not a room!');
    await page.click('#schedule-open');
    await expect(page.locator('#join-error')).toBeVisible();
    await expect(page.locator('#invite-dialog')).toBeHidden();

    await page.fill('#room-input', room);
    await page.click('#lobby-security summary');
    await page.fill('#password-input', 'secret-pass');
    await page.click('#schedule-open');
    await expect(page.locator('#invite-dialog')).toBeVisible();
    await expect(page.locator('#join-error')).toBeHidden();
    await expect(page.locator('#invite-url')).toContainText(`?room=${room}`);
    await expect(page.locator('#invite-locked')).toBeVisible();
    await page.fill('#invite-cal-date', '2030-06-14');
    await expect(page.locator('#invite-host-note')).toBeVisible();
    await page.click('#invite-close');
    await expect(page.locator('#lobby')).toBeVisible();
    await expect(page.locator('#schedule-open')).toBeFocused();
});

test('with host sign-in, scheduling for later needs no "first to join is host" reminder', async ({ browser }) => {
    const page = await openLobby(browser, AUTH_URL);
    await page.fill('#auth-gate-username', HOST_USER.username);
    await page.fill('#auth-gate-password', HOST_USER.password);
    await page.click('#auth-gate-submit');
    await expect(page.locator('#lobby')).toBeVisible();
    await page.fill('#room-input', uniqueRoom('auth'));
    await page.click('#schedule-open');
    await page.fill('#invite-cal-date', '2030-06-14');
    await expect(page.locator('#invite-cal-when')).toContainText('2030');
    await expect(page.locator('#invite-host-note')).toBeHidden();
});

test('Invite people fits on a phone', async ({ browser }) => {
    const host = await openLobby(browser, OPEN_URL, { viewport: { width: 375, height: 667 }, mobile: true });
    await joinRoom(host, { name: 'Host', room: uniqueRoom('calm') });
    await host.click('#share-card-calendar');
    const dialog = host.locator('#invite-dialog');
    const box = await boxOf(dialog);
    expect(box.x).toBeGreaterThanOrEqual(0);
    expect(box.x + box.width).toBeLessThanOrEqual(375);
    expect(box.y + box.height).toBeLessThanOrEqual(667);
    expect(await dialog.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true);
    await host.locator('#invite-cal-copy').scrollIntoViewIfNeeded();
    await expect(host.locator('#invite-cal-copy')).toBeInViewport();
});

test('the host joining again from another tab under the same name is refused', async ({ browser }) => {
    const room = uniqueRoom('tabs');
    const first = await openLobby(browser, OPEN_URL);
    await joinRoom(first, { name: 'Host', room });
    await first.click('#share-card-close');
    await expect(first.locator('#share-card')).toBeHidden();

    // Same browser profile, so the second tab holds the same host key.
    const second = await first.context().newPage();
    await second.goto(`${OPEN_URL}/?room=${room}`);
    await second.fill('#name-input', 'host');
    await second.click('#join-btn');
    await expect(second.locator('#join-error')).toContainText('already in this meeting');
    await expect(second.locator('#name-input')).toBeFocused();

    // The first session is untouched.
    await expect(first.locator('#host-badge')).toBeVisible();
    await first.click('#btn-people');
    await expect(first.locator('#people-list .person')).toHaveCount(1);
});

test('two people joining at once under the same name: only one gets in', async ({ browser }) => {
    const room = uniqueRoom('same-name');
    const host = await openLobby(browser, OPEN_URL);
    await joinRoom(host, { name: 'Host', room });

    const guests = await Promise.all([openLobby(browser, OPEN_URL, { room }), openLobby(browser, OPEN_URL, { room })]);
    for (const guest of guests) await guest.fill('#name-input', 'Guest');
    await Promise.all(guests.map((guest) => guest.click('#join-btn')));

    const joined = guests.map((guest) => guest.locator('#room'));
    await expect
        .poll(async () => (await Promise.all(joined.map((room) => room.isVisible()))).filter(Boolean).length)
        .toBe(1);
    const refused = (await joined[0].isVisible()) ? guests[1] : guests[0];
    await expect(refused.locator('#join-error')).toContainText('already in this meeting');
    await host.click('#btn-people');
    await expect(host.locator('#people-list .person')).toHaveCount(2);
});

test('the host keeps their name and role after refreshing the tab', async ({ browser }) => {
    const room = uniqueRoom('refresh');
    const page = await openLobby(browser, OPEN_URL);
    await joinRoom(page, { name: 'Host', room });

    await page.reload();
    await joinRoom(page, { name: 'Host' });
    await expect(page.locator('#host-badge')).toBeVisible();
    await page.click('#btn-people');
    await expect(page.locator('#people-list .person')).toHaveCount(1);
});

test('a guest raises a hand, the host sees it first in People and lowers it', async ({ browser }) => {
    const room = uniqueRoom('hand');
    const host = await openLobby(browser, OPEN_URL);
    await joinRoom(host, { name: 'Host', room });
    const guest = await openLobby(browser, OPEN_URL, { room });
    await joinRoom(guest, { name: 'Guest' });
    await expect(host.locator('#grid .tile')).toHaveCount(2);
    const guestHandBtn = guest.locator('#btn-hand');

    await guestHandBtn.click();
    await expect(guestHandBtn).toHaveAttribute('aria-pressed', 'true');
    await expect(guest.locator('#hand-label')).toHaveText('Lower hand');
    await expect(host.locator('#toasts')).toContainText('Guest raised their hand');
    await expect(host.locator('#people-hands')).toHaveText('1');
    await expect(host.locator('#grid .tile:not(.local) .hand-tag')).toBeVisible();

    // Raised hands go to the top of the list, and the host can lower them from there.
    await host.click('#btn-people');
    const firstRow = host.locator('#people-list .person').first();
    await expect(firstRow).toContainText('Guest');
    await firstRow.locator('.hand-tag').click();
    await expect(guest.locator('#toasts')).toContainText('The host lowered your hand');
    await expect(guestHandBtn).toHaveAttribute('aria-pressed', 'false');
    await expect(host.locator('#people-hands')).toBeHidden();
    await expect(host.locator('#grid .hand-tag:visible')).toHaveCount(0);
    await expect(firstRow).toContainText('Host');

    // Raised with the keyboard shortcut; unmuting to speak lowers it.
    await guest.click('#btn-mic');
    await expect(guest.locator('#btn-mic')).toHaveAttribute('aria-pressed', 'false');
    await guest.keyboard.press('Control+Alt+KeyH');
    await expect(guestHandBtn).toHaveAttribute('aria-pressed', 'true');
    await expect(host.locator('#people-hands')).toHaveText('1');
    await guest.click('#btn-mic');
    await expect(guestHandBtn).toHaveAttribute('aria-pressed', 'false');
    await expect(host.locator('#people-hands')).toBeHidden();
});

test('a host leaving can end the meeting for everyone', async ({ browser }) => {
    const room = uniqueRoom('end');
    const host = await openLobby(browser, OPEN_URL);
    await joinRoom(host, { name: 'Host', room });
    const guest = await openLobby(browser, OPEN_URL, { room });
    await joinRoom(guest, { name: 'Guest' });
    await expect(host.locator('#grid .tile')).toHaveCount(2);

    // Guests leave right away; the host is asked first, and can change their mind.
    await host.click('#btn-leave');
    await expect(host.locator('#confirm-dialog')).toBeVisible();
    await host.click('#confirm-cancel');
    await expect(host.locator('#room')).toBeVisible();

    await host.click('#btn-leave');
    await host.click('#confirm-ok');
    await expect(host.locator('#lobby')).toBeVisible();
    await expect(host.locator('#toasts')).toContainText('You ended the meeting for everyone');
    await expect(guest.locator('#lobby')).toBeVisible();
    await expect(guest.locator('#toasts')).toContainText('The meeting has ended');
});

test('the host can remove everyone at once after confirming', async ({ browser }) => {
    const room = uniqueRoom('kick-all');
    const host = await openLobby(browser, OPEN_URL);
    await joinRoom(host, { name: 'Host', room });
    const a = await openLobby(browser, OPEN_URL, { room });
    await joinRoom(a, { name: 'Guest A' });
    const b = await openLobby(browser, OPEN_URL, { room });
    await joinRoom(b, { name: 'Guest B' });
    await expect(host.locator('#grid .tile')).toHaveCount(3);

    await host.click('#btn-people');
    await host.click('#btn-people-more');
    await expect(host.locator('#people-more-menu')).toBeVisible();
    await host.keyboard.press('Escape');
    await expect(host.locator('#people-more-menu')).toBeHidden();
    await expect(host.locator('#people-panel')).toBeVisible();

    await host.click('#btn-people-more');
    await host.click('#btn-kick-all');
    await expect(host.locator('#people-more-menu')).toBeHidden();
    await expect(host.locator('#confirm-dialog')).toContainText('2 participants will be removed');
    await host.click('#confirm-cancel');
    await expect(host.locator('#grid .tile')).toHaveCount(3);

    await host.click('#btn-people-more');
    await host.click('#btn-kick-all');
    await host.click('#confirm-ok');
    await expect(host.locator('#toasts')).toContainText('Removed 2 participants');
    await expect(host.locator('#grid .tile')).toHaveCount(1);
    for (const guest of [a, b]) {
        await expect(guest.locator('#lobby')).toBeVisible();
        await expect(guest.locator('#toasts')).toContainText('You were removed from the meeting');
    }
});
