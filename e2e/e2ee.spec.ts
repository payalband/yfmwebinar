// SPDX-License-Identifier: AGPL-3.0-only
import { expect, test } from '@playwright/test';
import { OPEN_URL, closeContexts, fillJoin, isPlaying, joinRoom, openLobby, uniqueRoom } from './helpers.ts';

test.afterEach(closeContexts);

const KEY_FRAGMENT = /#key=[\w-]{43}$/;

test('an end-to-end encrypted meeting: its key is only in the link, and only people with it get in', async ({
    browser,
}) => {
    const room = uniqueRoom('e2ee');
    const host = await openLobby(browser, OPEN_URL, { room });
    await host.click('#lobby-security summary');
    await host.locator('#e2ee-toggle').check();
    expect(host.url()).toMatch(KEY_FRAGMENT);
    await joinRoom(host, { name: 'Host' });
    await expect(host.locator('#room-e2ee')).toBeVisible();
    // The address bar and the invite link keep the key.
    const link = host.url();
    expect(link).toMatch(KEY_FRAGMENT);
    await expect(host.locator('#share-card-url')).toHaveAttribute('title', link);

    // Without the key, nobody would be seen or heard: the lobby says so instead of joining.
    const stranger = await openLobby(browser, OPEN_URL, { room });
    await expect(stranger.locator('#e2ee-toggle')).not.toBeChecked();
    await fillJoin(stranger, { name: 'Stranger' });
    await expect(stranger.locator('#join-error')).toContainText('end-to-end encrypted');
    await expect(stranger.locator('#room')).toBeHidden();

    // With the link, media and chat get through, decrypted.
    const guest = await openLobby(browser, OPEN_URL);
    await guest.goto(link);
    // A link with a key shows the security options, so you see encryption is on.
    await expect(guest.locator('#e2ee-toggle')).toBeVisible();
    await expect(guest.locator('#e2ee-toggle')).toBeChecked();
    await joinRoom(guest, { name: 'Guest' });
    await expect(guest.locator('#room-e2ee')).toBeVisible();
    await expect.poll(() => isPlaying(guest.locator('#grid .tile:not(.local) video').first())).toBe(true);
    await expect.poll(() => isPlaying(host.locator('#grid .tile:not(.local) video').first())).toBe(true);
    await guest.click('#btn-chat');
    await guest.fill('#chat-input', 'secret hello');
    await guest.press('#chat-input', 'Enter');
    await host.click('#btn-chat');
    await expect(host.locator('#chat-messages')).toContainText('secret hello');

    // Leaving and joining again sets encryption up afresh, with the same key.
    await guest.click('#btn-leave');
    await expect(guest.locator('#lobby')).toBeVisible();
    expect(guest.url()).toBe(link);
    await joinRoom(guest, { name: 'Guest' });
    await expect.poll(() => isPlaying(guest.locator('#grid .tile:not(.local) video').first())).toBe(true);

    // Everyone uses the same key, so nothing failed to decrypt.
    await expect(host.locator('#toasts')).not.toContainText('decrypt');

    // Someone with another key gets in (the server can't tell keys apart) but can't decrypt anything: the media
    // really is encrypted.
    const impostor = await openLobby(browser, OPEN_URL);
    await impostor.goto(link.replace(KEY_FRAGMENT, `#key=${'x'.repeat(43)}`));
    await joinRoom(impostor, { name: 'Impostor' });
    await expect(impostor.locator('#toasts')).toContainText("Can't decrypt");
    expect(await isPlaying(impostor.locator('#grid .tile:not(.local) video').first())).toBe(false);
});

test('a link with a key is refused for a meeting that is not encrypted, until encryption is turned off', async ({
    browser,
}) => {
    const room = uniqueRoom('e2ee-plain');
    const host = await openLobby(browser, OPEN_URL, { room });
    await joinRoom(host, { name: 'Host' });
    await expect(host.locator('#room-e2ee')).toBeHidden();
    expect(host.url()).not.toContain('#');

    const guest = await openLobby(browser, OPEN_URL, { room });
    await guest.click('#lobby-security summary');
    await guest.locator('#e2ee-toggle').check();
    await fillJoin(guest, { name: 'Guest' });
    await expect(guest.locator('#join-error')).toContainText("isn't end-to-end encrypted");
    await expect(guest.locator('#room')).toBeHidden();

    await guest.locator('#e2ee-toggle').uncheck();
    expect(guest.url()).not.toContain('#');
    await joinRoom(guest, { name: 'Guest' });
    await expect(guest.locator('#room-e2ee')).toBeHidden();
});
