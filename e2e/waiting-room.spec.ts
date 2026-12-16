// SPDX-License-Identifier: AGPL-3.0-only
import { expect, test } from '@playwright/test';
import type { Page } from '@playwright/test';
import { OPEN_URL, closeContexts, fillJoin, joinRoom, openLobby, uniqueRoom } from './helpers.ts';

test.afterEach(closeContexts);

async function turnOnWaitingRoom(host: Page): Promise<void> {
    await host.click('#btn-lock');
    await host.click('#waiting-room-toggle');
    await expect(host.locator('#toasts')).toContainText('Waiting room on');
    await host.click('#lock-close');
    await expect(host.locator('#room-waiting')).toBeVisible();
}

test('with the waiting room on, the host lets guests in or turns them away', async ({ browser }) => {
    const room = uniqueRoom('waiting');
    const host = await openLobby(browser, OPEN_URL);
    await joinRoom(host, { name: 'Host', room });
    await turnOnWaitingRoom(host);

    // Admitted from the "wants to join" card.
    const ann = await openLobby(browser, OPEN_URL, { room });
    await fillJoin(ann, { name: 'Ann' });
    await expect(ann.locator('#join-wait')).toContainText('Asking to join');
    await expect(ann.locator('#join-btn')).toHaveText('Cancel');
    await expect(host.locator('#knock-card')).toContainText('Ann wants to join');
    await host.click('#knock-card-admit');
    await expect(ann.locator('#room')).toBeVisible();
    await expect(ann.locator('#room-waiting')).toBeVisible();
    await expect(host.locator('#knock-card')).toBeHidden();
    await expect(host.locator('#grid .tile')).toHaveCount(2);

    // Two people waiting: listed in People, one turned away there, the other admitted.
    const bob = await openLobby(browser, OPEN_URL, { room });
    await fillJoin(bob, { name: 'Bob' });
    const cy = await openLobby(browser, OPEN_URL, { room });
    await fillJoin(cy, { name: 'Cy' });
    await expect(host.locator('#knock-card')).toContainText('2 people want to join');
    await host.click('#knock-card-view');
    await expect(host.locator('#knock-card')).toBeHidden();
    await expect(host.locator('#waiting-list .waiting-person')).toHaveCount(2);
    await host.locator('.waiting-person', { hasText: 'Bob' }).locator('.waiting-deny').click();
    await expect(bob.locator('#join-error')).toHaveText("The host didn't let you in.");
    await expect(bob.locator('#join-btn')).toHaveText('Join meeting');
    await host.locator('.waiting-person', { hasText: 'Cy' }).locator('.waiting-admit').click();
    await expect(cy.locator('#room')).toBeVisible();
    await expect(host.locator('#waiting-section')).toBeHidden();

    // A guest who cancels disappears from the host's list.
    await fillJoin(bob, { name: 'Bob' });
    await expect(host.locator('#waiting-list .waiting-person')).toHaveCount(1);
    await bob.click('#join-btn');
    await expect(bob.locator('#join-wait')).toBeHidden();
    await expect(host.locator('#waiting-section')).toBeHidden();

    // Closing the tab withdraws the request too.
    const dan = await openLobby(browser, OPEN_URL, { room });
    await fillJoin(dan, { name: 'Dan' });
    await expect(dan.locator('#join-wait')).toContainText('Asking to join');
    await expect(host.locator('#waiting-list .waiting-person')).toHaveCount(1);
    await dan.close({ runBeforeUnload: true });
    await expect(host.locator('#waiting-section')).toBeHidden();

    // Turning the waiting room off lets everyone waiting in; later guests join directly.
    await fillJoin(bob, { name: 'Bob' });
    await expect(host.locator('#waiting-list .waiting-person')).toHaveCount(1);
    await host.click('#btn-lock');
    await host.click('#waiting-room-toggle');
    await expect(host.locator('#toasts')).toContainText('1 person waiting joined');
    await expect(bob.locator('#room')).toBeVisible();
    await expect(ann.locator('#room-waiting')).toBeHidden();
});

test('the waiting room stays on for the next meeting the host starts', async ({ browser }) => {
    const host = await openLobby(browser, OPEN_URL);
    await joinRoom(host, { name: 'Host', room: uniqueRoom('waiting-first') });
    await turnOnWaitingRoom(host);
    await host.click('#btn-leave');
    await expect(host.locator('#lobby')).toBeVisible();

    const room = uniqueRoom('waiting-next');
    await joinRoom(host, { name: 'Host', room });
    await expect(host.locator('#room-waiting')).toBeVisible();
    const guest = await openLobby(browser, OPEN_URL, { room });
    await fillJoin(guest, { name: 'Guest' });
    await expect(host.locator('#knock-card')).toContainText('Guest wants to join');
});
