// SPDX-License-Identifier: AGPL-3.0-only
import { expect, test } from '@playwright/test';
import type { Locator, Page } from '@playwright/test';
import { OPEN_URL, closeContexts, joinRoom, openLobby, uniqueRoom } from './helpers.ts';

test.afterEach(closeContexts);

const personRow = (page: Page, name: string): Locator =>
    page.locator('#people-list .person', { has: page.locator('.person-label', { hasText: new RegExp(`^${name}$`) }) });
const tileOf = (page: Page, name: string): Locator =>
    page.locator('#stage .tile', { has: page.locator('.tile-name', { hasText: name }) });

async function personAction(page: Page, name: string, action: string): Promise<void> {
    await personRow(page, name).locator('.person-more').click();
    await page.click(`#person-menu [data-action="${action}"]`);
}

test('webinar attendees watch, raise a hand and are brought on stage', async ({ browser }) => {
    const room = uniqueRoom('webinar');
    const host = await openLobby(browser, OPEN_URL);
    await joinRoom(host, { name: 'Host', room });

    await host.click('#btn-lock');
    await host.locator('#webinar-toggle').check();
    await expect(host.locator('#room-webinar')).toBeVisible();
    await host.click('#lock-close');

    // The attendee has no media buttons and no tile, but sees the host and can raise a hand.
    const guest = await openLobby(browser, OPEN_URL, { room });
    await joinRoom(guest, { name: 'Guest' });
    await expect(guest.locator('#room-webinar')).toBeVisible();
    await expect(guest.locator('#btn-mic')).toBeHidden();
    await expect(guest.locator('#btn-cam')).toBeHidden();
    await expect(guest.locator('#btn-screen')).toBeHidden();
    await expect(tileOf(guest, 'Host')).toHaveClass(/has-video/);
    await expect(guest.locator('#stage .tile')).toHaveCount(1);
    await guest.click('#btn-hand');

    await host.click('#btn-people');
    const guestRow = personRow(host, 'Guest');
    await expect(guestRow.locator('.attendee-tag')).toBeVisible();
    await expect(guestRow.locator('.hand-tag')).toBeVisible();
    await expect(host.locator('#stage .tile')).toHaveCount(1);
    // Attendees coming and going aren't announced.
    await expect(host.locator('#toasts')).not.toContainText('Guest joined');

    await guestRow.locator('.person-more').click();
    await expect(host.locator('#person-menu [data-action="stage"]')).toHaveText('Invite to stage');
    await expect(host.locator('#person-menu [data-action="spotlight"]')).toBeHidden();
    await host.click('#person-menu [data-action="stage"]');

    // On stage: the hand goes down and the guest can turn on their camera.
    await expect(guest.locator('#btn-mic')).toBeVisible();
    await expect(guestRow.locator('.attendee-tag')).toBeHidden();
    await expect(guestRow.locator('.hand-tag')).toBeHidden();
    await guest.click('#btn-cam');
    await expect(tileOf(host, 'Guest')).toHaveClass(/has-video/);

    // Back in the audience, their camera is stopped: brought on stage again, it's off.
    await personAction(host, 'Guest', 'stage');
    await expect(guest.locator('#btn-cam')).toBeHidden();
    await expect(tileOf(host, 'Guest')).toHaveCount(0);
    await expect(guestRow.locator('.attendee-tag')).toBeVisible();

    // Turning webinar mode off brings everyone on stage.
    await host.click('#btn-lock');
    await host.locator('#webinar-toggle').uncheck();
    await expect(guest.locator('#room-webinar')).toBeHidden();
    await expect(guest.locator('#btn-cam')).toBeVisible();
    await expect(tileOf(host, 'Guest')).toBeVisible();
    await expect(tileOf(host, 'Guest')).not.toHaveClass(/has-video/);
});
