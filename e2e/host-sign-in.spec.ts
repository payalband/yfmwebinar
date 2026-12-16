// SPDX-License-Identifier: AGPL-3.0-only
import { expect, test } from '@playwright/test';
import { AUTH_URL, closeContexts, fillJoin, joinRoom, openLobby, signIn, uniqueRoom } from './helpers.ts';

test.afterEach(closeContexts);

test('guests wait until a signed-in host is in the meeting', async ({ browser }) => {
    const room = uniqueRoom('auth');

    const guest = await openLobby(browser, AUTH_URL, { room });
    await expect(guest.locator('#host-auth')).toContainText('Only hosts can start new meetings');
    await fillJoin(guest, { name: 'Guest' });
    await expect(guest.locator('#join-wait')).toBeVisible();
    await expect(guest.locator('#join-btn')).toHaveText('Cancel');

    await test.step('wrong password is rejected', async () => {
        const host = await openLobby(browser, AUTH_URL);
        await host.click('#host-auth-btn');
        await host.fill('#login-username', 'e2e-host');
        await host.fill('#login-password', 'wrong-password');
        await host.click('#login-submit');
        await expect(host.locator('#login-error')).toHaveText('Invalid username or password.');
        await host.context().close();
    });

    const host = await openLobby(browser, AUTH_URL, { room });
    await signIn(host);
    await joinRoom(host, { name: 'Host' });
    await expect(host.locator('#host-badge')).toBeVisible();

    // The waiting guest joins automatically, as a guest.
    await expect(guest.locator('#room')).toBeVisible();
    await expect(guest.locator('#host-badge')).toBeHidden();
    await expect(host.locator('#grid .tile')).toHaveCount(2);

    // Once the host leaves, new guests wait again even though a guest is still inside.
    await host.click('#btn-leave');
    await expect(host.locator('#confirm-dialog')).toBeVisible();
    await host.click('#confirm-alt');
    await expect(host.locator('#lobby')).toBeVisible();
    const late = await openLobby(browser, AUTH_URL, { room });
    await fillJoin(late, { name: 'Late' });
    await expect(late.locator('#join-wait')).toBeVisible();
    await late.click('#join-btn');
    await expect(late.locator('#join-wait')).toBeHidden();
    await expect(late.locator('#join-btn')).toHaveText('Join meeting');
});

test('signing out removes the ability to start meetings', async ({ browser }) => {
    const page = await openLobby(browser, AUTH_URL);
    await signIn(page);
    await page.click('#host-auth-btn');
    await expect(page.locator('#host-auth')).toContainText('Only hosts can start new meetings');

    await fillJoin(page, { name: 'Ex-host', room: uniqueRoom('signed-out') });
    await expect(page.locator('#join-wait')).toBeVisible();
});
