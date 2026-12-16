// SPDX-License-Identifier: AGPL-3.0-only
import { expect, test } from '@playwright/test';
import { OPEN_URL, closeContexts, joinRoom, openLobby, uniqueRoom } from './helpers.ts';
import type { Page } from '@playwright/test';
import type { EmbedCommand, EmbedEvent } from '../shared/api.ts';

test.afterEach(closeContexts);

// Shows a site's page with the meeting in an iframe. The page lists each event the meeting posts to it: the event as
// JSON, its type in data-type.
async function openSite(page: Page, room: string) {
    const html =
        `<!doctype html><html><body>` +
        `<iframe src="${OPEN_URL}/?room=${room}&name=Site%20user" allow="camera; microphone" ` +
        `style="width: 1000px; height: 640px"></iframe><ol id="events"></ol>` +
        `<script>
            const frame = document.querySelector('iframe');
            addEventListener('message', (e) => {
                if (e.source !== frame.contentWindow) return;
                const item = document.createElement('li');
                item.dataset.type = e.data.type;
                item.textContent = JSON.stringify(e.data);
                document.getElementById('events').append(item);
            });
        </script></body></html>`;
    await page.route(`${OPEN_URL}/site.html`, (route) => route.fulfill({ contentType: 'text/html', body: html }));
    await page.goto(`${OPEN_URL}/site.html`);
}

const send = (page: Page, command: EmbedCommand) =>
    page.evaluate(
        ({ command, origin }) => document.querySelector('iframe')?.contentWindow?.postMessage(command, origin),
        { command, origin: OPEN_URL },
    );

const events = (page: Page, type: EmbedEvent['type']) => page.locator(`#events li[data-type="${type}"]`);

test('a site joins, mutes and leaves the meeting in its iframe, and hears who comes and goes', async ({ browser }) => {
    const room = uniqueRoom('embed');
    const site = await openLobby(browser, OPEN_URL, { site: true });
    await openSite(site, room);
    const meeting = site.frameLocator('iframe');
    await expect(events(site, 'mirotalk:ready')).toHaveCount(1);
    await expect(meeting.locator('#lobby')).toBeVisible();

    await send(site, { type: 'mirotalk:join' });
    await expect(meeting.locator('#room')).toBeVisible();
    await expect(events(site, 'mirotalk:joined')).toContainText(`"room":"${room}"`);
    await expect(events(site, 'mirotalk:joined')).toContainText('"name":"Site user"');
    await expect(events(site, 'mirotalk:media-changed').last()).toContainText('"microphone":true,"camera":true');

    await send(site, { type: 'mirotalk:set-microphone', on: false });
    await expect(meeting.locator('#btn-mic')).toHaveAttribute('aria-pressed', 'false');
    await expect(events(site, 'mirotalk:media-changed').last()).toContainText('"microphone":false,"camera":true');
    await send(site, { type: 'mirotalk:set-camera', on: false });
    await expect(meeting.locator('#btn-cam')).toHaveAttribute('aria-pressed', 'false');
    await expect(events(site, 'mirotalk:media-changed').last()).toContainText('"microphone":false,"camera":false');

    const guest = await openLobby(browser, OPEN_URL, { room });
    await joinRoom(guest, { name: 'Guest' });
    await expect(events(site, 'mirotalk:participant-joined')).toContainText('"name":"Guest"');
    await guest.click('#btn-leave');
    await expect(events(site, 'mirotalk:participant-left')).toContainText('"name":"Guest"');

    await send(site, { type: 'mirotalk:leave' });
    await expect(meeting.locator('#lobby')).toBeVisible();
    await expect(events(site, 'mirotalk:left')).toHaveCount(1);
});
