// SPDX-License-Identifier: AGPL-3.0-only
import fs from 'node:fs';
import path from 'node:path';
import { expect, test } from '@playwright/test';
import type { Page } from '@playwright/test';
import { describeWebm } from '../shared/webm.ts';
import { OPEN_URL, closeContexts, joinRoom, openLobby, uniqueRoom } from './helpers.ts';

// Where the e2e server keeps uploaded recordings (CLIENT_RECORDING_DIR in playwright.config.ts).
const UPLOADS = path.resolve('test-results/e2e-recordings');

test.afterEach(closeContexts);

async function openRecording(page: Page): Promise<void> {
    await page.click('#btn-more');
    await page.click('#btn-record');
    await expect(page.locator('#recording-dialog')).toBeVisible();
}

async function startRecording(page: Page, mode: string): Promise<void> {
    await openRecording(page);
    await page.check(`#recording-modes input[value="${mode}"]`);
    await page.click('#recording-start');
    await expect(page.locator('#recording-active')).toBeVisible();
    // A few seconds of the meeting.
    await expect(page.locator('#recording-active-stats')).toContainText(/^00:0[3-9]/, { timeout: 15_000 });
}

async function stopRecording(page: Page): Promise<void> {
    await page.click('#recording-stop');
    await page.click('#confirm-ok');
}

// A seekable WebM file (EBML header, duration, index) with VP8 / VP9 video and Opus audio, at least `minMs` long.
function expectWebm(file: string, { minMs = 2_500 }: { minMs?: number } = {}): void {
    const bytes = fs.readFileSync(file);
    expect(bytes.length).toBeGreaterThan(10_000);
    expect([...bytes.subarray(0, 4)]).toEqual([0x1a, 0x45, 0xdf, 0xa3]);
    const text = bytes.toString('latin1');
    expect(text).toMatch(/V_VP[89]/);
    expect(text).toContain('A_OPUS');
    const meta = describeWebm(bytes);
    if (!meta) throw new Error(`${file} isn't a WebM file`);
    expect(meta.seekHead).toBe(true);
    expect(meta.duration).toBeGreaterThan(minMs);
    expect(meta.cues).toBeGreaterThan(0);
}

// The browser knows the file's length and can jump to its middle.
async function expectPlayableAndSeekable(page: Page, file: string): Promise<void> {
    const data = fs.readFileSync(file).toString('base64');
    const result = await page.evaluate(async (base64) => {
        const bytes = Uint8Array.from(atob(base64), (c) => c.charCodeAt(0));
        const video = document.createElement('video');
        video.muted = true;
        video.src = URL.createObjectURL(new Blob([bytes], { type: 'video/webm' }));
        await new Promise<void>((resolve, reject) => {
            video.onloadedmetadata = () => resolve();
            video.onerror = () => reject(new Error('the recording does not load'));
        });
        const duration = video.duration;
        video.currentTime = duration / 2;
        await new Promise((resolve) => (video.onseeked = resolve));
        return { duration, time: video.currentTime, width: video.videoWidth };
    }, data);
    expect(Number.isFinite(result.duration)).toBe(true);
    expect(result.duration).toBeGreaterThan(2.5);
    expect(result.time).toBeCloseTo(result.duration / 2, 0);
    expect(result.width).toBe(1280);
}

test('the host records the meeting in the browser and downloads it; everyone is told', async ({ browser }) => {
    const room = uniqueRoom('rec-local');
    const host = await openLobby(browser, OPEN_URL);
    await joinRoom(host, { name: 'Host', room });
    const guest = await openLobby(browser, OPEN_URL, { room });
    await joinRoom(guest, { name: 'Guest' });
    await guest.click('#btn-more');
    await expect(guest.locator('#btn-record')).toBeHidden();
    await guest.keyboard.press('Escape');

    await openRecording(host);
    // Server recording is off here: the browser is the only way, keeping the file on the device by default.
    await expect(host.locator('#recording-methods input[value="server"]')).toBeHidden();
    await expect(host.locator('#recording-methods input[value="client"]')).toBeChecked();
    await expect(host.locator('#recording-modes input[value="local"]')).toBeChecked();
    await expect(host.locator('#recording-notice')).toBeVisible();
    await host.click('#recording-close');
    await startRecording(host, 'local');
    await expect(guest.locator('#rec-indicator')).toBeVisible();
    await expect(guest.locator('.toast').filter({ hasText: 'now being recorded' })).toBeVisible();

    // Someone who joins later is told too.
    const late = await openLobby(browser, OPEN_URL, { room });
    await joinRoom(late, { name: 'Late' });
    await expect(late.locator('#rec-indicator')).toBeVisible();
    await expect(late.locator('.toast').filter({ hasText: 'This meeting is being recorded' })).toBeVisible();

    await stopRecording(host);
    await expect(guest.locator('#rec-indicator')).toBeHidden();
    const item = host.locator('#recording-list .recording-item').first();
    await expect(item).toContainText('Ready to download');
    const [download] = await Promise.all([
        host.waitForEvent('download'),
        item.locator('[data-action="download"]').click(),
    ]);
    expect(download.suggestedFilename()).toMatch(new RegExp(`^${room}-[\\d-]+\\.webm$`));
    expectWebm(await download.path());
    await expectPlayableAndSeekable(host, await download.path());
    await expect(item).toContainText('Downloaded');
});

