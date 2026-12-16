// SPDX-License-Identifier: AGPL-3.0-only
import { expect, test } from '@playwright/test';
import type { Browser, Page } from '@playwright/test';
import { OPEN_URL, closeContexts, joinRoom, openLobby, uniqueRoom } from './helpers.ts';

test.afterEach(closeContexts);

async function meeting(browser: Browser, prefix: string): Promise<{ host: Page; guest: Page }> {
    const room = uniqueRoom(prefix);
    const host = await openLobby(browser, OPEN_URL);
    await joinRoom(host, { name: 'Host', room });
    const guest = await openLobby(browser, OPEN_URL, { room });
    await joinRoom(guest, { name: 'Guest' });
    await expect(host.locator('#grid .tile')).toHaveCount(2);
    return { host, guest };
}

test('tiles can be pinned, and speaker view features the other person', async ({ browser }) => {
    const { host } = await meeting(browser, 'layout');
    const guestTile = host.locator('.tile:not(.local)');

    await guestTile.hover();
    await guestTile.locator('.pin-btn').click();
    await expect(host.locator('#spotlight .tile')).toHaveCount(1);
    await expect(host.locator('#spotlight .tile')).toContainText('Guest');
    await expect(guestTile.locator('.pin-btn')).toHaveAttribute('aria-pressed', 'true');
    await guestTile.locator('.pin-btn').click();
    await expect(host.locator('#spotlight .tile')).toHaveCount(0);
    await expect(host.locator('#grid .tile')).toHaveCount(2);

    // Speaker view is remembered across meetings.
    await host.click('#btn-more');
    await host.click('#btn-layout');
    await expect(host.locator('#btn-layout')).toHaveAttribute('aria-pressed', 'true');
    await expect(host.locator('#spotlight .tile')).toContainText('Guest');
    await expect(host.locator('#grid .tile.local')).toHaveCount(1);
    await host.reload();
    await joinRoom(host, { name: 'Host' });
    await expect(host.locator('#btn-layout')).toHaveAttribute('aria-pressed', 'true');
    await expect(host.locator('#spotlight .tile')).toContainText('Guest');
    await host.click('#btn-more');
    await host.click('#btn-layout');
    await expect(host.locator('#spotlight .tile')).toHaveCount(0);
});

test('the host puts someone in the spotlight for everyone, including people who join later', async ({ browser }) => {
    const { host, guest } = await meeting(browser, 'spotlight');
    const room = new URL(host.url()).searchParams.get('room') ?? undefined;
    const guestTile = host.locator('.tile:not(.local)');

    // Only hosts and co-hosts get the button.
    await guest.locator('.tile.local').hover();
    await expect(guest.locator('.tile .spotlight-btn')).toHaveCount(2);
    await expect(guest.locator('.tile .spotlight-btn').first()).toBeHidden();
    await expect(guest.locator('.tile .spotlight-btn').last()).toBeHidden();

    await guestTile.hover();
    await guestTile.locator('.spotlight-btn').click();
    await expect(guestTile.locator('.spotlight-btn')).toHaveAttribute('aria-pressed', 'true');
    await expect(guestTile.locator('.spotlight-btn')).toHaveAttribute('aria-label', 'Remove spotlight for everyone');
    for (const page of [host, guest]) {
        await expect(page.locator('#spotlight .tile')).toHaveCount(1);
        await expect(page.locator('#spotlight .tile')).toContainText('Guest');
        await expect(page.locator('#spotlight .tile .spotlight-tag')).toBeVisible();
    }
    await expect(guest.locator('#toasts')).toContainText("You're in the spotlight for everyone");
    await expect(host.locator('#toasts')).toContainText('Guest is in the spotlight for everyone');

    // Someone who joins later sees it too.
    const late = await openLobby(browser, OPEN_URL, { room });
    await joinRoom(late, { name: 'Late' });
    await expect(late.locator('#spotlight .tile')).toContainText('Guest');

    // Your own pin still wins on your screen.
    const hostOnLate = late.getByRole('group', { name: 'Host', exact: true });
    await hostOnLate.hover();
    await hostOnLate.locator('.pin-btn').click();
    await expect(late.locator('#spotlight .tile')).toContainText('Host');
    await hostOnLate.locator('.pin-btn').click();
    await expect(late.locator('#spotlight .tile')).toContainText('Guest');

    // The People menu takes it away again.
    await host.click('#btn-people');
    const row = host.locator('#people-list .person', { has: host.locator('.person-label', { hasText: /^Guest$/ }) });
    await row.hover();
    await row.locator('.person-more').click();
    await expect(host.locator('#person-menu [data-action="spotlight"]')).toHaveText('Remove spotlight');
    await host.locator('#person-menu [data-action="spotlight"]').click();
    for (const page of [host, guest, late]) await expect(page.locator('#spotlight .tile')).toHaveCount(0);
    await expect(late.locator('#toasts')).toContainText('The spotlight for everyone was removed');
});

