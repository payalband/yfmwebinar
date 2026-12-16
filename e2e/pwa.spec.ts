// SPDX-License-Identifier: AGPL-3.0-only
import { expect, test } from '@playwright/test';
import { OPEN_URL, closeContexts, openLobby } from './helpers.ts';

test.afterEach(closeContexts);

test('the installable app shows a translated offline page without a connection and reloads when back', async ({
    browser,
}) => {
    const page = await openLobby(browser, OPEN_URL, { locale: 'de-DE' });
    await expect(page.locator('#join-btn')).toHaveText('Join meeting');
    const manifest = await page.evaluate(async () => {
        await navigator.serviceWorker.ready;
        return (await fetch(document.querySelector<HTMLLinkElement>('link[rel="manifest"]')!.href)).json();
    });
    expect(manifest.display).toBe('standalone');

    // Controlled by the service worker from the next load on, which keeps the translations it uses.
    await page.reload();
    await expect.poll(() => page.evaluate(() => Boolean(navigator.serviceWorker.controller))).toBe(true);
    await expect.poll(() => page.evaluate(() => caches.match('/locales/en/common.json').then(Boolean))).toBe(true);

    await page.context().setOffline(true);
    await page.goto(`${OPEN_URL}/?room=offline-test`);
    await expect(page.locator('h1')).toHaveText("You're offline");
    await expect(page.locator('html')).toHaveAttribute('lang', 'en');
    await expect(page.locator('#offline-retry')).toHaveText('Try again');

    await page.context().setOffline(false);
    await expect(page.locator('#join-btn')).toBeVisible();
    expect(new URL(page.url()).searchParams.get('room')).toBe('offline-test');
});

test('the lobby does not show or intercept a custom install app button', async ({ browser }) => {
    const page = await openLobby(browser, OPEN_URL);
    await expect(page.locator('html')).not.toHaveClass(/i18n-loading/);
    await expect(page.locator('#lobby-install')).toHaveCount(0);
    const prevented = await page.evaluate(() => {
        const event = new Event('beforeinstallprompt', { cancelable: true });
        window.dispatchEvent(event);
        return event.defaultPrevented;
    });
    expect(prevented).toBe(false);
});
