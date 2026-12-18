// SPDX-License-Identifier: AGPL-3.0-only
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { configWarnings, parseHostUsers, parseTrustProxy, validateConfig } from '../src/config.ts';
import { isValidRoom, sanitizeName } from '../src/validation.ts';
import { authConfig, config } from './helpers.ts';
import { loadConfig } from '../src/config/load.ts';
import type { Config } from '../src/config/load.ts';

test('sanitizeName strips control chars and trims', () => {
    assert.equal(sanitizeName('  <b>Alex</b>\n '), 'bAlex/b');
    assert.equal(sanitizeName('a'.repeat(50)).length, 32);
    assert.equal(sanitizeName(123), '');
});

test('isValidRoom', () => {
    assert.ok(isValidRoom('my-room_1'));
    assert.ok(!isValidRoom('bad room'));
    assert.ok(!isValidRoom(''));
    assert.ok(!isValidRoom('a'.repeat(65)));
});

test('validateConfig flags missing keys and weak prod secret', () => {
    assert.deepEqual(validateConfig(config), []);
    assert.equal(
        validateConfig({ ...config, livekit: { url: 'http://x', apiUrl: '', apiKey: '', apiSecret: '' } }).length,
        3,
    );
    assert.equal(
        validateConfig({ ...config, isProd: true, livekit: { ...config.livekit, apiSecret: 'short' } }).length,
        1,
    );
});

test("TRUST_PROXY: on/off, a number of proxies, or the proxies' addresses", () => {
    for (const off of [undefined, '', 'false', '0', 'no']) assert.equal(parseTrustProxy(off), false, String(off));
    for (const one of ['true', 'TRUE', '1', 'yes']) assert.equal(parseTrustProxy(one), 1, one);
    assert.equal(parseTrustProxy('2'), 2);
    assert.equal(parseTrustProxy(' loopback ,uniquelocal, 10.0.0.0/8 '), 'loopback, uniquelocal, 10.0.0.0/8');

    const trust = (value: string) => validateConfig({ ...config, trustProxy: parseTrustProxy(value) });
    for (const good of ['true', '2', 'loopback', '172.16.0.0/12, ::1', '203.0.113.7', 'fd00::/8']) {
        assert.deepEqual(trust(good), [], good);
    }
    for (const bad of ['yes please', '10.0.0.0/33', '10.0.0.1/8/8', 'proxy.example.com', '::1/129']) {
        assert.equal(trust(bad).length, 1, bad);
    }
});

test('validateConfig checks EMBED_ALLOWED_ORIGINS', () => {
    const embed = (...allowedOrigins: string[]) => ({ ...config, embed: { allowedOrigins } });
    assert.deepEqual(validateConfig(embed('https://app.example.com', 'http://localhost:8080/')), []);
    for (const bad of [
        '*',
        'https://*.example.com',
        'https://app.example.com/meet',
        'app.example.com',
        'ftp://x.com',
    ]) {
        assert.equal(validateConfig(embed(bad)).length, 1, bad);
    }
    const prod = { ...config, isProd: true, livekit: { ...config.livekit, apiSecret: 'x'.repeat(32) } };
    assert.deepEqual(validateConfig({ ...prod, embed: { allowedOrigins: ['https://app.example.com'] } }), []);
    assert.deepEqual(validateConfig({ ...prod, embed: { allowedOrigins: ['http://app.example.com'] } }), [
        'EMBED_ALLOWED_ORIGINS must use https:// in production',
    ]);
});

test('validateConfig checks WIDGET_ONLINE_ROOMS', () => {
    const widget = (...onlineRooms: string[]) => validateConfig({ ...config, widget: { onlineRooms } });
    assert.deepEqual(widget('support', 'sales_team-2'), []);
    assert.deepEqual(widget('support', 'help desk'), ['WIDGET_ONLINE_ROOMS must be room names separated by commas']);
});

test('validateConfig checks the recording layout only when recording is enabled', () => {
    const recording = { ...config.recording, enabled: true, layout: 'grid', localDir: '/out', s3: null };
    assert.deepEqual(validateConfig({ ...config, recording }), []);
    assert.equal(validateConfig({ ...config, recording: { ...recording, layout: 'mosaic' } }).length, 1);
    assert.deepEqual(validateConfig({ ...config, recording: { ...recording, enabled: false, layout: 'mosaic' } }), []);
});

