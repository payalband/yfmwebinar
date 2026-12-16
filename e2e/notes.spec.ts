// SPDX-License-Identifier: AGPL-3.0-only
import { expect, test } from '@playwright/test';
import type { Download, Page } from '@playwright/test';
import { OPEN_URL, closeContexts, joinRoom, openLobby, uniqueRoom } from './helpers.ts';

test.afterEach(closeContexts);

const openNotes = async (page: Page): Promise<void> => {
    await page.click('#btn-more');
    await page.click('#btn-notes');
    await expect(page.locator('#notes-panel')).toBeVisible();
    await expect(page.locator('#notes-editor')).toBeFocused();
};

const readDownload = async (download: Download): Promise<string> => {
    const chunks: Buffer[] = [];
    for await (const chunk of await download.createReadStream()) chunks.push(chunk);
    return Buffer.concat(chunks).toString('utf8');
};

test('private notes: formatting, plain-text paste, kept in the browser across a reload, download and clear', async ({
    browser,
}) => {
    const room = uniqueRoom('notes');
    const page = await openLobby(browser, OPEN_URL);
    await joinRoom(page, { name: 'Ann', room });
    await openNotes(page);
    const editor = page.locator('#notes-editor');
    const bold = page.locator('#notes-toolbar [data-command="bold"]');
    await expect(editor).toHaveClass(/is-empty/);

    await page.keyboard.type('Agenda');
    await expect(editor).not.toHaveClass(/is-empty/);
    await page.keyboard.press('Enter');
    await bold.click();
    await expect(bold).toHaveAttribute('aria-pressed', 'true');
    await page.keyboard.type('Decisions');
    await bold.click();
    await expect(bold).toHaveAttribute('aria-pressed', 'false');
    await page.keyboard.press('Enter');
    await page.click('#notes-toolbar [data-command="insertUnorderedList"]');
    await page.keyboard.type('one');
    await expect(editor.locator('b')).toHaveText('Decisions');

    // Pasted HTML keeps only its text.
    await editor.evaluate((el) => {
        const data = new DataTransfer();
        data.setData('text/html', '<img src="x" onerror="window.pwned = true"><b>bold</b>');
        data.setData('text/plain', ' pasted');
        el.dispatchEvent(new ClipboardEvent('paste', { clipboardData: data, bubbles: true, cancelable: true }));
    });
    await expect(editor.locator('ul li')).toHaveText('one pasted');
    await expect(editor.locator('img')).toHaveCount(0);

    // Saved only in this browser, without any attributes, and back after a reload.
    await page.keyboard.press('Escape');
    await expect(page.locator('#notes-panel')).toBeHidden();
    await expect(page.locator('#btn-more')).toBeFocused();
    const saved = await page.evaluate((r) => localStorage.getItem(`mirotalk-lk:notes:${r}`), room);
    expect(saved).toContain('<b>Decisions</b>');
    expect(saved).toContain('<ul><li>one pasted</li></ul>');
    expect(saved).not.toMatch(/<\w+\s/);

    await page.reload();
    await joinRoom(page, { name: 'Ann', room });
    await openNotes(page);
    await expect(editor.locator('b')).toHaveText('Decisions');
    await expect(editor.locator('ul li')).toHaveText('one pasted');
    expect(await page.evaluate(() => (window as Window & { pwned?: boolean }).pwned)).toBeUndefined();

    // Someone else in the same room has their own, empty notes.
    const bob = await openLobby(browser, OPEN_URL, { room });
    await joinRoom(bob, { name: 'Bob' });
    await openNotes(bob);
    await expect(bob.locator('#notes-editor')).toHaveClass(/is-empty/);

    const [download] = await Promise.all([page.waitForEvent('download'), page.click('#notes-download')]);
    expect(download.suggestedFilename()).toMatch(new RegExp(`^notes-${room}-\\d{4}-\\d{2}-\\d{2}-\\d{4}\\.txt$`));
    expect(await readDownload(download)).toBe('Agenda\nDecisions\n- one pasted\n');

    // Clearing asks first, and can be undone.
    await page.click('#notes-clear');
    await page.click('#confirm-ok');
    await expect(editor).toHaveClass(/is-empty/);
    expect(await page.evaluate((r) => localStorage.getItem(`mirotalk-lk:notes:${r}`), room)).toBeNull();
    await page.click('#notes-toolbar [data-command="undo"]');
    await expect(editor).toContainText('Agenda');
});
