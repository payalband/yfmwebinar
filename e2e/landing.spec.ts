// SPDX-License-Identifier: AGPL-3.0-only
import { expect, test } from '@playwright/test';
import { LANDING_URL, OPEN_URL, closeContexts, joinRoom, openLobby, uniqueRoom } from './helpers.ts';

test.afterEach(closeContexts);

test('the home page starts a new meeting in the lobby', async ({ browser }) => {
    const page = await openLobby(browser, LANDING_URL);
    await expect(page.locator('#landing-title')).toBeVisible();
    await expect(page.locator('#lobby')).toHaveCount(0);

    const start = page.locator('.landing-hero a[data-landing-start]');
    const href = (await start.getAttribute('href')) ?? '';
    const room = new URLSearchParams(href.split('?')[1]).get('room') ?? '';
    expect(room).toMatch(/^[a-z]+-[a-z]+-\d{4}$/);
    await start.click();
    await expect(page.locator('#lobby')).toBeVisible();
    await expect(page.locator('#room-input')).toHaveValue(room);
    await joinRoom(page, { name: 'Ann' });
});

test('the home page joins a meeting by its name or a pasted invite link, and rejects anything else', async ({
    browser,
}) => {
    const page = await openLobby(browser, LANDING_URL);
    const code = page.locator('#landing-code');
    const error = page.locator('#landing-code-error');
    const join = page.locator('.landing-join-btn');

    await expect(join).toBeDisabled();
    await code.fill('   ');
    await code.press('Enter');
    await expect(join).toBeDisabled();
    await expect(error).toBeHidden();

    await code.fill('not a room!');
    await expect(join).toBeEnabled();
    await code.press('Enter');
    await expect(error).toBeVisible();
    await expect(code).toHaveAttribute('aria-invalid', 'true');
    await code.fill('https://elsewhere.example.com/?room=team');
    await expect(error).toBeHidden();
    await code.press('Enter');
    await expect(error).toBeVisible();

    // An end-to-end encrypted meeting's key, in the link's fragment, comes along.
    const key = 'k'.repeat(43);
    const room = uniqueRoom('landing-link');
    await code.fill(`${LANDING_URL}/?room=${room}#key=${key}`);
    await page.click('.landing-join-btn');
    await expect(page.locator('#room-input')).toHaveValue(room);
    expect(new URL(page.url()).hash).toBe(`#key=${key}`);

    await page.goBack();
    const named = uniqueRoom('landing-name');
    await page.locator('#landing-code').fill(named);
    await page.locator('#landing-code').press('Enter');
    await expect(page.locator('#room-input')).toHaveValue(named);
});

test('the home page follows the language and theme, and the lobby keeps them', async ({ browser }) => {
    const page = await openLobby(browser, LANDING_URL, { locale: 'de-DE', colorScheme: 'dark' });
    await expect(page.locator('html')).toHaveAttribute('lang', 'de');
    await expect(page.locator('#landing-language')).toHaveValue('de');
    await expect(page.locator('.landing-hero [data-i18n="landing:hero.start"]')).not.toHaveText('Start a meeting');

    await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark');
    await page.click('#landing-theme');
    await expect(page.locator('html')).toHaveAttribute('data-theme', 'light');

    await page.click('.landing-hero a[data-landing-start]');
    await expect(page.locator('#lobby')).toBeVisible();
    await expect(page.locator('html')).toHaveAttribute('data-theme', 'light');
    await expect(page.locator('html')).toHaveAttribute('lang', 'de');
});

test('leaving a meeting goes back to the home page, and Back returns to its lobby', async ({ browser }) => {
    const room = uniqueRoom('landing-leave');
    // Notes, frame by frame, whether the lobby is drawn again after the room was: it mustn't flash on the way home.
    const page = await openLobby(browser, LANDING_URL, {
        room,
        initScript: () => {
            let inRoom = false;
            const check = () => {
                const shown = (id: string) => document.getElementById(id)?.hidden === false;
                if (shown('room')) inRoom = true;
                else if (inRoom && shown('lobby')) sessionStorage.setItem('lobby-flashed', '1');
                requestAnimationFrame(check);
            };
            requestAnimationFrame(check);
        },
    });
    await joinRoom(page, { name: 'Ann' });
    await page.click('#btn-leave');
    await expect(page.locator('#landing-title')).toBeVisible();
    expect(new URL(page.url()).search).toBe('');
    expect(await page.evaluate(() => sessionStorage.getItem('lobby-flashed'))).toBeNull();

    await page.goBack();
    await expect(page.locator('#lobby')).toBeVisible();
    await expect(page.locator('#room-input')).toHaveValue(room);
});

test('the lobby logo goes to the home page, and is no link without one', async ({ browser }) => {
    const page = await openLobby(browser, LANDING_URL, { room: uniqueRoom('landing-logo') });
    await page.click('#lobby-home');
    await expect(page.locator('#landing-title')).toBeVisible();

    const plain = await openLobby(browser, OPEN_URL, { room: uniqueRoom('landing-logo') });
    await expect(plain.locator('#lobby')).toBeVisible();
    await expect(plain.locator('#lobby-home')).not.toHaveAttribute('href');
    await expect(plain.getByRole('link', { name: /MiroTalk/ })).toHaveCount(0);
});

test('the home page snows, and its logo wears a hat, in winter only', async ({ browser }) => {
    const page = await openLobby(browser, LANDING_URL);
    const snow = page.locator('canvas.snow');

    await page.clock.setFixedTime(new Date('2026-07-15T12:00'));
    await page.reload();
    await expect(page.locator('#landing-title')).toBeVisible();
    await expect(snow).toHaveCount(0);
    await expect(page.locator('.landing-hat')).toBeHidden();

    await page.clock.setFixedTime(new Date('2026-12-24T12:00'));
    await page.reload();
    await expect(snow).toHaveCount(1);
    await expect(snow).toHaveAttribute('aria-hidden', 'true');
    await expect(page.locator('.landing-hat')).toBeVisible();
    await page.click('.landing-hero a[data-landing-start]');
    await expect(page.locator('#lobby')).toBeVisible();
});
