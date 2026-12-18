// SPDX-License-Identifier: AGPL-3.0-only
import { expect, test } from '@playwright/test';
import type { Page } from '@playwright/test';
import { OPEN_URL, closeContexts, joinRoom, openLobby, uniqueRoom } from './helpers.ts';

test.afterEach(closeContexts);

async function openModeration(host: Page): Promise<void> {
    if (await host.locator('#people-panel').isHidden()) await host.click('#btn-people');
    await host.click('#btn-people-more');
    await host.click('#btn-moderation');
    await expect(host.locator('#moderation-dialog')).toBeVisible();
}

// Clicks a switch in the Moderation dialog and waits for the server to apply it.
async function toggle(host: Page, key: string): Promise<void> {
    const input = host.locator(`#moderation-dialog [data-moderation="${key}"]`);
    const checked = await input.isChecked();
    const saved = host.waitForResponse((res) => res.url().endsWith('/api/host/moderation') && res.ok());
    await input.click();
    await saved;
    await expect(input).toBeChecked({ checked: !checked });
}

test('the host has people join muted and with the camera off', async ({ browser }) => {
    const room = uniqueRoom('mod-join');
    const host = await openLobby(browser, OPEN_URL);
    await joinRoom(host, { name: 'Host', room });
    await openModeration(host);
    await toggle(host, 'joinMuted');
    await toggle(host, 'joinCameraOff');

    const guest = await openLobby(browser, OPEN_URL, { room });
    await joinRoom(guest, { name: 'Guest' });
    await expect(guest.locator('.toast').filter({ hasText: 'microphone and camera off' })).toBeVisible();
    await expect(guest.locator('#btn-mic')).toHaveAttribute('aria-pressed', 'false');
    await expect(guest.locator('#btn-cam')).toHaveAttribute('aria-pressed', 'false');
    // Only the start: they can turn them on themselves.
    await guest.click('#btn-mic');
    await expect(guest.locator('#btn-mic')).toHaveAttribute('aria-pressed', 'true');

    // The host's choice is remembered for the next meeting they start.
    const stored = await host.evaluate(() => JSON.parse(localStorage.getItem('mirotalk-lk:moderation') ?? 'null'));
    expect(stored).toEqual({ joinMuted: true, joinCameraOff: true });
});