test('a recording uploaded while recording is saved on the server', async ({ browser }) => {
    const room = uniqueRoom('rec-stream');
    const host = await openLobby(browser, OPEN_URL);
    await joinRoom(host, { name: 'Host', room });
    await startRecording(host, 'stream');
    await expect(host.locator('#recording-active-stats')).toContainText(/Uploading/);
    await stopRecording(host);
    const item = host.locator('#recording-list .recording-item').first();
    await expect(item).toContainText(`Uploaded: ${room}-`);
    const files = fs.readdirSync(UPLOADS).filter((f) => f.startsWith(`${room}-`));
    expect(files).toHaveLength(1);
    expect(files[0]).toMatch(/\.webm$/);
    expectWebm(path.join(UPLOADS, files[0]));
    await expectPlayableAndSeekable(host, path.join(UPLOADS, files[0]));
});

test('a recording interrupted by a page reload can still be saved', async ({ browser }) => {
    const room = uniqueRoom('rec-reload');
    const host = await openLobby(browser, OPEN_URL);
    await joinRoom(host, { name: 'Host', room });
    const guest = await openLobby(browser, OPEN_URL, { room });
    await joinRoom(guest, { name: 'Guest' });
    await startRecording(host, 'local');
    await expect(guest.locator('#rec-indicator')).toBeVisible();

    // The browser asks before leaving a page that is recording.
    let asked = false;
    host.on('dialog', (dialog) => {
        asked = dialog.type() === 'beforeunload';
        void dialog.accept();
    });
    await host.reload();
    expect(asked).toBe(true);
    await expect(guest.locator('#rec-indicator')).toBeHidden({ timeout: 30_000 });

    await expect(host.locator('#confirm-title')).toHaveText('Unsaved recording found');
    const [download] = await Promise.all([host.waitForEvent('download'), host.click('#confirm-ok')]);
    // Up to the last piece written before the reload (one is written every 2 seconds).
    expectWebm(await download.path(), { minMs: 1_000 });
});

test('a co-host stops the host’s in-browser recording, which is then saved in the host’s browser', async ({
    browser,
}) => {
    const room = uniqueRoom('rec-cohost');
    const host = await openLobby(browser, OPEN_URL);
    await joinRoom(host, { name: 'Host', room });
    const cohost = await openLobby(browser, OPEN_URL, { room });
    await joinRoom(cohost, { name: 'Co' });
    await host.click('#btn-people');
    await host
        .locator('#people-list .person', { has: host.locator('.person-label', { hasText: /^Co$/ }) })
        .locator('.person-more')
        .click();
    await host.click('#person-menu [data-action="cohost"]');
    await expect(cohost.locator('#host-badge')).toHaveText('Co-host');

    await startRecording(host, 'local');
    await host.click('#recording-close');
    // Only one recording at a time: for the co-host, Record stops the host's.
    await cohost.click('#btn-more');
    await expect(cohost.locator('#record-label')).toHaveText('Stop recording');
    await cohost.click('#btn-record');
    await cohost.click('#confirm-ok');

    await expect(cohost.locator('#rec-indicator')).toBeHidden();
    await expect(host.locator('.toast').filter({ hasText: 'A host stopped your recording' })).toBeVisible();
    await expect(host.locator('#recording-list .recording-item').first()).toContainText('Ready to download');
    await expect(host.locator('#rec-indicator')).toBeHidden();
});
