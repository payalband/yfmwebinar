// SPDX-License-Identifier: AGPL-3.0-only
import { buffer } from 'node:stream/consumers';
import { expect, test } from '@playwright/test';
import type { Page } from '@playwright/test';
import { AccessToken } from 'livekit-server-sdk';
import type { JoinInfo } from '../shared/api.ts';
import { CAPTIONS_ATTRIBUTE, CAPTION_TOPIC } from '../shared/constants.ts';
import { OPEN_URL, closeContexts, joinRoom, openLobby, uniqueRoom } from './helpers.ts';

test.afterEach(closeContexts);

// The test servers run without a speech worker. Advertise captions while keeping the real room and participant tokens.
async function enableCaptions(page: Page): Promise<void> {
    await page.route('**/api/token', async (route) => {
        const response = await route.fetch();
        const info: JoinInfo = await response.json();
        await route.fulfill({ response, json: { ...info, captions: true } });
    });
}

async function downloadTranscript(page: Page, room: string): Promise<Buffer> {
    await page.click('#btn-more');
    const [download] = await Promise.all([page.waitForEvent('download'), page.click('#btn-caption-transcript')]);
    expect(download.suggestedFilename()).toMatch(new RegExp(`^captions-${room}-.+\\.txt$`));
    return buffer(await download.createReadStream());
}

test('host and guest download final captions in order, even while hidden, until they leave', async ({ browser }) => {
    const room = uniqueRoom('captions');
    const host = await openLobby(browser, OPEN_URL);
    await enableCaptions(host);
    await joinRoom(host, { name: 'Zoë', room });
    const guest = await openLobby(browser, OPEN_URL, { room });
    await enableCaptions(guest);
    await joinRoom(guest, { name: 'René' });

    // A data-only LiveKit participant stands in for the captioning worker and sends its ordinary caption packets.
    const token = new AccessToken('devkey', 'secret', {
        identity: 'test-captioner',
        attributes: { [CAPTIONS_ATTRIBUTE]: 'test' },
    });
    token.kind = 'agent';
    token.addGrant({ room, roomJoin: true, agent: true, canPublishData: true });
    const agent = await host.evaluateHandle(
        async (jwt) => {
            if (!window.LivekitClient) throw new Error('LiveKit has not loaded');
            const connection = new window.LivekitClient.Room();
            await connection.connect('ws://localhost:7880', jwt, { autoSubscribe: false });
            return connection;
        },
        await token.toJwt(),
    );
    const send = (speaker: string, id: string, text: string, final: boolean) =>
        agent.evaluate(
            async (connection, packet) => {
                const person = [...connection.remoteParticipants.values()].find((p) => p.name === packet.speaker);
                if (!person) throw new Error(`Missing speaker: ${packet.speaker}`);
                const { id, text, final } = packet;
                const data = new TextEncoder().encode(JSON.stringify({ identity: person.identity, id, text, final }));
                await connection.localParticipant.publishData(data, { reliable: true, topic: packet.topic });
            },
            { speaker, id, text, final, topic: CAPTION_TOPIC },
        );

    await expect(guest.locator('#btn-captions')).toHaveAttribute('aria-pressed', 'true');
    await send('Zoë', '1', 'A draft', false);
    await expect(guest.locator('#captions .interim .caption-text')).toHaveText('A draft');
    await guest.click('#btn-more');
    await expect(guest.locator('#btn-caption-transcript')).toBeHidden();
    await guest.click('#btn-more');
    await guest.click('#btn-captions');
    await expect(guest.locator('#captions')).toBeHidden();

    await send('René', '1', 'Grüße 👋', true);
    await send('René', '1', 'Grüße 👋', true);
    await send('René', '2', 'Grüße 👋', true);
    await guest.click('#btn-more');
    await expect(guest.locator('#btn-caption-transcript')).toBeVisible();
    await guest.click('#btn-more');
    await expect(guest.locator('#captions .caption')).toHaveCount(0);

    // This final follows all earlier packets on the reliable channel, so both pages have received the whole batch.
    await guest.click('#btn-captions');
    await send('Zoë', '1', 'À bientôt!', true);
    await expect(guest.locator('#captions-live p').last()).toHaveText('Zoë: À bientôt!');
    await expect(host.locator('#captions-live p').last()).toHaveText('You: À bientôt!');
    await guest.click('#btn-captions');

    const expected = Buffer.from('René: Grüße 👋\nRené: Grüße 👋\nZoë: À bientôt!\n', 'utf8');
    expect(await downloadTranscript(host, room)).toEqual(expected);
    expect(await downloadTranscript(guest, room)).toEqual(expected);

    await guest.click('#btn-leave');
    await expect(guest.locator('#lobby')).toBeVisible();
    await joinRoom(guest, { name: 'René', room });
    await guest.click('#btn-more');
    await expect(guest.locator('#btn-caption-transcript')).toBeHidden();
    const longLine = 'Welcome back! '.repeat(60).trim();
    await send('Zoë', '3', longLine, true);
    await expect(guest.locator('#btn-caption-transcript')).toBeVisible();
    await guest.click('#btn-more');
    await agent.evaluate((connection) => connection.disconnect());
    await expect(guest.locator('#btn-captions')).toBeHidden();
    expect(await downloadTranscript(guest, room)).toEqual(Buffer.from(`Zoë: ${longLine}\n`));
});
