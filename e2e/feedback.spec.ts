// SPDX-License-Identifier: AGPL-3.0-only
// Rating the meeting after leaving it. The sign-in server asks after any time in a meeting, with a survey link.
import { expect, test } from '@playwright/test';
import { AUTH_URL, closeContexts, joinRoom, openLobby, signIn, uniqueRoom } from './helpers.ts';

test.afterEach(closeContexts);

test('after leaving, people rate the meeting, or skip it', async ({ browser }) => {
    const room = uniqueRoom('feedback');
    const page = await openLobby(browser, AUTH_URL, { room });
    await signIn(page);
    await joinRoom(page, { name: 'Host' });
    await page.click('#btn-leave');

    const dialog = page.locator('#feedback-dialog');
    await expect(dialog).toBeVisible();
    await expect(page.locator('#lobby')).toBeVisible();
    await expect(page.locator('#feedback-send')).toBeDisabled();
    await page.locator('#feedback-stars .feedback-star').nth(3).click();
    await expect(page.locator('#feedback-rating-text')).toHaveText('Good');
    await expect(page.locator('#feedback-survey')).toHaveAttribute(
        'href',
        `https://survey.example.com/s/e2e?room=${room}&rating=4`,
    );
    await page.fill('#feedback-comment', 'Clear audio');
    const sent = page.waitForResponse((res) => res.url().endsWith('/api/feedback'));
    await page.click('#feedback-send');
    const res = await sent;
    expect(res.status()).toBe(200);
    expect(res.request().postDataJSON()).toMatchObject({ rating: 4, comment: 'Clear audio' });
    await expect(dialog).toBeHidden();
    await expect(page.locator('#toasts')).toContainText('Thanks for your feedback!');

    // The next meeting asks again; Escape skips it without sending anything.
    let posted = false;
    page.on('request', (req) => {
        if (req.url().endsWith('/api/feedback')) posted = true;
    });
    await joinRoom(page, { name: 'Host', room });
    await page.click('#btn-leave');
    await expect(dialog).toBeVisible();
    await expect(page.locator('#feedback-send')).toBeDisabled();
    await page.keyboard.press('Escape');
    await expect(dialog).toBeHidden();
    expect(posted).toBe(false);
});
