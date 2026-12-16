// SPDX-License-Identifier: AGPL-3.0-only
import { expect, test } from '@playwright/test';
import type { Locator, Page } from '@playwright/test';
import { OPEN_URL, closeContexts, joinRoom, openLobby, uniqueRoom } from './helpers.ts';

test.afterEach(closeContexts);

// The People panel row of the person named `name` (tags like "Co-host" would also match a plain text filter).
const personRow = (page: Page, name: string): Locator =>
    page.locator('#people-list .person', { has: page.locator('.person-label', { hasText: new RegExp(`^${name}$`) }) });

test('the host makes a guest co-host, then hands the host role over', async ({ browser }) => {
    const room = uniqueRoom('roles');
    const host = await openLobby(browser, OPEN_URL);
    await joinRoom(host, { name: 'Host', room });
    const guest = await openLobby(browser, OPEN_URL, { room });
    await joinRoom(guest, { name: 'Guest' });
    await expect(guest.locator('#host-badge')).toBeHidden();

    await host.click('#btn-people');
    const guestRow = personRow(host, 'Guest');
    await guestRow.locator('.person-more').click();
    await expect(host.locator('#person-menu [data-action="cohost"]')).toHaveText('Make co-host');
    await expect(host.locator('#person-menu [data-action="remove"]')).toBeVisible();
    await host.click('#person-menu [data-action="cohost"]');

    await expect(guest.locator('#host-badge')).toHaveText('Co-host');
    await expect(guestRow.locator('.host-tag')).toHaveText('Co-host');
    await expect(guest.locator('#btn-lock')).toBeVisible();

    // A co-host moderates, but can't remove the host or change roles.
    await guest.click('#btn-people');
    await expect(guest.locator('#btn-mute-all')).toBeVisible();
    await expect(guest.locator('#btn-people-more')).toBeVisible();
    const hostRow = personRow(guest, 'Host');
    await expect(hostRow.locator('.host-tag')).toHaveText('Host');
    await hostRow.locator('.person-more').click();
    await expect(guest.locator('#person-menu [data-action="message"]')).toBeVisible();
    await expect(guest.locator('#person-menu [data-action="host"]')).toBeHidden();
    await expect(guest.locator('#person-menu [data-action="remove"]')).toBeHidden();
    await guest.keyboard.press('Escape');
    await expect(guest.locator('#person-menu')).toBeHidden();
    await expect(guest.locator('#people-panel')).toBeVisible();

    await guestRow.locator('.person-more').click();
    await host.click('#person-menu [data-action="host"]');
    await host.click('#confirm-ok');
    await expect(guest.locator('#host-badge')).toHaveText('Host');
    await expect(host.locator('#host-badge')).toBeHidden();
    await expect(host.locator('#btn-lock')).toBeHidden();
    await expect(guestRow.locator('.host-tag')).toHaveText('Host');

    // The new host keeps the role after a refresh.
    await expect
        .poll(() => guest.evaluate((name) => localStorage.getItem(`mirotalk-lk:host:${name}`), room))
        .toBeTruthy();
    await guest.reload();
    await joinRoom(guest, { name: 'Guest' });
    await expect(guest.locator('#host-badge')).toHaveText('Host');
});
