// SPDX-License-Identifier: AGPL-3.0-only
import { expect, test } from '@playwright/test';
import { AUTH_URL, closeContexts, fillJoin, joinRoom, openLobby, signIn, uniqueRoom } from './helpers.ts';

test.afterEach(closeContexts);

test('guests wait until a signed-in host is in the meeting', async ({ browser }) => {
    const room = uniqueRoom('auth');

    const guest = await openLobby(browser, AUTH_URL, { room });
    await expect(guest.locator('#host-auth')).toContainText('Only hosts can start new meetings');
    await expect(guest.locator('#schedule-open')).toBeHidden();
    await expect(guest.locator('#random-room')).toBeHidden();
    await expect(guest.locator('#lobby-security')).toBeHidden();
    await expect(guest.locator('#room-input')).toHaveAttribute('readonly', '');
    await fillJoin(guest, { name: 'Guest' });
    await expect(guest.locator('#join-wait')).toBeVisible();
    await expect(guest.locator('#join-btn')).toHaveText('Cancel');

    await test.step('first page requires sign-in and rejects wrong credentials', async () => {
        const host = await openLobby(browser, AUTH_URL);
        await expect(host.locator('#auth-gate')).toBeVisible();
        await expect(host.locator('#lobby')).toBeHidden();
        await host.fill('#auth-gate-username', 'other-user');
        await host.fill('#auth-gate-password', 'wrong-password');
        await host.click('#auth-gate-submit');
        await expect(host.locator('#auth-gate-error')).toHaveText('Invalid username or password.');
        await expect(host.locator('#lobby')).toBeHidden();
        await host.context().close();
    });

    await test.step('valid host credentials on first page enter the lobby and sign-out returns to login', async () => {
        const host = await openLobby(browser, AUTH_URL);
        await expect(host.locator('#auth-gate')).toBeVisible();
        await host.fill('#auth-gate-username', 'e2e-host');
        await host.fill('#auth-gate-password', 'e2e-host-password');
        await host.click('#auth-gate-submit');
        await expect(host.locator('#auth-gate')).toBeHidden();
        await expect(host.locator('#lobby')).toBeVisible();
        await expect(host.locator('#host-auth')).toContainText('Signed in as e2e-host');

        await host.click('#host-auth-btn');
        await expect(host.locator('#auth-gate')).toBeVisible();
        await expect(host.locator('#lobby')).toBeHidden();
        await host.context().close();
    });

    const host = await openLobby(browser, AUTH_URL, { room });
    await signIn(host);
    await expect(host.locator('#schedule-open')).toBeVisible();
    await expect(host.locator('#random-room')).toBeVisible();
    await expect(host.locator('#lobby-security')).toBeVisible();
    await expect(host.locator('#room-input')).not.toHaveAttribute('readonly', '');
    await joinRoom(host, { name: 'Host' });
    await expect(host.locator('#host-badge')).toBeVisible();
    await expect(host.locator('#btn-invite')).toBeVisible();

    // The waiting guest joins automatically, as a guest.
    await expect(guest.locator('#room')).toBeVisible();
    await expect(guest.locator('#host-badge')).toBeHidden();
    await expect(guest.locator('#btn-invite')).toBeHidden();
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

test('signing out on an invite link removes the ability to start meetings', async ({ browser }) => {
    const page = await openLobby(browser, AUTH_URL, { room: uniqueRoom('signed-out') });
    await signIn(page);
    await page.click('#host-auth-btn');
    await expect(page.locator('#host-auth')).toContainText('Only hosts can start new meetings');

    await fillJoin(page, { name: 'Ex-host' });
    await expect(page.locator('#join-wait')).toBeVisible();
});
