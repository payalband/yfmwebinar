// SPDX-License-Identifier: AGPL-3.0-only
import fs from 'node:fs';
import { expect, test } from '@playwright/test';
import { OPEN_URL, boxOf, closeContexts, joinRoom, openLobby, uniqueRoom } from './helpers.ts';

test.afterEach(closeContexts);

// The translation for `key` ("ns:a.b") in public/locales/<lng>/.
// A nested object of translations, as in the locale files.
interface Translations {
    [key: string]: string | Translations;
}

function tr(lng: string, key: string): string {
    const [ns, path = ''] = key.split(':');
    const value = path
        .split('.')
        .reduce<string | Translations>(
            (obj, part) => (typeof obj === 'string' ? obj : (obj[part] ?? '')),
            JSON.parse(fs.readFileSync(new URL(`../public/locales/${lng}/${ns}.json`, import.meta.url), 'utf8')),
        );
    if (typeof value !== 'string') throw new Error(`${key} isn't a translation`);
    return value;
}

test('the UI follows the browser language, with English as the fallback', async ({ browser }) => {
    const german = await openLobby(browser, OPEN_URL, { locale: 'de-DE' });
    await expect(german.locator('html')).toHaveAttribute('lang', 'de');
    await expect(german.locator('#join-btn')).toHaveText(tr('de', 'lobby:join'));
    await expect(german.locator('#name-input')).toHaveAttribute('placeholder', tr('de', 'lobby:namePlaceholder'));
    await expect(german.locator('#lobby-language')).toHaveValue('de');

    const chinese = await openLobby(browser, OPEN_URL, { locale: 'zh-CN' });
    await expect(chinese.locator('html')).toHaveAttribute('lang', 'zh-Hans');
    await expect(chinese.locator('#join-btn')).toHaveText(tr('zh-Hans', 'lobby:join'));

    const finnish = await openLobby(browser, OPEN_URL, { locale: 'fi-FI' });
    await expect(finnish.locator('html')).toHaveAttribute('lang', 'en');
    await expect(finnish.locator('#join-btn')).toHaveText('Join meeting');
});

test('a language picked in the selector is remembered and Arabic is laid out right-to-left', async ({ browser }) => {
    const page = await openLobby(browser, OPEN_URL);
    await expect(page.locator('html')).toHaveAttribute('dir', 'ltr');

    await page.selectOption('#lobby-language', 'ar');
    await expect(page.locator('html')).toHaveAttribute('lang', 'ar');
    await expect(page.locator('html')).toHaveAttribute('dir', 'rtl');
    await expect(page.locator('#join-btn')).toHaveText(tr('ar', 'lobby:join'));
    // Rows flow from the right: the logo (first in the brand row) is now right of the title.
    const logo = await boxOf(page.locator('.brand img'));
    const title = await boxOf(page.locator('.brand h1'));
    expect(logo.x).toBeGreaterThan(title.x);

    await page.reload();
    await expect(page.locator('html')).toHaveAttribute('dir', 'rtl');
    await expect(page.locator('#lobby-language')).toHaveValue('ar');

    // ?lang= wins for a single visit.
    await page.goto(`${OPEN_URL}/?lang=fr`);
    await expect(page.locator('#join-btn')).toHaveText(tr('fr', 'lobby:join'));
    await page.goto(OPEN_URL);
    await expect(page.locator('#join-btn')).toHaveText(tr('ar', 'lobby:join'));
});

test('switching language in a meeting re-translates dynamic UI and server errors', async ({ browser }) => {
    const room = uniqueRoom('i18n');
    const host = await openLobby(browser, OPEN_URL);
    await joinRoom(host, { name: 'Host', room });

    await host.click('#btn-hand');
    await expect(host.locator('#hand-label')).toHaveText('Lower hand');

    await host.click('#btn-more');
    await host.click('#btn-settings');
    await host.selectOption('#settings-language', 'es');
    await expect(host.locator('html')).toHaveAttribute('lang', 'es');
    // State-dependent labels keep their state in the new language.
    await expect(host.locator('#hand-label')).toHaveText(tr('es', 'room:controls.lowerHand'));
    await expect(host.locator('#btn-leave .label')).toHaveText(tr('es', 'room:controls.leave'));
    await expect(host.locator('#host-badge')).toHaveText(tr('es', 'common:host'));

    // Elements created later (a guest's tile, People rows) are translated too.
    const guest = await openLobby(browser, OPEN_URL, { room });
    await joinRoom(guest, { name: 'Guest' });
    await host.click('#btn-people');
    await expect(host.locator('.person .you-tag:visible')).toHaveText(tr('es', 'common:youTag'));
    await expect(host.locator('.person[data-identity] .person-more:visible').first()).toHaveAttribute(
        'aria-label',
        tr('es', 'people:row.more').replace('{{name}}', 'Guest'),
    );

    // The server answers in the UI language: a second "Guest" is refused with a Spanish message.
    const duplicate = await openLobby(browser, OPEN_URL, { room });
    await duplicate.selectOption('#lobby-language', 'es');
    await duplicate.fill('#name-input', 'Guest');
    await duplicate.click('#join-btn');
    await expect(duplicate.locator('#join-error')).toHaveText(
        JSON.parse(
            fs.readFileSync(new URL('../src/locales/es/errors.json', import.meta.url), 'utf8'),
        ).nameTaken.replace('{{name}}', 'Guest'),
    );
});
