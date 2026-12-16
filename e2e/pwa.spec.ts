// SPDX-License-Identifier: AGPL-3.0-only
import { expect, test } from '@playwright/test';
import { OPEN_URL, closeContexts, openLobby } from './helpers.ts';

test.afterEach(closeContexts);

test('the installable app shows a translated offline page without a connection and reloads when back', async ({
    browser,
}) => {
    const page = await openLobby(browser, OPEN_URL, { locale: 'de-DE' });
    await expect(page.locator('#join-btn')).toHaveText('Besprechung beitreten');
    const manifest = await page.evaluate(async () => {
        await navigator.serviceWorker.ready;
        return (await fetch(document.querySelector<HTMLLinkElement>('link[rel="manifest"]')!.href)).json();
    });
    expect(manifest.display).toBe('standalone');

    // Controlled by the service worker from the next load on, which keeps the translations it uses.
    await page.reload();
    await expect.poll(() => page.evaluate(() => Boolean(navigator.serviceWorker.controller))).toBe(true);
    await expect.poll(() => page.evaluate(() => caches.match('/locales/de/common.json').then(Boolean))).toBe(true);

    await page.context().setOffline(true);
    await page.goto(`${OPEN_URL}/?room=offline-test`);
    await expect(page.locator('h1')).toHaveText('Sie sind offline');
    await expect(page.locator('html')).toHaveAttribute('lang', 'de');
    await expect(page.locator('#offline-retry')).toHaveText('Erneut versuchen');

    await page.context().setOffline(false);
    await expect(page.locator('#join-btn')).toBeVisible();
    expect(new URL(page.url()).searchParams.get('room')).toBe('offline-test');
});

test('the lobby offers to install the app with the browser dialog, and hides the button once used', async ({
    browser,
}) => {
    const page = await openLobby(browser, OPEN_URL);
    const install = page.locator('#lobby-install');
    await expect(page.locator('html')).not.toHaveClass(/i18n-loading/);
    await expect(install).toBeHidden();

    // What Chromium fires when the app can be installed; it never does by itself in tests (it waits for engagement).
    await page.evaluate(() => {
        const event = new Event('beforeinstallprompt', { cancelable: true });
        Object.assign(event, {
            prompt: async () => {
                document.body.dataset.installPrompted = 'true';
            },
        });
        window.dispatchEvent(event);
    });
    await expect(install).toHaveText('Install app');
    await install.click();
    await expect(page.locator('body')).toHaveAttribute('data-install-prompted', 'true');
    await expect(install).toBeHidden();
});

test('on iPhone, the install button explains how to add the app to the home screen', async ({ browser }) => {
    const page = await openLobby(browser, OPEN_URL, {
        mobile: true,
        viewport: { width: 390, height: 844 },
        initScript: () =>
            Object.defineProperty(navigator, 'userAgent', {
                value: 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 Version/18.0 Mobile/15E148 Safari/604.1',
            }),
    });
    const install = page.locator('#lobby-install');
    await expect(install).toBeVisible();
    await install.click();
    await expect(page.locator('.toast')).toHaveText('To install the app, tap Share, then Add to Home Screen.');
});
