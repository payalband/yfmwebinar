// SPDX-License-Identifier: AGPL-3.0-only
import { expect, test } from '@playwright/test';
import { OPEN_URL, closeContexts, joinRoom, openLobby, uniqueRoom } from './helpers.ts';

test.afterEach(closeContexts);

test('the UI stays in English regardless of browser, saved or URL language preferences', async ({ browser }) => {
    const page = await openLobby(browser, OPEN_URL, { locale: 'de-DE' });
    await page.evaluate(() => localStorage.setItem('mirotalk-lk:language', 'ar'));
    await page.reload();
    await expect(page.locator('html')).toHaveAttribute('lang', 'en');
    await expect(page.locator('html')).toHaveAttribute('dir', 'ltr');
    await expect(page.locator('#join-btn')).toHaveText('Join meeting');
    await expect(page.locator('#name-input')).toHaveAttribute('placeholder', 'e.g. Alex');
    await expect(page.locator('#lobby-language, #landing-language')).toHaveCount(0);

    await page.goto(`${OPEN_URL}/?lang=fr`);
    await expect(page.locator('html')).toHaveAttribute('lang', 'en');
    await expect(page.locator('#join-btn')).toHaveText('Join meeting');
});

test('meeting settings no longer expose a language selector', async ({ browser }) => {
    const host = await openLobby(browser, OPEN_URL, { room: uniqueRoom('i18n') });
    await joinRoom(host, { name: 'Host' });

    await host.click('#btn-more');
    await host.click('#btn-settings');
    await expect(host.locator('#settings-panel')).toBeVisible();
    await expect(host.locator('#settings-language')).toHaveCount(0);
    await expect(host.locator('html')).toHaveAttribute('lang', 'en');
});
