// SPDX-License-Identifier: AGPL-3.0-only
import { chromium, expect, test } from '@playwright/test';
import type { Locator, Page } from '@playwright/test';
import { OPEN_URL, closeContexts, joinRoom, openLobby, uniqueRoom } from './helpers.ts';

test.afterEach(closeContexts);

const step = (page: Page, name: string): Locator => page.locator(`#netcheck-steps [data-step="${name}"]`);

test('the lobby network check reaches the server, connects over UDP and measures the upload', async ({ browser }) => {
    const page = await openLobby(browser, OPEN_URL);
    await page.context().grantPermissions(['clipboard-read', 'clipboard-write']);
    const copy = page.getByRole('button', { name: 'Copy diagnostic report' });
    const copyFeedback = page.locator('#netcheck-copy-feedback');
    await page.click('#netcheck-open');
    await expect(page.locator('#netcheck-dialog')).toBeVisible();
    await expect(page.locator('#netcheck-again')).toBeDisabled();
    await expect(copy).toBeDisabled();

    await expect(page.locator('#netcheck-result')).toBeVisible({ timeout: 30_000 });
    await expect(step(page, 'server')).toHaveAttribute('data-status', 'ok');
    await expect(step(page, 'media')).toHaveAttribute('data-status', 'ok');
    await expect(step(page, 'media').locator('.netcheck-detail')).toHaveText('Direct connection (UDP)');
    await expect(step(page, 'turn').locator('.netcheck-detail')).toHaveText('Not needed');
    await expect(step(page, 'quality').locator('.netcheck-detail')).toContainText(/Upload [\d.]+ [kM]b\/s/);
    await expect(page.locator('#netcheck-hints li')).not.toContainText(['UDP is blocked']);
    await expect(page.locator('#netcheck-again')).toBeEnabled();

    const displayed = await page
        .locator('#netcheck-steps li')
        .evaluateAll((steps) =>
            steps.map(
                (step) =>
                    `${step.querySelector('strong')?.textContent}: ${step.querySelector('.netcheck-detail')?.textContent}`,
            ),
        );
    await copy.click();
    await expect(copyFeedback).toHaveText('Diagnostic report copied to the clipboard.');
    expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(
        [
            await page.locator('#netcheck-title').textContent(),
            ...displayed,
            await page.locator('#netcheck-verdict').textContent(),
        ].join('\n'),
    );

    // Closing the dialog stops a run; joining works as usual afterwards.
    await page.click('#netcheck-again');
    await expect(copy).toBeDisabled();
    await expect(copyFeedback).toBeEmpty();
    await expect(page.locator('#netcheck-verdict')).toBeEmpty();
    await expect(step(page, 'server')).toHaveAttribute('data-status', /running|ok/);
    await page.keyboard.press('Escape');
    await expect(page.locator('#netcheck-dialog')).toBeHidden();
    await joinRoom(page, { name: 'Checked', room: uniqueRoom('netcheck') });
});

test('the network check explains when UDP is blocked and media goes over TCP', async () => {
    // Chrome without UDP for WebRTC, like a network that blocks it: ICE falls back to LiveKit's TCP port.
    const browser = await chromium.launch({
        args: [
            '--use-fake-ui-for-media-stream',
            '--use-fake-device-for-media-stream',
            '--force-webrtc-ip-handling-policy=disable_non_proxied_udp',
        ],
    });
    try {
        const page = await openLobby(browser, OPEN_URL);
        await page.click('#netcheck-open');
        await expect(page.locator('#netcheck-result')).toBeVisible({ timeout: 45_000 });
        await expect(step(page, 'media')).toHaveAttribute('data-status', 'warn');
        await expect(step(page, 'media').locator('.netcheck-detail')).toHaveText('Over TCP (UDP seems to be blocked)');
        await expect(page.locator('#netcheck-hints')).toContainText('UDP is blocked on your network');
    } finally {
        await closeContexts();
        await browser.close();
    }
});

test('an early failure can be copied and clipboard denial gets localized feedback', async ({ browser }) => {
    const page = await openLobby(browser, OPEN_URL, { locale: 'de' });
    await page.evaluate(() => {
        Object.defineProperty(navigator.clipboard, 'writeText', {
            configurable: true,
            value: () => Promise.reject(new DOMException('private clipboard error', 'NotAllowedError')),
        });
    });
    await page.route('**/api/connection-check', (route) => route.abort());
    await page.click('#netcheck-open');
    const copy = page.getByRole('button', { name: 'Diagnosebericht kopieren' });
    const copyFeedback = page.locator('#netcheck-copy-feedback');
    await expect(copy).toBeEnabled();
    await copy.click();
    await expect(copyFeedback).toHaveText('Der Diagnosebericht konnte nicht kopiert werden.');
    await expect(copy).toBeEnabled();

    await page.context().grantPermissions(['clipboard-read', 'clipboard-write']);
    await page.evaluate(() => Reflect.deleteProperty(navigator.clipboard, 'writeText'));
    await copy.click();
    await expect(copyFeedback).toHaveText('Diagnosebericht in die Zwischenablage kopiert.');
    expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(
        [
            'Verbindungstest',
            'Meeting-Server: Nicht geprüft',
            'Audio- und Videoverbindung: Nicht geprüft',
            'Verbindungsqualität: Nicht geprüft',
            'Relay-Server (TURN): Nicht geprüft',
            'Der Test konnte nicht ausgeführt werden.',
        ].join('\n'),
    );
});