test("the host turns off a guest's camera and microphone from the People list and their tile", async ({ browser }) => {
    const { host, guest } = await meeting(browser, 'host-av');
    await expect(guest.locator('#btn-cam')).toHaveAttribute('aria-pressed', 'true');
    await expect(guest.locator('#btn-mic')).toHaveAttribute('aria-pressed', 'true');

    await host.click('#btn-people');
    const row = host.locator('#people-list .person', { has: host.locator('.person-label', { hasText: /^Guest$/ }) });
    await expect(row.locator('.person-cam')).toHaveClass(/\bon\b/);
    await row.hover();
    await row.locator('.person-camera-off').click();
    await expect(guest.locator('#btn-cam')).toHaveAttribute('aria-pressed', 'false');
    await expect(row.locator('.person-cam')).not.toHaveClass(/\bon\b/);
    await expect(row.locator('.person-cam')).toHaveAttribute('aria-label', 'Camera off');
    await expect(row.locator('.person-camera-off')).toBeHidden();
    // The host's own row has status icons but no controls.
    await expect(host.locator('#people-list .person').first().locator('.person-mic')).toBeVisible();
    await expect(host.locator('#people-list .person').first().locator('.person-camera-off')).toBeHidden();

    await guest.click('#btn-cam');
    await expect(row.locator('.person-cam')).toHaveClass(/\bon\b/);
    const tile = host.locator('.tile:not(.local)');
    await tile.hover();
    await tile.locator('.host-camera-off').click();
    await expect(guest.locator('#btn-cam')).toHaveAttribute('aria-pressed', 'false');
    await expect(tile.locator('.host-camera-off')).toBeHidden();

    await tile.hover();
    await tile.locator('.host-mute').click();
    await expect(guest.locator('#btn-mic')).toHaveAttribute('aria-pressed', 'false');
    await expect(row.locator('.person-mic')).toHaveAttribute('aria-label', 'Microphone off');
    await expect(tile.locator('.mic-off')).toBeVisible();
});

test("a narrow tile's buttons fold into its ⋯ menu", async ({ browser }) => {
    const { host, guest } = await meeting(browser, 'tile-menu');
    const tile = host.locator('.tile:not(.local)');
    const more = tile.locator('.tile-more');

    // Wide tiles keep their buttons.
    await tile.hover();
    await expect(tile.locator('.host-mute')).toBeVisible();
    await expect(more).toBeHidden();

    // Pinning your own tile puts the guest's in the narrow strip beside it.
    const own = host.locator('.tile.local');
    await own.hover();
    await own.locator('.pin-btn').click();
    await expect(host.locator('#grid .tile')).toHaveCount(1);
    await tile.hover();
    await expect(tile.locator('.host-actions')).toBeHidden();
    await expect(tile.locator('.pin-btn')).toBeHidden();
    await more.click();
    await expect(more).toHaveAttribute('aria-expanded', 'true');
    const menu = tile.locator('.tile-menu');
    await expect(menu.getByRole('menuitem')).toHaveText([
        'Mute microphone',
        'Turn off camera',
        'Fullscreen',
        'Remove from meeting',
    ]);
    await expect(menu.getByRole('menuitemcheckbox')).toHaveText(['Spotlight for everyone', 'Pin']);
    await expect(menu.getByRole('menuitem').first()).toBeFocused();

    await host.keyboard.press('Escape');
    await expect(menu).toBeHidden();
    await expect(more).toBeFocused();

    await more.click();
    await menu.getByRole('menuitem', { name: 'Mute microphone' }).click();
    await expect(menu).toBeHidden();
    await expect(guest.locator('#btn-mic')).toHaveAttribute('aria-pressed', 'false');
});

test('reactions float up for everyone with the sender name', async ({ browser }) => {
    const { host, guest } = await meeting(browser, 'react');
    await guest.click('#btn-reactions');
    await expect(guest.locator('#reaction-picker')).toBeVisible();
    await guest.click('#reaction-picker button[aria-label="Celebrate"]');
    await expect(guest.locator('#reactions .reaction')).toContainText('🎉You');
    await expect(host.locator('#reactions .reaction')).toContainText('🎉Guest');

    await guest.keyboard.press('Escape');
    await expect(guest.locator('#reaction-picker')).toBeHidden();
});