test('validateConfig checks the live streaming settings only when streaming is enabled', () => {
    const streaming = { enabled: true, layout: 'speaker', quality: '720p', allowedHosts: [] };
    assert.deepEqual(validateConfig({ ...config, streaming }), []);
    const allowed = ['a.rtmp.youtube.com', '*.contribute.live-video.net', '203.0.113.5', '2001:db8::1'];
    assert.deepEqual(validateConfig({ ...config, streaming: { ...streaming, allowedHosts: allowed } }), []);
    const invalid = { ...streaming, layout: 'mosaic', quality: 'audio', allowedHosts: ['rtmp://a.rtmp.youtube.com'] };
    assert.deepEqual(validateConfig({ ...config, streaming: invalid }), [
        'STREAMING_LAYOUT must be one of: grid, speaker, single-speaker, grid-light, speaker-light',
        'STREAMING_QUALITY must be one of: 720p, 1080p',
        'STREAMING_ALLOWED_HOSTS must be host names, "*.domain" or IP addresses separated by commas',
    ]);
    assert.deepEqual(validateConfig({ ...config, streaming: { ...invalid, enabled: false } }), []);
});

test('validateConfig checks the in-browser recording upload limit only when uploads are on', () => {
    const clientRecording = {
        ...config.clientRecording,
        enabled: true,
        uploads: true,
        dir: '/tmp/rec',
        maxBytes: 1024,
    };
    assert.deepEqual(validateConfig({ ...config, clientRecording }), []);
    assert.deepEqual(validateConfig({ ...config, clientRecording: { ...clientRecording, maxBytes: 0 } }), [
        'CLIENT_RECORDING_MAX_MB must be a positive number',
    ]);
    assert.deepEqual(
        validateConfig({ ...config, clientRecording: { ...clientRecording, uploads: false, maxBytes: 0 } }),
        [],
    );
});

test('parseHostUsers and validateConfig handle HOST_USERS', () => {
    assert.deepEqual(parseHostUsers(' alice:pw1 , bob:p:w ,, '), [
        { username: 'alice', password: 'pw1' },
        { username: 'bob', password: 'p:w' },
    ]);
    assert.deepEqual(parseHostUsers(''), []);
    assert.deepEqual(validateConfig(authConfig()), []);
    const withUsers = (value: string, isProd = false) =>
        validateConfig({
            ...config,
            isProd,
            hostAuth: { ...config.hostAuth, users: parseHostUsers(value), sessionHours: 12 },
        });
    assert.equal(withUsers('nopassword').length, 1);
    assert.equal(withUsers('bad user:pw').length, 1);
    assert.equal(withUsers('a:1,a:2').length, 1);
    assert.equal(withUsers('admin:short', true).length, 1);
    assert.deepEqual(withUsers('admin:long-enough', true), []);
    assert.deepEqual(withUsers('admin:scrypt:c2FsdA==:aGFzaA==', true), []);
    assert.equal(withUsers('admin:scrypt:not a hash', true).length, 1);
});

test('validateConfig checks the single sign-on settings', () => {
    const oidc = {
        issuer: 'https://accounts.google.com',
        clientId: 'id',
        clientSecret: 'secret',
        allowedUsers: ['@example.com'],
        name: 'Google',
        scopes: 'openid email profile',
        redirectUrl: '',
        avatars: true,
    };
    const check = (overrides: Partial<typeof oidc>, isProd = false) =>
        validateConfig({
            ...config,
            isProd,
            hostAuth: { ...config.hostAuth, users: [], sessionHours: 12, oidc: { ...oidc, ...overrides } },
        });
    assert.deepEqual(check({}, true), []);
    assert.deepEqual(check({ issuer: 'http://localhost:8080/realms/dev' }), []);
    assert.deepEqual(check({ redirectUrl: 'https://meet.example.com/api/auth/oidc/callback' }), []);
    assert.equal(check({ issuer: 'http://localhost:8080/realms/dev' }, true).length, 1);
    assert.equal(check({ issuer: 'not a url' }).length, 1);
    assert.equal(check({ clientId: '' }).length, 1);
    assert.equal(check({ allowedUsers: [] }).length, 1);
    assert.equal(check({ scopes: 'email profile' }).length, 1);
    assert.equal(check({ redirectUrl: 'https://meet.example.com/callback' }).length, 1);
});

