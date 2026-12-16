// SPDX-License-Identifier: AGPL-3.0-only
import { expect, test } from '@playwright/test';
import type { Download, Page } from '@playwright/test';
import { OPEN_URL, closeContexts, joinRoom, openLobby, uniqueRoom } from './helpers.ts';

test.afterEach(closeContexts);

const send = async (page: Page, text: string): Promise<void> => {
    await page.fill('#chat-input', text);
    await page.press('#chat-input', 'Enter');
};

const readDownload = async (download: Download): Promise<Buffer> => {
    const chunks: Buffer[] = [];
    for await (const chunk of await download.createReadStream()) chunks.push(chunk);
    return Buffer.concat(chunks);
};

// Opens the private chat with `name` from the Private tab, finding them with the search.
const openPrivate = async (page: Page, name: string): Promise<void> => {
    await page.click('#chat-tab-private');
    if (await page.locator('#chat-dm-back').isVisible()) await page.click('#chat-dm-back');
    await page.fill('#chat-dm-search', name);
    await page.locator('#chat-dm-list .chat-dm-item', { hasText: name }).first().click();
    await expect(page.locator('#chat-dm-name')).toHaveText(name);
};

test('private chats are kept apart from everyone, files can be shared and the chat downloaded', async ({ browser }) => {
    const room = uniqueRoom('chat');
    const host = await openLobby(browser, OPEN_URL);
    await joinRoom(host, { name: 'Host', room });
    const ann = await openLobby(browser, OPEN_URL, { room });
    await joinRoom(ann, { name: 'Ann' });
    const bob = await openLobby(browser, OPEN_URL, { room });
    await joinRoom(bob, { name: 'Bob' });
    for (const page of [host, ann, bob]) await page.click('#btn-chat');

    // The Private tab lists everyone you can write to; the search narrows it down.
    await host.click('#chat-tab-private');
    await expect(host.locator('#chat-form')).toBeHidden();
    await expect(host.locator('#chat-dm-list .chat-dm-item-name')).toHaveText(['Ann', 'Bob']);
    await host.fill('#chat-dm-search', 'an');
    await expect(host.locator('#chat-dm-list .chat-dm-item-name')).toHaveText(['Ann']);
    await host.fill('#chat-dm-search', 'nobody');
    await expect(host.locator('#chat-dm-empty')).toHaveText('No participants match "nobody"');
    await openPrivate(host, 'Ann');
    await expect(host.locator('#chat-input')).toHaveAttribute('placeholder', 'Message Ann privately...');
    await send(host, 'just for ann');

    // Ann is on the Everyone tab: the Private tab counts it, and her list shows who wrote and what.
    await expect(ann.locator('#chat-private-badge')).toHaveText('1');
    await expect(ann.locator('#chat-messages')).not.toContainText('just for ann');
    await ann.click('#chat-tab-private');
    const fromHost = ann.locator('#chat-dm-list .chat-dm-item', { hasText: 'Host' });
    await expect(fromHost).toHaveClass(/unread/);
    await expect(fromHost.locator('.chat-dm-preview')).toHaveText('just for ann');
    await fromHost.click();
    await expect(ann.locator('#chat-dm-messages')).toContainText('just for ann');
    await expect(ann.locator('#chat-private-badge')).toBeHidden();

    await host.click('#chat-tab-public');
    await send(host, 'hello all');
    await expect(bob.locator('#chat-messages')).toContainText('hello all');
    await expect(bob.locator('#chat-messages')).not.toContainText('just for ann');

    // A message to everyone has a "Reply privately" button that opens a private chat with its sender.
    await ann.click('#chat-tab-public');
    const hello = ann.locator('#chat-messages .msg-group', { hasText: 'hello all' });
    await hello.hover();
    await hello.locator('.msg-dm').click();
    await expect(ann.locator('#chat-dm-name')).toHaveText('Host');
    await expect(ann.locator('#chat-dm-messages')).toContainText('just for ann');
    await send(ann, 'thanks host');
    await expect(host.locator('#chat-private-badge')).toHaveText('1');
    await host.click('#chat-tab-private');
    // Back on the Private tab, the chat you were in is still open.
    await expect(host.locator('#chat-dm-name')).toHaveText('Ann');
    await expect(host.locator('#chat-dm-messages')).toContainText('thanks host');
    await host.click('#chat-dm-back');
    await expect(host.locator('#chat-dm-list .chat-dm-item-name')).toHaveText(['Ann', 'Bob']);
    await expect(host.locator('#chat-dm-list .chat-dm-preview').first()).toHaveText('thanks host');
    await expect(bob.locator('#chat-messages')).not.toContainText('thanks host');

    // Emoji picker (emoji-mart, served by the app): it opens on its search; Esc clears the search, then closes it
    // back to the message box; a picked emoji goes in where the caret was.
    const emojiSearch = ann.locator('#chat-emoji-picker input[type="search"]');
    await ann.evaluate(() => {
        window.cspViolations = [];
        document.addEventListener('securitypolicyviolation', (e) => window.cspViolations.push(e.violatedDirective));
    });
    await ann.click('#chat-emoji');
    await expect(emojiSearch).toBeFocused();
    // Its stylesheet is allowed by the CSP (by hash), and nothing is blocked.
    expect(await ann.evaluate(() => window.cspViolations)).toEqual([]);
    await emojiSearch.fill('cat');
    await ann.keyboard.press('Escape');
    await expect(emojiSearch).toHaveValue('');
    await expect(ann.locator('#chat-emoji-picker')).toBeVisible();
    await ann.keyboard.press('Escape');
    await expect(ann.locator('#chat-emoji-picker')).toBeHidden();
    await expect(ann.locator('#chat-input')).toBeFocused();
    await expect(ann.locator('#chat-panel')).toBeVisible();
    await ann.fill('#chat-input', 'great');
    await ann.click('#chat-emoji');
    await emojiSearch.fill('smiley');
    await ann.locator('#chat-emoji-picker button[aria-label="😃"]').first().click();
    await expect(ann.locator('#chat-emoji-picker')).toBeHidden();
    await expect(ann.locator('#chat-input')).toHaveValue('great😃');
    await ann.fill('#chat-input', '');
    await ann.click('#chat-emoji');
    await ann.locator('#chat-emoji-picker button[aria-label="😃"]').first().click();
    await ann.press('#chat-input', 'Enter');
    await host.locator('#chat-dm-list .chat-dm-item', { hasText: 'Ann' }).click();
    await expect(host.locator('#chat-dm-messages .msg-emoji')).toHaveText('😃');

    // Images get a preview; anything else is only offered as an opaque download.
    const png = Buffer.from(
        'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
        'base64',
    );
    await ann.click('#chat-tab-public');
    await host.click('#chat-tab-public');
    await ann.setInputFiles('#chat-file', { name: 'pic.png', mimeType: 'image/png', buffer: png });
    await ann.setInputFiles('#chat-file', {
        name: '../notes.html',
        mimeType: 'text/html',
        buffer: Buffer.from('<script>alert(1)</script>'),
    });
    await expect(host.locator('#chat-messages .msg-file')).toHaveCount(2);
    await expect(host.locator('#chat-messages .msg-file-preview img')).toHaveCount(1);
    const htmlLink = host.locator('.msg-file-link', { hasText: 'notes.html' });
    await expect(htmlLink).toHaveAttribute('download', '_notes.html');
    expect(await htmlLink.evaluate(async (a: HTMLAnchorElement) => (await (await fetch(a.href)).blob()).type)).toBe(
        'application/octet-stream',
    );
    const [download] = await Promise.all([
        host.waitForEvent('download'),
        host.locator('.msg-file-link', { hasText: 'pic.png' }).click(),
    ]);
    expect(download.suggestedFilename()).toBe('pic.png');
    expect((await readDownload(download)).equals(png)).toBe(true);

    const [transcript] = await Promise.all([host.waitForEvent('download'), host.click('#chat-export')]);
    expect(transcript.suggestedFilename()).toMatch(new RegExp(`^chat-${room}-.+\\.txt$`));
    const text = (await readDownload(transcript)).toString('utf8');
    expect(text).toContain('You → Ann (private): just for ann');
    expect(text).toContain('Ann → You (private): thanks host');
    expect(text).toContain('Ann: 📎 pic.png (');
    expect(text).toMatch(/Bob joined/);

    // When the person you're writing to leaves, their chat stays readable but you can't write to them.
    await openPrivate(host, 'Bob');
    await bob.close();
    await expect(host.locator('#chat-dm-status')).toHaveText('Left the meeting');
    await expect(host.locator('#chat-input')).toBeDisabled();
    await expect(host.locator('#chat-input')).toHaveAttribute('placeholder', 'Bob left the meeting');
});