test('reactions outside the allowed set are ignored', async ({ browser }) => {
    const { host, guest } = await meeting(browser, 'react-bad');
    // A modified client sending an arbitrary payload on the reactions topic.
    await guest.evaluate(async () => {
        const { REACTION_TOPIC } = await import('/shared/constants.ts');
        const { state } = await import('/js/core/state.ts');
        const room = state.room;
        if (!room) throw new Error('not in a meeting');
        const send = (emoji: string) =>
            room.localParticipant.publishData(new TextEncoder().encode(JSON.stringify({ emoji })), {
                reliable: true,
                topic: REACTION_TOPIC,
            });
        await send('<img src=x onerror=alert(1)>');
        await send('👍');
    });
    await expect(host.locator('#reactions .reaction')).toHaveCount(1);
    await expect(host.locator('#reactions .reaction')).toContainText('👍Guest');
});

test('talking while muted shows a reminder that can unmute you', async ({ browser }) => {
    const page = await openLobby(browser, OPEN_URL);
    // Chrome's fake microphone only beeps briefly (too short to count as talking), so the microphone
    // gets a continuous tone instead.
    await page.addInitScript(() => {
        const getUserMedia = navigator.mediaDevices.getUserMedia.bind(navigator.mediaDevices);
        navigator.mediaDevices.getUserMedia = async (constraints) => {
            if (!constraints?.audio) return getUserMedia(constraints);
            const stream = constraints.video ? await getUserMedia({ video: constraints.video }) : new MediaStream();
            const ctx = new AudioContext();
            const tone = ctx.createOscillator();
            const out = ctx.createMediaStreamDestination();
            tone.connect(out);
            tone.start();
            await ctx.resume();
            stream.addTrack(out.stream.getAudioTracks()[0]);
            return stream;
        };
    });
    await page.reload();
    await joinRoom(page, { name: 'Talker', room: uniqueRoom('muted') });
    await expect(page.locator('#btn-mic')).toHaveAttribute('aria-pressed', 'true');
    await expect(page.locator('#muted-hint')).toBeHidden();
    await page.click('#btn-mic');
    await expect(page.locator('#btn-mic')).toHaveAttribute('aria-pressed', 'false');

    await expect(page.locator('#muted-hint')).toBeVisible();
    await page.click('#muted-hint-unmute');
    await expect(page.locator('#muted-hint')).toBeHidden();
    await expect(page.locator('#btn-mic')).toHaveAttribute('aria-pressed', 'true');
});

test('picture-in-picture moves the meeting into a floating window and back', async ({ browser }) => {
    const { host } = await meeting(browser, 'pip');
    await host.click('#btn-more');
    await host.click('#btn-pip');
    await expect(host.locator('#btn-pip')).toHaveAttribute('aria-pressed', 'true');
    await expect(host.locator('.pip-placeholder')).toBeVisible();

    const pip = <T>(fn: () => T) => host.evaluate(fn);
    await expect
        .poll(() => pip(() => window.documentPictureInPicture?.window?.document.querySelectorAll('.tile').length))
        .toBe(2);
    await expect
        .poll(() =>
            pip(() => {
                const v =
                    window.documentPictureInPicture?.window?.document.querySelector<HTMLVideoElement>(
                        '.tile:not(.local) video',
                    );
                return Boolean(v?.srcObject) && Boolean(v?.videoWidth) && !v?.paused;
            }),
        )
        .toBe(true);

    // The window's buttons work the real controls and follow their state.
    await pip(() =>
        window
            .documentPictureInPicture!.window!.document.querySelector<HTMLButtonElement>('.pip-controls .ctrl-btn')!
            .click(),
    );
    await expect(host.locator('#btn-mic')).toHaveAttribute('aria-pressed', 'false');
    await expect
        .poll(() =>
            pip(() =>
                window.documentPictureInPicture?.window?.document
                    .querySelector('.pip-controls .ctrl-btn')
                    ?.getAttribute('aria-pressed'),
            ),
        )
        .toBe('false');

    await host.click('.pip-placeholder button');
    await expect(host.locator('#stage .tile')).toHaveCount(2);
    await expect(host.locator('.pip-placeholder')).toHaveCount(0);
    await expect(host.locator('#btn-pip')).toHaveAttribute('aria-pressed', 'false');
});

test('losing the connection shows Reconnecting, and the meeting carries on once it is back', async ({ browser }) => {
    const page = await openLobby(browser, OPEN_URL);
    await joinRoom(page, { name: 'Solo', room: uniqueRoom('reconnect') });
    await page.context().setOffline(true);
    await expect(page.locator('#connection-status')).toHaveText('Reconnecting...', { timeout: 30_000 });
    await page.context().setOffline(false);
    await expect(page.locator('#connection-status')).toBeHidden({ timeout: 45_000 });
    await expect(page.locator('.toast').filter({ hasText: /reconnected/i })).toBeVisible();
    await expect(page.locator('#room')).toBeVisible();
});