test('validateConfig checks the recording quality and log settings', () => {
    const recording = {
        ...config.recording,
        enabled: true,
        layout: 'grid',
        quality: '720p',
        localDir: '/out',
        s3: null,
    };
    assert.deepEqual(validateConfig({ ...config, recording }), []);
    assert.equal(validateConfig({ ...config, recording: { ...recording, quality: '4k' } }).length, 1);
    assert.deepEqual(validateConfig({ ...config, log: { level: 'debug', format: 'json' } }), []);
    assert.equal(validateConfig({ ...config, log: { level: 'loud', format: 'xml' } }).length, 2);
});

test('validateConfig checks MAX_MEETING_MINUTES', () => {
    for (const maxMinutes of [0, 45]) assert.deepEqual(validateConfig({ ...config, meetingLimit: { maxMinutes } }), []);
    for (const maxMinutes of [-5, 1.5, Number('1h')]) {
        assert.equal(validateConfig({ ...config, meetingLimit: { maxMinutes } }).length, 1, String(maxMinutes));
    }
});

test('validateConfig checks webhook URLs, events and the production secret', () => {
    const webhooks = { urls: ['https://example.com/hook'], secret: '', events: ['room.ended'] };
    assert.deepEqual(validateConfig({ ...config, webhooks }), []);
    assert.deepEqual(validateConfig({ ...config, webhooks: { ...webhooks, urls: [] }, isProd: true }), []);
    assert.equal(validateConfig({ ...config, webhooks: { ...webhooks, urls: ['ftp://x'] } }).length, 1);
    assert.equal(validateConfig({ ...config, webhooks: { ...webhooks, events: ['room.created'] } }).length, 1);
    assert.equal(validateConfig({ ...config, isProd: true, webhooks }).length, 1);
    assert.deepEqual(
        validateConfig({ ...config, isProd: true, webhooks: { ...webhooks, secret: 'a-long-enough-secret' } }),
        [],
    );
});

test('validateConfig checks the Open Graph URL and image', () => {
    const openGraph = {
        ...config.openGraph,
        enabled: true,
        url: 'https://meet.example.com',
        image: '/images/brand/yfm-webinar-logo.png',
    };
    assert.deepEqual(validateConfig({ ...config, openGraph }), []);
    assert.deepEqual(
        validateConfig({ ...config, openGraph: { ...openGraph, image: 'https://cdn.example.com/a.png' } }),
        [],
    );
    assert.equal(validateConfig({ ...config, openGraph: { ...openGraph, url: 'meet.example.com' } }).length, 1);
    assert.equal(validateConfig({ ...config, openGraph: { ...openGraph, image: '//evil.com/a.png' } }).length, 1);
    assert.equal(validateConfig({ ...config, openGraph: { ...openGraph, image: 'javascript:alert(1)' } }).length, 1);
    assert.deepEqual(validateConfig({ ...config, openGraph: { ...openGraph, enabled: false, url: 'x' } }), []);
});

