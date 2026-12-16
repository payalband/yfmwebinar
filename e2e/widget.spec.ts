// SPDX-License-Identifier: AGPL-3.0-only
import { expect, test } from '@playwright/test';
import { OPEN_URL, WIDGET_ROOM, closeContexts, joinRoom, openLobby, uniqueRoom } from './helpers.ts';
import type { Page } from '@playwright/test';

test.afterEach(closeContexts);

// Shows a site's page at `url` with the support widget on it, its settings as data-* attributes.
async function openSite(page: Page, url: string, attributes: string) {
    const html =
        `<!doctype html><html><head><script src="${OPEN_URL}/widget.js"></script></head>` +
        `<body><h1>Shop</h1><div data-mirotalk-auto ${attributes}></div></body></html>`;
    await page.route(url, (route) => route.fulfill({ contentType: 'text/html', body: html }));
    await page.goto(url);
}

test('the support widget shows when the team is online and starts a video call in the page', async ({ browser }) => {
    const visitor = await openLobby(browser, OPEN_URL, { site: true });
    await openSite(
        visitor,
        `${OPEN_URL}/shop.html`,
        `data-room="${WIDGET_ROOM}" data-name="Visitor" data-check-online="true"`,
    );
    const videoCall = visitor.getByRole('button', { name: 'Video call' });
    await expect(visitor.getByText('We are offline')).toBeVisible();
    await expect(videoCall).toBeDisabled();

    const agent = await openLobby(browser, OPEN_URL, { room: WIDGET_ROOM });
    await joinRoom(agent, { name: 'Agent' });
    await visitor.reload();
    await expect(visitor.getByText('We are online')).toBeVisible();

    // The same site may show the meeting in an iframe: the call joins right away, camera on.
    await videoCall.click();
    const meeting = visitor.frameLocator('iframe');
    await expect(meeting.locator('#room')).toBeVisible();
    await expect(meeting.locator('#btn-cam')).toHaveAttribute('aria-pressed', 'true');
    await agent.click('#btn-people');
    await expect(agent.locator('#people-list .person')).toHaveCount(2);
    await expect(agent.locator('#people-list')).toContainText('Visitor');

    await visitor.getByRole('button', { name: 'End call' }).click();
    await expect(visitor.locator('iframe')).toHaveCount(0);
    await expect(videoCall).toBeVisible();
    await expect(agent.locator('#people-list .person')).toHaveCount(1);
});

test("on a site that may not embed the app, the widget opens the lobby in a new tab, and doesn't join by itself", async ({
    browser,
}) => {
    const room = uniqueRoom('widget');
    const visitor = await openLobby(browser, OPEN_URL, { site: true });
    // Another origin, not in EMBED_ALLOWED_ORIGINS.
    await openSite(visitor, 'http://127.0.0.1:3100/shop.html', `data-room="${room}" data-name="Visitor"`);

    const [tab] = await Promise.all([
        visitor.context().waitForEvent('page'),
        visitor.getByRole('button', { name: 'Audio call' }).click(),
    ]);
    await expect(tab.locator('#lobby')).toBeVisible();
    await expect(tab.locator('#room-input')).toHaveValue(room);
    await expect(tab.locator('#name-input')).toHaveValue('Visitor');
    await expect(tab.locator('#preview-cam')).toHaveAttribute('aria-pressed', 'false');
    await expect(tab.locator('#preview-mic')).toHaveAttribute('aria-pressed', 'true');
    await expect(tab.locator('#room')).toBeHidden();
    await expect(visitor.locator('iframe')).toHaveCount(0);
});
