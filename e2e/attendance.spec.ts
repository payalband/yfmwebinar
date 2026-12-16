// SPDX-License-Identifier: AGPL-3.0-only
// The attendance report comes from LiveKit's webhooks, which the dev LiveKit server sends to the app on port 3030,
// not to these test servers: the server side is tested in test/attendance.test.ts, here its answer is stubbed.
import { expect, test } from '@playwright/test';
import type { Download, Page } from '@playwright/test';
import { OPEN_URL, closeContexts, joinRoom, openLobby, uniqueRoom } from './helpers.ts';

test.afterEach(closeContexts);

const readDownload = async (download: Download): Promise<string> => {
    const chunks: Buffer[] = [];
    for await (const chunk of await download.createReadStream()) chunks.push(chunk);
    return Buffer.concat(chunks).toString('utf8');
};

// Answers the page's GET /api/attendance with `room`'s report; returns the tokens it was asked with.
async function stubReport(page: Page, room: string): Promise<string[]> {
    const tokens: string[] = [];
    await page.route('**/api/attendance', async (route) => {
        tokens.push(route.request().headers().authorization ?? '');
        await route.fulfill({
            json: {
                room,
                attendees: [
                    {
                        identity: 'h',
                        name: 'Host',
                        role: 'host',
                        joinedAt: '2026-01-01T09:00:00.000Z',
                        leftAt: null,
                        duration: null,
                    },
                    {
                        identity: 'g',
                        name: 'Guest',
                        role: '',
                        joinedAt: '2026-01-01T09:01:00.000Z',
                        leftAt: '2026-01-01T09:31:00.000Z',
                        duration: 1800,
                    },
                ],
            },
        });
    });
    return tokens;
}

test('hosts download the attendance report during the meeting and from the lobby after leaving it', async ({
    browser,
}) => {
    const room = uniqueRoom('attendance');
    const host = await openLobby(browser, OPEN_URL);
    await joinRoom(host, { name: 'Host', room });
    const guest = await openLobby(browser, OPEN_URL, { room });
    await joinRoom(guest, { name: 'Guest' });
    const tokens = await stubReport(host, room);
    await expect(host.locator('#lobby-attendance')).toBeHidden();

    await host.click('#btn-people');
    await host.click('#btn-people-more');
    const [during] = await Promise.all([host.waitForEvent('download'), host.click('#btn-attendance')]);
    expect(during.suggestedFilename()).toMatch(new RegExp(`^attendance-${room}-\\d{4}-\\d{2}-\\d{2}-\\d{4}\\.csv$`));
    const csv = await readDownload(during);
    expect(csv.split('\r\n')[0]).toBe('\uFEFFName,Role,Joined,Left,Duration');
    expect(csv).toContain('Host,Host,');
    expect(csv).toMatch(/\r\nGuest,,[\d-]+ [\d:]+,[\d-]+ [\d:]+,0:30:00\r\n$/);

    await host.click('#btn-leave');
    await host.click('#confirm-alt');
    await expect(host.locator('#lobby')).toBeVisible();
    const [after] = await Promise.all([host.waitForEvent('download'), host.click('#lobby-attendance')]);
    expect(await readDownload(after)).toBe(csv);

    // Guests have no "More actions" menu, nor the report once they leave.
    await expect(guest.locator('#btn-people-more')).toBeHidden();
    await guest.click('#btn-leave');
    await expect(guest.locator('#lobby')).toBeVisible();
    await expect(guest.locator('#lobby-attendance')).toBeHidden();
    // Both with the token of the meeting.
    expect(tokens).toHaveLength(2);
    expect(tokens[1]).toBe(tokens[0]);
    expect(tokens[0]).toMatch(/^Bearer \S+$/);
});
