// SPDX-License-Identifier: AGPL-3.0-only
import { expect, test } from '@playwright/test';
import { OPEN_URL, closeContexts, joinRoom, openLobby, uniqueRoom } from './helpers.ts';

test.afterEach(closeContexts);

test('dialogs take focus and give it back to what opened them, even from a menu that has closed', async ({
    browser,
}) => {
    // A small screen, so Room access sits in the More menu (which closes when an item is picked).
    const host = await openLobby(browser, OPEN_URL, {
        room: uniqueRoom('a11y-dialogs'),
        viewport: { width: 700, height: 800 },
    });

    await host.focus('#preview-settings');
    await host.keyboard.press('Enter');
    await expect(host.locator('#settings-dialog')).toBeVisible();
    await host.keyboard.press('Escape');
    await expect(host.locator('#settings-dialog')).toBeHidden();
    await expect(host.locator('#preview-settings')).toBeFocused();

    await joinRoom(host, { name: 'Host' });
    await host.focus('#btn-more');
    await host.keyboard.press('Enter');
    await host.focus('#btn-lock');
    await host.keyboard.press('Enter');
    await expect(host.locator('#lock-dialog')).toBeVisible();
    await expect(host.locator('#lock-input')).toBeFocused();
    await host.keyboard.press('Escape');
    await expect(host.locator('#lock-dialog')).toBeHidden();
    await expect(host.locator('#btn-lock')).toBeHidden();
    await expect(host.locator('#btn-more')).toBeFocused();
});

test('side panels take focus when they open and return it to their button when they close', async ({ browser }) => {
    const host = await openLobby(browser, OPEN_URL, { room: uniqueRoom('a11y-panels') });
    await joinRoom(host, { name: 'Host' });

    await host.click('#btn-chat');
    await expect(host.locator('#chat-input')).toBeFocused();
    await host.keyboard.press('Escape');
    await expect(host.locator('#chat-panel')).toBeHidden();
    await expect(host.locator('#btn-chat')).toBeFocused();

    await host.click('#btn-people');
    await expect(host.locator('#people-panel')).toBeFocused();
    await host.keyboard.press('Tab');
    await expect(host.locator('#people-close')).toBeFocused();
    await host.keyboard.press('Enter');
    await expect(host.locator('#people-panel')).toBeHidden();
    await expect(host.locator('#btn-people')).toBeFocused();

    // Settings opens from the More menu, which is closed by the time the panel closes.
    await host.click('#btn-more');
    await host.click('#btn-settings');
    await expect(host.locator('#settings-panel')).toBeFocused();
    await host.keyboard.press('Escape');
    await expect(host.locator('#settings-panel')).toBeHidden();
    await expect(host.locator('#btn-more')).toBeFocused();
});

test('the theme follows the system until switched, and the choice is remembered in the lobby and the meeting', async ({
    browser,
}) => {
    const page = await openLobby(browser, OPEN_URL, { room: uniqueRoom('a11y-theme'), colorScheme: 'dark' });
    const html = page.locator('html');
    await expect(html).toHaveAttribute('data-theme', 'dark');
    await expect(page.locator('#lobby-theme')).toHaveAccessibleName('Switch to light theme');

    await page.emulateMedia({ colorScheme: 'light' });
    await expect(html).toHaveAttribute('data-theme', 'light');
    await expect(page.locator('#lobby-theme')).toHaveAccessibleName('Switch to dark theme');
    await expect(page.locator('meta[name="theme-color"]')).toHaveAttribute('content', '#f3f4f7');

    // A picked theme wins over the system's, and is there again after a reload.
    await page.click('#lobby-theme');
    await expect(html).toHaveAttribute('data-theme', 'dark');
    await page.reload();
    await expect(html).toHaveAttribute('data-theme', 'dark');
    await expect(page.locator('body')).toHaveCSS('background-color', 'rgb(15, 17, 21)');

    await joinRoom(page, { name: 'Host' });
    await page.click('#room-theme');
    await expect(html).toHaveAttribute('data-theme', 'light');
    await expect(page.locator('body')).toHaveCSS('background-color', 'rgb(243, 244, 247)');
    await expect(page.locator('#room-theme')).toHaveAccessibleName('Switch to dark theme');
    await expect(page.locator('#room-theme')).toBeFocused();
});

test('screen readers get names for tiles, connection quality and unread counts', async ({ browser }) => {
    const room = uniqueRoom('a11y-labels');
    const host = await openLobby(browser, OPEN_URL, { room });
    await joinRoom(host, { name: 'Host' });
    const guest = await openLobby(browser, OPEN_URL, { room });
    await joinRoom(guest, { name: 'Guest' });

    await expect(host.getByRole('group', { name: 'Guest', exact: true })).toBeVisible();
    await expect(host.getByRole('group', { name: 'Host (You)' })).toBeVisible();
    await expect(host.locator('.tile:not(.local) .quality')).toHaveAttribute(
        'aria-label',
        /^Connection (quality: (excellent|good|poor|unknown)|lost)$/,
    );

    // The badge is hidden from screen readers; the Chat button's name carries the count.
    await guest.click('#btn-chat');
    await guest.fill('#chat-input', 'Hello');
    await guest.keyboard.press('Enter');
    await expect(host.locator('#chat-badge')).toHaveText('1');
    await expect(host.locator('#btn-chat')).toHaveAccessibleName('Chat (1 unread message)');
    await host.click('#btn-chat');
    await expect(host.locator('#btn-chat')).toHaveAccessibleName('Chat');

    // An action picked from a row's menu returns focus to the row's button, and its dialog does too.
    await host.click('#btn-people');
    const row = host.locator('#people-list .person', { has: host.locator('.person-label', { hasText: /^Guest$/ }) });
    await row.hover();
    await row.locator('.person-more').click();
    await host.locator('#person-menu [data-action="remove"]').click();
    await expect(host.locator('#confirm-dialog')).toBeVisible();
    await expect(host.locator('#confirm-cancel')).toBeFocused();
    await host.keyboard.press('Escape');
    await expect(host.locator('#confirm-dialog')).toBeHidden();
    await expect(row.locator('.person-more')).toBeFocused();
});
