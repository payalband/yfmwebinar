// SPDX-License-Identifier: AGPL-3.0-only
import { expect, test } from '@playwright/test';
import { BRANDING, LANDING_URL, OPEN_URL, closeContexts, joinRoom, openLobby, uniqueRoom } from './helpers.ts';

test.afterEach(closeContexts);

test('BRAND_* settings show your name, tagline and logo in the lobby and the tab, in English', async ({ browser }) => {
    const room = uniqueRoom('branding');
    const page = await openLobby(browser, LANDING_URL, { room, locale: 'de-DE' });
    await expect(page.locator('#join-btn')).toHaveText('Join meeting');
    await expect(page.locator('.brand h1')).toHaveText(BRANDING.BRAND_NAME);
    await expect(page.locator('.brand p')).toHaveText(BRANDING.BRAND_TAGLINE);
    await expect(page.locator('.brand img')).toHaveAttribute('src', BRANDING.BRAND_LOGO);
    await expect(page).toHaveTitle(BRANDING.BRAND_NAME);

    await joinRoom(page, { name: 'Ann' });
    await expect(page).toHaveTitle(`${room} · ${BRANDING.BRAND_NAME}`);

    const plain = await openLobby(browser, OPEN_URL, { room });
    await expect(plain.locator('.brand h1')).toHaveText('MiroTalk LK');
    await joinRoom(plain, { name: 'Ben' });
    await expect(plain).toHaveTitle(`${room} · MiroTalk LK`);
});

test('the home page carries the BRAND_* name and logo, and keeps its texts about MiroTalk LK', async ({ browser }) => {
    const page = await openLobby(browser, LANDING_URL, { locale: 'de-DE' });
    await expect(page.locator('html')).toHaveAttribute('lang', 'en');
    await expect(page.locator('html')).not.toHaveClass(/i18n-loading/);
    await expect(page).toHaveTitle(`${BRANDING.BRAND_NAME} - ${BRANDING.BRAND_TAGLINE}`);
    await expect(page.locator('.landing-logo > span')).toHaveText([BRANDING.BRAND_NAME, BRANDING.BRAND_NAME]);
    await expect(page.locator('.landing-logo img').first()).toHaveAttribute('src', BRANDING.BRAND_LOGO);
    await expect(page.locator('.landing-footer')).toContainText('WEBMEDIA');
    await expect(page.locator('.landing-footer')).not.toContainText('LiveKit');
    await expect(page.locator('.landing-footer')).not.toContainText('Source code');
});