test('the host limits screen sharing and chat to hosts', async ({ browser }) => {
    const room = uniqueRoom('mod-limits');
    const host = await openLobby(browser, OPEN_URL);
    await joinRoom(host, { name: 'Host', room });
    const guest = await openLobby(browser, OPEN_URL, { room });
    await joinRoom(guest, { name: 'Guest' });
    const other = await openLobby(browser, OPEN_URL, { room });
    await joinRoom(other, { name: 'Other' });

    // A screen being shared stops when the host turns screen sharing off.
    await guest.click('#btn-screen');
    await expect(guest.locator('#btn-screen')).toHaveAttribute('aria-pressed', 'true');
    await openModeration(host);
    await toggle(host, 'screenShareHostsOnly');
    await expect(guest.locator('#btn-screen')).toHaveAttribute('aria-pressed', 'false');
    await expect(guest.locator('#btn-screen')).toHaveAttribute('aria-disabled', 'true');
    // aria-disabled keeps it focusable; clicking it says why it doesn't work.
    await guest.click('#btn-screen', { force: true });
    await expect(guest.locator('.toast').filter({ hasText: 'Only hosts and co-hosts can share' })).toBeVisible();
    await expect(guest.locator('#btn-screen')).toHaveAttribute('aria-pressed', 'false');

    // A screen picked in the lobby isn't shared on joining either.
    const late = await openLobby(browser, OPEN_URL, { room });
    await late.click('#preview-screen');
    await expect(late.locator('#preview-screen')).toHaveAttribute('aria-pressed', 'true');
    await joinRoom(late, { name: 'Late' });
    await expect(late.locator('.toast').filter({ hasText: 'Only hosts and co-hosts can share' })).toBeVisible();
    await expect(late.locator('#btn-screen')).toHaveAttribute('aria-pressed', 'false');
    await expect(host.locator('.tile.screen')).toHaveCount(0);
    await late.click('#btn-leave');
    await expect(late.locator('#lobby')).toBeVisible();

    // Private messages: only to hosts and co-hosts.
    await toggle(host, 'privateChatOff');
    await guest.click('#btn-chat');
    await guest.click('#chat-tab-private');
    await expect(guest.locator('#chat-dm-list .chat-dm-item-name')).toHaveText(['Host']);
    await guest.click('#chat-tab-public');

    // Chat off: only hosts and co-hosts write.
    await toggle(host, 'chatOff');
    await expect(host.locator('#moderation-dialog [data-moderation="privateChatOff"]')).toBeDisabled();
    await expect(guest.locator('#chat-input')).toBeDisabled();
    await expect(guest.locator('#chat-input')).toHaveAttribute('placeholder', 'The host turned off chat');
    await host.keyboard.press('Escape');
    await host.click('#btn-chat');
    await host.click('#chat-tab-private');
    await expect(host.locator('#chat-dm-list .chat-dm-item-name')).toHaveText(['Guest', 'Other']);
    await host.click('#chat-tab-public');
    await host.fill('#chat-input', 'Announcement');
    await host.press('#chat-input', 'Enter');
    await expect(guest.locator('#chat-messages')).toContainText('Announcement');

    // Made co-host, the guest gets everything back.
    await host.click('#btn-people');
    await host
        .locator('#people-list .person', { has: host.locator('.person-label', { hasText: /^Guest$/ }) })
        .locator('.person-more')
        .click();
    await host.click('#person-menu [data-action="cohost"]');
    await expect(guest.locator('#host-badge')).toHaveText('Co-host');
    await expect(guest.locator('#chat-input')).toBeEnabled();
    await expect(guest.locator('#btn-screen')).not.toHaveAttribute('aria-disabled');
    await guest.click('#btn-screen');
    await expect(guest.locator('#btn-screen')).toHaveAttribute('aria-pressed', 'true');

    // Host locks mic and camera room-wide; guest still has co-host bypass, Other needs permission.
    await openModeration(host);
    await toggle(host, 'micHostsOnly');
    await toggle(host, 'cameraHostsOnly');
    await expect(other.locator('#btn-mic')).toHaveAttribute('aria-disabled', 'true');
    await expect(other.locator('#btn-mic')).toHaveAttribute('aria-pressed', 'false');
    await expect(other.locator('#btn-cam')).toHaveAttribute('aria-disabled', 'true');
    await expect(other.locator('#btn-cam')).toHaveAttribute('aria-pressed', 'false');
    await host.keyboard.press('Escape');

    // Co-host can grant mic individually from People -> More options.
    await guest.click('#btn-people');
    await guest
        .locator('#people-list .person', { has: guest.locator('.person-label', { hasText: /^Other$/ }) })
        .locator('.person-more')
        .click();
    await guest.click('#person-menu [data-action="allow-mic"]');
    await expect(other.locator('#btn-mic')).not.toHaveAttribute('aria-disabled');
    await other.click('#btn-mic');
    await expect(other.locator('#btn-mic')).toHaveAttribute('aria-pressed', 'true');

    // Participant requests camera permission, and host/co-host allows it from the request card.
    await other.click('#btn-cam', { force: true });
    await expect(host.locator('#perm-request-card')).toContainText('Other requests permission');
    await expect(guest.locator('#perm-request-card')).toContainText('Other requests permission');
    await host.click('#perm-request-allow');
    await expect(host.locator('#perm-request-card')).toBeHidden();
    await expect(other.locator('#btn-cam')).not.toHaveAttribute('aria-disabled');
    await other.click('#btn-cam');
    await expect(other.locator('#btn-cam')).toHaveAttribute('aria-pressed', 'true');
});
