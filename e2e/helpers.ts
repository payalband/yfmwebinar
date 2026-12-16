// SPDX-License-Identifier: AGPL-3.0-only
import { expect } from '@playwright/test';
import type { Browser, BrowserContext, Locator, Page } from '@playwright/test';

export const OPEN_URL = 'http://localhost:3100';
export const AUTH_URL = 'http://localhost:3101';
// With the home page at / (LANDING_ENABLED) and these BRAND_* settings.
export const LANDING_URL = 'http://localhost:3102';
export const BRANDING = {
    BRAND_NAME: 'Acme Meet',
    BRAND_TAGLINE: 'Team calls',
    BRAND_LOGO: '/images/brand/icon-192.png',
};
export const HOST_USER = { username: 'e2e-host', password: 'e2e-host-password' };
// The sign-in server's FEEDBACK_URL.
export const FEEDBACK_SURVEY_URL = 'https://survey.example.com/s/e2e?room={room}&rating={rating}';
// The open server's WIDGET_ONLINE_ROOMS: the support widget may ask whether someone is in it. A room of each run's
// own (the test workers get it from playwright.config.ts's process), so nobody from the last run is still in it.
export const WIDGET_ROOM = (process.env.E2E_WIDGET_ROOM ??= `e2e-widget-${Date.now().toString(36)}`);

export const uniqueRoom = (prefix: string): string =>
    `${prefix}-${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;

const contexts = new Set<BrowserContext>();

// Errors that don't stop the page, so a test could pass without noticing them: a feature's meeting hook, tile
// extension or listener that threw (the app only logs those, see core/lifecycle.ts and createEmitter), and any
// uncaught exception or unhandled promise rejection. They fail the test that caused them, in closeContexts, which
// every spec runs after each test.
const FEATURE_FAILURE = /: on[A-Z]\w* failed\b|\blistener failed\b/;
const featureFailures: string[] = [];

function watchForFeatureFailures(page: Page) {
    page.on('console', (msg) => {
        if (msg.type() === 'error' && FEATURE_FAILURE.test(msg.text())) featureFailures.push(msg.text());
    });
    page.on('pageerror', (err) => featureFailures.push(`Uncaught: ${err.stack || err.message}`));
}

// Opens the lobby in a fresh browser context (separate cookies/storage = separate person).
// `locale` sets the browser's language (navigator.languages), `colorScheme` the system's dark / light setting.
// `mobile` emulates a phone (touch screen), `initScript` runs in the page before the app.
// `site` is for showing another site's page (e.g. with the support widget on it): its requests aren't answered by
// the app's service worker, and it may load the app from this computer (Chrome's local network access).
export interface LobbyOptions {
    room?: string;
    viewport?: { width: number; height: number };
    locale?: string;
    colorScheme?: 'light' | 'dark';
    mobile?: boolean;
    initScript?: () => void;
    site?: boolean;
}

export async function openLobby(
    browser: Browser,
    baseUrl: string,
    { room, viewport, locale, colorScheme, mobile, initScript, site }: LobbyOptions = {},
): Promise<Page> {
    const context = await browser.newContext({
        permissions: ['camera', 'microphone', ...(site ? ['local-network-access'] : [])],
        ...(site ? { serviceWorkers: 'block' as const } : {}),
        ...(viewport ? { viewport } : {}),
        ...(locale ? { locale } : {}),
        ...(colorScheme ? { colorScheme } : {}),
        ...(mobile ? { isMobile: true, hasTouch: true } : {}),
    });
    contexts.add(context);
    context.on('page', watchForFeatureFailures);
    if (initScript) await context.addInitScript(initScript);
    const page = await context.newPage();
    await page.goto(room ? `${baseUrl}/?room=${room}` : baseUrl);
    return page;
}

export async function closeContexts(): Promise<void> {
    await Promise.all([...contexts].map((c) => c.close()));
    contexts.clear();
    const failures = featureFailures.splice(0);
    expect(failures, 'an error in the page').toEqual([]);
}

export async function fillJoin(page: Page, { name, room }: { name: string; room?: string }): Promise<void> {
    await page.fill('#name-input', name);
    if (room) await page.fill('#room-input', room);
    await page.click('#join-btn');
}

export async function joinRoom(page: Page, details: { name: string; room?: string }): Promise<void> {
    await fillJoin(page, details);
    await expect(page.locator('#room')).toBeVisible();
}

export async function signIn(page: Page, { username, password } = HOST_USER): Promise<void> {
    await page.click('#host-auth-btn');
    await page.fill('#login-username', username);
    await page.fill('#login-password', password);
    await page.click('#login-submit');
    await expect(page.locator('#host-auth')).toContainText(`Signed in as ${username}`);
}

export const isPlaying = (videoLocator: Locator): Promise<boolean> =>
    videoLocator.evaluate((v: HTMLVideoElement) => Boolean(v.srcObject) && v.videoWidth > 0 && !v.paused);

// Where `locator`'s element is on the page; it must be visible.
export async function boxOf(locator: Locator): Promise<{ x: number; y: number; width: number; height: number }> {
    const box = await locator.boundingBox();
    if (!box) throw new Error(`${String(locator)} isn't visible`);
    return box;
}
