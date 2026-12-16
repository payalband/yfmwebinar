// SPDX-License-Identifier: AGPL-3.0-only
import { defineConfig, devices } from '@playwright/test';
import {
    AUTH_URL,
    BRANDING,
    FEEDBACK_SURVEY_URL,
    HOST_USER,
    LANDING_URL,
    OPEN_URL,
    WIDGET_ROOM,
} from './e2e/helpers.ts';

// End-to-end tests drive real browsers (fake camera/mic) against the app and a LiveKit dev server
// on ws://localhost:7880 (`npm run livekit:dev`). Three app instances are started: one open, one
// with host sign-in enabled, and one with the home page at / (landing.spec.ts) and its own branding
// (branding.spec.ts).

// The servers also read the developer's .env, whose values only apply to variables not set here: the features
// the tests exercise are pinned, so a local .env (e.g. CLIENT_RECORDING_UPLOADS=false) can't fail them.
const serverEnv = {
    NODE_ENV: 'test',
    LIVEKIT_URL: 'ws://localhost:7880',
    LIVEKIT_API_KEY: 'devkey',
    LIVEKIT_API_SECRET: 'secret',
    RATE_LIMIT_MAX: '1000',
    RECORDING_ENABLED: 'false',
    STREAMING_ENABLED: 'false',
    CAPTIONS_ENABLED: 'false',
    WHITEBOARD_ENABLED: 'true',
    CLIENT_RECORDING_ENABLED: 'true',
    CLIENT_RECORDING_UPLOADS: 'true',
    // Recordings uploaded by the in-browser recording tests.
    CLIENT_RECORDING_DIR: 'test-results/e2e-recordings',
    MAX_MEETING_MINUTES: '',
    // Off, so the dialog after leaving doesn't get in the way; feedback.spec.ts uses the sign-in server's.
    FEEDBACK_ENABLED: 'false',
    LANDING_ENABLED: 'false',
    // MiroTalk LK's own name and logo, except on the home page's server (BRANDING). An unset BRAND_TAGLINE can't be
    // pinned (empty hides it); no test depends on it.
    BRAND_NAME: '',
    BRAND_LOGO: '',
    SCALING_MODE: 'standalone',
    OIDC_ISSUER: '',
    OIDC_CLIENT_ID: '',
    LOG_LEVEL: 'error',
};

export default defineConfig({
    testDir: './e2e',
    timeout: 60_000,
    expect: { timeout: 15_000 },
    fullyParallel: false,
    workers: 1,
    retries: process.env.CI ? 1 : 0,
    reporter: process.env.CI ? [['list'], ['html', { open: 'never' }]] : 'list',
    use: {
        ...devices['Desktop Chrome'],
        permissions: ['camera', 'microphone'],
        launchOptions: { args: ['--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream'] },
        trace: 'retain-on-failure',
    },
    webServer: [
        {
            command: 'node src/server.ts',
            url: `${OPEN_URL}/healthz`,
            env: { ...serverEnv, PORT: '3100', HOST_USERS: '', WIDGET_ONLINE_ROOMS: WIDGET_ROOM },
            reuseExistingServer: !process.env.CI,
        },
        {
            command: 'node src/server.ts',
            url: `${AUTH_URL}/healthz`,
            env: {
                ...serverEnv,
                PORT: '3101',
                HOST_USERS: `${HOST_USER.username}:${HOST_USER.password}`,
                FEEDBACK_ENABLED: 'true',
                FEEDBACK_MIN_SECONDS: '0',
                FEEDBACK_URL: FEEDBACK_SURVEY_URL,
            },
            reuseExistingServer: !process.env.CI,
        },
        {
            command: 'node src/server.ts',
            url: `${LANDING_URL}/healthz`,
            env: { ...serverEnv, PORT: '3102', HOST_USERS: '', LANDING_ENABLED: 'true', ...BRANDING },
            reuseExistingServer: !process.env.CI,
        },
    ],
});