test('branding and link preview defaults use YFM Webinar', () => {
    const load = (env: Record<string, string>) => loadConfig(env, { rootDir: config.rootDir, version: 'test' });
    const defaults = load({});
    assert.deepEqual(defaults.branding, {
        name: 'YFM Webinar',
        tagline: null,
        logo: '',
        favicon: '',
    });
    assert.equal(defaults.openGraph.title, 'YFM Webinar');
    assert.equal(defaults.openGraph.siteName, 'YFM Webinar');
    assert.equal(defaults.openGraph.description, '');
    assert.equal(defaults.openGraph.image, '/images/brand/yfm-webinar-logo.png');
    assert.equal(defaults.openGraph.imageAlt, 'YFM Webinar logo');
    assert.deepEqual(defaults.hostAuth.users, [{ username: 'admin', password: 'YFM@2026' }]);
    assert.deepEqual(load({ HOST_USERS: '' }).hostAuth.users, []);
    assert.equal(load({ BRAND_TAGLINE: '' }).branding.tagline, '');
    const acme = load({
        BRAND_NAME: ' Acme Meet ',
        BRAND_TAGLINE: 'Team calls',
        BRAND_LOGO: '/brand/logo.svg',
        BRAND_FAVICON: '/brand/favicon.png',
    });
    assert.deepEqual(acme.branding, {
        name: 'Acme Meet',
        tagline: 'Team calls',
        logo: '/brand/logo.svg',
        favicon: '/brand/favicon.png',
    });
    assert.equal(acme.openGraph.title, 'Acme Meet');
    assert.equal(load({ BRAND_NAME: 'Acme', OG_SITE_NAME: 'Acme Inc' }).openGraph.siteName, 'Acme Inc');

    const branding = (logo: string, favicon: string) =>
        validateConfig({ ...config, branding: { ...config.branding, logo, favicon } });
    assert.deepEqual(branding('/brand/logo.svg', '/brand/favicon.png'), []);
    for (const value of ['https://cdn.example.com/logo.svg', '//evil.com/logo.svg', 'logo.svg']) {
        assert.equal(branding(value, '/brand/favicon.png').length, 1, value);
        assert.equal(branding('/brand/logo.svg', value).length, 1, value);
    }
});

test('validateConfig checks the analytics script URL and website ID when stats are enabled', () => {
    const stats = { enabled: true, src: 'https://stats.example.com/script.js', id: 'abc' };
    assert.deepEqual(validateConfig({ ...config, stats }), []);
    assert.deepEqual(validateConfig({ ...config, stats: { enabled: false, src: '', id: '' } }), []);
    assert.equal(validateConfig({ ...config, stats: { ...stats, src: 'javascript:alert(1)' } }).length, 1);
    assert.equal(validateConfig({ ...config, stats: { ...stats, id: '' } }).length, 1);
});

test('validateConfig checks the feedback survey URL and minimum time when feedback is on', () => {
    const feedback = { enabled: true, url: 'https://survey.example.com/s/abc?room={room}', minSeconds: 0 };
    assert.deepEqual(validateConfig({ ...config, feedback }), []);
    assert.deepEqual(validateConfig({ ...config, feedback: { ...feedback, url: '' } }), []);
    assert.equal(validateConfig({ ...config, feedback: { ...feedback, url: 'javascript:alert(1)' } }).length, 1);
    for (const minSeconds of [-1, 1.5]) {
        assert.equal(validateConfig({ ...config, feedback: { ...feedback, minSeconds } }).length, 1);
    }
    assert.deepEqual(validateConfig({ ...config, feedback: { enabled: false, url: 'x', minSeconds: -1 } }), []);
});

test('validateConfig checks the error reporting DSN and sample rate when a DSN is set', () => {
    const errorReporting = { ...config.errorReporting, dsn: 'https://key@errors.example.com/42', sampleRate: 1 };
    assert.deepEqual(validateConfig({ ...config, errorReporting }), []);
    assert.deepEqual(validateConfig({ ...config, errorReporting: { ...errorReporting, dsn: '', sampleRate: 5 } }), []);
    assert.equal(
        validateConfig({ ...config, errorReporting: { ...errorReporting, dsn: 'errors.example.com' } }).length,
        1,
    );
    assert.equal(
        validateConfig({ ...config, errorReporting: { ...errorReporting, dsn: 'https://errors.example.com/42' } })
            .length,
        1,
    );
    assert.equal(validateConfig({ ...config, errorReporting: { ...errorReporting, sampleRate: 1.5 } }).length, 1);
});

test('configWarnings flags risky production settings only', () => {
    const streaming = { ...config.streaming, enabled: true, allowedHosts: [] };
    const prod: Config = { ...config, isProd: true, trustProxy: false, streaming };
    assert.deepEqual(configWarnings({ ...prod, isProd: false }), []);
    const warnings = configWarnings(prod);
    assert.equal(warnings.length, 2);
    assert.match(warnings[0], /TRUST_PROXY/);
    assert.match(warnings[1], /STREAMING_ALLOWED_HOSTS/);
    const safe = { ...prod, trustProxy: 'loopback', streaming: { ...streaming, allowedHosts: ['live.twitch.tv'] } };
    assert.deepEqual(configWarnings(safe), []);
});
