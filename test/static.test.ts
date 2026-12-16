// SPDX-License-Identifier: AGPL-3.0-only
import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { mkdir, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises';
import http from 'node:http';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { config, fakeRoomService, rootDir, sourcePath, startServer } from './helpers.ts';
import type { FakeRoomService, TestServer } from './helpers.ts';

// The URL a module of public/js/ or shared/ is served at (`public/js/main.js` -> /js/main.js, or /js/main.ts).
const moduleUrl = (file: string) => `/${sourcePath(file).replace(/^public\//, '')}`;

let svc: FakeRoomService;
let server: TestServer;
let base: string;

before(async () => {
    svc = fakeRoomService();
    server = await startServer(config, { roomService: svc });
    base = server.base;
});

after(() => server.close());

test('GET /healthz', async () => {
    const res = await fetch(`${base}/healthz`);
    assert.equal(res.status, 200);
    assert.equal((await res.json()).status, 'ok');
});

test('serves index with security headers', async () => {
    const res = await fetch(`${base}/`);
    assert.equal(res.status, 200);
    const csp = res.headers.get('content-security-policy') ?? '';
    assert.match(
        csp,
        /connect-src 'self' ws:\/\/localhost:7880 http:\/\/localhost:7880 https:\/\/cdn\.longpipe\.dev blob:/,
    );
    assert.match(csp, /script-src 'self' blob: 'wasm-unsafe-eval'/);
    assert.ok((res.headers.get('permissions-policy') ?? '').includes('camera=(self)'));
    assert.match(csp, /frame-ancestors 'self'(;|$)/);
    assert.equal(res.headers.get('x-frame-options'), 'SAMEORIGIN');
    assert.equal(res.headers.get('x-powered-by'), null);
});

test('serves the index from a project under a hidden directory', async (t) => {
    const parent = await mkdtemp(path.join(tmpdir(), '.mirotalk-'));
    t.after(() => rm(parent, { recursive: true, force: true }));
    const rootDir = path.join(parent, 'project');
    const publicDir = path.join(rootDir, 'public');
    const html = '<!doctype html><title>Fixture lobby</title>';
    await mkdir(publicDir, { recursive: true });
    await writeFile(path.join(publicDir, 'index.html'), html);

    const app = await startServer({ ...config, rootDir, isProd: true }, { roomService: fakeRoomService() });
    t.after(() => app.close());
    const res = await fetch(`${app.base}/`);
    assert.equal(res.status, 200);
    assert.match(res.headers.get('content-type') ?? '', /^text\/html\b/);
    assert.equal(res.headers.get('cache-control'), 'public, max-age=3600');
    assert.equal(await res.text(), html);
});

test('EMBED_ALLOWED_ORIGINS lets those sites show the app in an iframe', async () => {
    const embed = { allowedOrigins: ['https://app.example.com/', 'http://localhost:8080'] };
    const embedServer = await startServer({ ...config, embed }, { roomService: fakeRoomService() });
    try {
        const res = await fetch(`${embedServer.base}/`);
        await res.arrayBuffer();
        assert.match(
            res.headers.get('content-security-policy') ?? '',
            /frame-ancestors 'self' https:\/\/app\.example\.com http:\/\/localhost:8080(;|$)/,
        );
        assert.equal(res.headers.get('x-frame-options'), null);
    } finally {
        await embedServer.close();
    }
});

test('serves emoji-mart with its data and translations, and allows only its stylesheet in the CSP', async () => {
    const res = await fetch(`${base}/vendor/emoji-mart.js`);
    assert.equal(res.status, 200);
    assert.match(res.headers.get('content-type') ?? '', /javascript/);
    // Inline styles are allowed only by hash: the hash of the stylesheet the picker injects.
    const css = JSON.parse((await res.text()).match(/^\$[\w$]+\$exports = (":host \{.*");$/m)?.[1] ?? '');
    const hash = createHash('sha256').update(css).digest('base64');
    const csp = (await fetch(`${base}/`)).headers.get('content-security-policy') ?? '';
    assert.match(csp, new RegExp(`style-src 'self' 'sha256-${hash.replace(/[+/]/g, '\\$&')}';`));

    const data = await (await fetch(`${base}/vendor/emoji-mart/data.json`)).json();
    assert.ok(data.categories.length && Object.keys(data.emojis).length > 1000);
    for (const lng of [
        'ar',
        'de',
        'es',
        'fr',
        'hi',
        'it',
        'ja',
        'ko',
        'nl',
        'pl',
        'pt',
        'ru',
        'tr',
        'uk',
        'vi',
        'zh',
    ]) {
        const i18n = await fetch(`${base}/vendor/emoji-mart/i18n/${lng}.json`);
        assert.equal(i18n.status, 200, lng);
        assert.ok((await i18n.json()).search, lng);
    }
});

test('serves livekit-client bundle', async () => {
    const res = await fetch(`${base}/vendor/livekit-client.umd.js`);
    assert.equal(res.status, 200);
    assert.match(res.headers.get('content-type') ?? '', /javascript/);
    assert.ok((await res.arrayBuffer()).byteLength > 0);
});

test('resolves the LiveKit vendor bundle through a hidden checkout path', async (t) => {
    const parent = await mkdtemp(path.join(tmpdir(), '.mirotalk-vendor-'));
    t.after(() => rm(parent, { recursive: true, force: true }));
    const checkout = path.join(parent, 'project');
    await symlink(rootDir, checkout, 'junction');

    // Run the real endpoint assertion with the SDK resolved through the hidden path, without copying node_modules.
    const env = { ...process.env };
    delete env.NODE_TEST_CONTEXT;
    const result = spawnSync(
        process.execPath,
        [
            '--preserve-symlinks',
            '--preserve-symlinks-main',
            '--test',
            '--test-reporter=tap',
            '--test-name-pattern=^serves livekit-client bundle$',
            path.join(checkout, 'test/static.test.ts'),
        ],
        { env, encoding: 'utf8' },
    );
    assert.ifError(result.error);
    assert.equal(result.status, 0, result.stdout + result.stderr);
    assert.match(result.stdout, /^# pass 1$/m);
});

test('serves the QR encoder as a self-contained ES module', async () => {
    const res = await fetch(`${base}/vendor/uqr.js`);
    assert.equal(res.status, 200);
    assert.match(res.headers.get('content-type') ?? '', /javascript/);
    const source = await res.text();
    assert.match(source, /export\s*{[^}]*\brenderSVG\b/);
    assert.doesNotMatch(source, /^\s*import\s/m);
});

test('serves the longpipe effects SDK with every import resolvable by the browser', async () => {
    const seen = new Set<string>();
    const visit = async (url: string): Promise<void> => {
        if (seen.has(url)) return;
        seen.add(url);
        const res = await fetch(`${base}${url}`);
        assert.equal(res.status, 200, url);
        assert.match(res.headers.get('content-type') ?? '', /javascript/, url);
        const code = await res.text();
        for (const [, spec] of code.matchAll(/(?:from|import)\s*\(?\s*["']([^"']+)["']/g)) {
            assert.ok(/^[./]/.test(spec), `bare import "${spec}" in ${url}`);
            await visit(new URL(spec, `http://x${url}`).pathname);
        }
    };
    await visit('/vendor/longpipe-livekit.js');
    assert.ok(seen.has('/vendor/longpipe/index.js'));
    assert.ok(seen.has('/vendor/longpipe/audio.js'));
});

test('serves every virtual background image and thumbnail', async () => {
    const source = await (await fetch(`${base}${moduleUrl('public/js/features/media/effects.js')}`)).text();
    const ids = [...source.matchAll(/\{ id: ['"]([^'"]+)['"] \}/g)].map((m) => m[1]);
    assert.ok(ids.length >= 6);
    for (const id of ids) {
        for (const url of [`/images/backgrounds/${id}.jpg`, `/images/backgrounds/thumbs/${id}.jpg`]) {
            const res = await fetch(`${base}${url}`);
            assert.equal(res.status, 200, url);
            assert.match(res.headers.get('content-type') ?? '', /image\/jpeg/, url);
        }
    }
});

test('serves client ES modules and shared modules', async () => {
    for (const file of ['public/js/main.js', 'shared/constants.js', 'shared/room-meta.js'].map(moduleUrl)) {
        const res = await fetch(`${base}${file}`);
        assert.equal(res.status, 200, file);
        assert.match(res.headers.get('content-type') ?? '', /javascript/, file);
    }
});

test('unknown API route returns JSON 404', async () => {
    for (const url of ['/api/nope', '/api/host/nope']) {
        const res = await fetch(`${base}${url}`, { method: 'POST' });
        assert.equal(res.status, 404, url);
        assert.equal((await res.json()).error, 'Not found');
    }
});

test('serves every stylesheet and script referenced by index.html', async () => {
    const html = await (await fetch(`${base}/`)).text();
    const assets = [...html.matchAll(/(?:href|src)="(\/[^"]+\.(?:css|js|ts))"/g)].map((m) => m[1]);
    assert.ok(assets.filter((a) => a.endsWith('.css')).length > 1);
    for (const asset of assets) {
        const res = await fetch(`${base}${asset}`);
        assert.equal(res.status, 200, asset);
    }
});

// A JPEG's width and height are in its start-of-frame segment (markers C0-CF, except C4, C8 and CC).
function jpegSize(jpg: Buffer): string {
    for (let i = 2; i + 8 < jpg.length; i += 2 + jpg.readUInt16BE(i + 2)) {
        const marker = jpg.readUInt8(i + 1);
        if (marker >= 0xc0 && marker <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(marker)) {
            return `${jpg.readUInt16BE(i + 7)}x${jpg.readUInt16BE(i + 5)}`;
        }
    }
    return '';
}

test('the app is installable: linked manifest with its icons and screenshots, the service worker and its offline page', async () => {
    const html = await (await fetch(`${base}/`)).text();
    assert.ok(html.includes('<link rel="manifest" href="/manifest.webmanifest" />'));
    const appleIcon = html.match(/<link rel="apple-touch-icon" href="([^"]+)"/)?.[1] ?? '';

    const res = await fetch(`${base}/manifest.webmanifest`);
    assert.equal(res.status, 200);
    assert.match(res.headers.get('content-type') ?? '', /^application\/manifest\+json/);
    const manifest = await res.json();
    // The lobby, also when / is the home page (LANDING_ENABLED).
    assert.equal(manifest.start_url, '/?room=');
    assert.equal(manifest.display, 'standalone');
    // Installing needs a 192px and a 512px icon; Android crops "maskable" ones to its own shape.
    const sizes = new Set();
    for (const { src, sizes: size, type, purpose } of [
        ...manifest.icons,
        { src: appleIcon, sizes: '180x180', type: 'image/png' },
    ]) {
        const icon = await fetch(`${base}${src}`);
        assert.equal(icon.status, 200, src);
        assert.equal((icon.headers.get('content-type') ?? '').split(';')[0], type, src);
        if (type !== 'image/png') continue;
        // A PNG's width and height are in its IHDR chunk.
        const png = Buffer.from(await icon.arrayBuffer());
        assert.equal(`${png.readUInt32BE(16)}x${png.readUInt32BE(20)}`, size, src);
        sizes.add(`${size} ${purpose || 'any'}`);
    }
    for (const want of ['192x192 any', '512x512 any', '512x512 maskable']) assert.ok(sizes.has(want), want);
    // Screenshots make the install dialog richer: wide ones (landscape) on desktop, narrow ones (portrait) on phones.
    const formFactors = new Set();
    for (const { src, sizes: size, type, form_factor: formFactor } of manifest.screenshots) {
        const shot = await fetch(`${base}${src}`);
        assert.equal(shot.status, 200, src);
        assert.equal((shot.headers.get('content-type') ?? '').split(';')[0], type, src);
        assert.equal(jpegSize(Buffer.from(await shot.arrayBuffer())), size, src);
        const [width = 0, height = 0] = size.split('x').map(Number);
        assert.equal(formFactor, width > height ? 'wide' : 'narrow', src);
        formFactors.add(formFactor);
    }
    assert.deepEqual([...formFactors].sort(), ['narrow', 'wide']);

    const sw = await fetch(`${base}/sw.js`);
    assert.equal(sw.status, 200);
    assert.match(sw.headers.get('content-type') ?? '', /javascript/);
    assert.equal(sw.headers.get('cache-control'), 'no-cache');
    // Everything the offline page needs is cached when the service worker installs, so it must exist.
    const source = await sw.text();
    // Served as the TypeScript compiler prints it: strings may be in either quotes.
    const offlinePage = source.match(/OFFLINE_PAGE = ['"]([^'"]+)['"]/)?.[1] ?? '';
    const list = source.match(/OFFLINE_ASSETS = \[([^\]]+)\]/)?.[1] ?? '';
    const assets = [offlinePage, ...[...list.matchAll(/['"](\/[^'"]+)['"]/g)].map((m) => m[1])];
    const offline = await (await fetch(`${base}${offlinePage}`)).text();
    for (const [, url] of offline.matchAll(/(?:href|src)="(\/[^"]+)"/g)) assert.ok(assets.includes(url), url);
    for (const url of assets) assert.equal((await fetch(`${base}${url}`)).status, 200, url);
});

test('in production, app modules are checked on every load (no mixed releases) and other files are cached', async () => {
    const prod = await startServer({ ...config, isProd: true }, { roomService: fakeRoomService() });
    try {
        for (const url of ['public/js/main.js', 'shared/constants.js'].map(moduleUrl)) {
            const res = await fetch(`${prod.base}${url}`);
            assert.equal(res.status, 200, url);
            assert.equal(res.headers.get('cache-control'), 'no-cache', url);
            const etag = res.headers.get('etag');
            assert.ok(etag, url);
            // Not fetch(): with If-None-Match it also sends "Cache-Control: no-cache", which a browser revalidating
            // its own cached copy doesn't.
            const status = await new Promise((resolve, reject) =>
                http
                    .get(`${prod.base}${url}`, { headers: { 'If-None-Match': etag } }, (r) => {
                        r.resume();
                        resolve(r.statusCode);
                    })
                    .on('error', reject),
            );
            assert.equal(status, 304, url);
        }
        const css = await fetch(`${prod.base}/css/base.css`);
        assert.equal(css.headers.get('cache-control'), 'public, max-age=3600');
        assert.equal((await fetch(`${prod.base}/js/missing.js`)).status, 404);
    } finally {
        await prod.close();
    }
});

test('injects the analytics script and allows its origin in the CSP when stats are enabled', async () => {
    const stats = { enabled: true, src: 'https://stats.example.com/script.js', id: 'site-"id' };
    const statsServer = await startServer({ ...config, stats }, { roomService: fakeRoomService() });
    try {
        const pages: [string, number][] = [
            ['/', 200],
            ['/index.html', 200],
            ['/some/unknown/page', 404],
        ];
        for (const [url, status] of pages) {
            const res = await fetch(`${statsServer.base}${url}`);
            assert.equal(res.status, status, url);
            const html = await res.text();
            assert.ok(
                html.includes(
                    '<script defer src="https://stats.example.com/script.js" data-website-id="site-&quot;id" ' +
                        'data-exclude-search="true" data-exclude-hash="true"></script>',
                ),
                url,
            );
            const csp = res.headers.get('content-security-policy') ?? '';
            assert.match(csp, /script-src [^;]*https:\/\/stats\.example\.com/);
            assert.match(csp, /connect-src [^;]*https:\/\/stats\.example\.com/);
        }
    } finally {
        await statsServer.close();
    }
    const html = await (await fetch(`${base}/`)).text();
    assert.ok(!html.includes('data-website-id'));
});

test('LANDING_ENABLED makes / the home page, with link previews; invite links still open the lobby', async () => {
    const isLanding = (html: string) => html.includes('/js/landing.ts');
    const marksHome = (html: string) => html.includes('<body data-home>');
    const lobby = await (await fetch(`${base}/`)).text();
    assert.ok(!isLanding(lobby));
    assert.ok(!marksHome(lobby));
    assert.equal((await fetch(`${base}/landing.html`)).status, 404);

    const openGraph = { ...config.openGraph, enabled: true, title: 'Acme Meet' };
    const landingServer = await startServer(
        { ...config, landing: { enabled: true, snow: true }, openGraph },
        { roomService: fakeRoomService() },
    );
    try {
        const home = await (await fetch(`${landingServer.base}/?lang=de`)).text();
        assert.ok(isLanding(home));
        assert.ok(home.includes('<meta property="og:title" content="Acme Meet" />'));
        for (const url of ['/?room=team-sync', '/?room=', '/index.html']) {
            const res = await fetch(`${landingServer.base}${url}`);
            assert.equal(res.status, 200, url);
            const html = await res.text();
            assert.ok(!isLanding(html), url);
            // So leaving a meeting goes back to the home page.
            assert.ok(marksHome(html), url);
        }
        const direct = await fetch(`${landingServer.base}/landing.html`);
        assert.equal(direct.status, 404);
        assert.ok(!isLanding(await direct.text()));
    } finally {
        await landingServer.close();
    }
});

test('LANDING_SNOW=false marks the home page so it leaves out the winter snow', async () => {
    const snowOff = 'data-snow="off"';
    const landing = { enabled: true, snow: true };
    const withSnow = await startServer({ ...config, landing }, { roomService: fakeRoomService() });
    const withoutSnow = await startServer(
        { ...config, landing: { ...landing, snow: false } },
        { roomService: fakeRoomService() },
    );
    try {
        assert.ok(!(await (await fetch(`${withSnow.base}/`)).text()).includes(snowOff));
        assert.ok((await (await fetch(`${withoutSnow.base}/`)).text()).includes(snowOff));
    } finally {
        await withSnow.close();
        await withoutSnow.close();
    }
});

test('adds Open Graph tags with absolute URLs, from OG_URL or the request, and serves the default image', async () => {
    const defaultServer = await startServer(
        { ...config, openGraph: { ...config.openGraph, enabled: true } },
        { roomService: fakeRoomService() },
    );
    const openGraph = {
        enabled: true,
        url: '',
        siteName: 'Acme Meet',
        title: 'Acme "Meet"',
        description: 'Meetings <for> everyone',
        image: '/images/brand/yfm-webinar-logo.png',
        imageAlt: 'Acme',
        twitterSite: '@acme',
    };
    const ogServer = await startServer({ ...config, openGraph }, { roomService: fakeRoomService() });
    const brandedServer = await startServer(
        { ...config, openGraph: { ...openGraph, url: 'https://meet.acme.com/', image: 'https://cdn.acme.com/og.png' } },
        { roomService: fakeRoomService() },
    );
    try {
        const defaults = await (await fetch(`${defaultServer.base}/?room=secret-room`)).text();
        assert.ok(defaults.includes('<meta property="og:title" content="YFM Webinar" />'));
        assert.ok(
            defaults.includes(
                `<meta property="og:image" content="${defaultServer.base}/images/brand/yfm-webinar-logo.png" />`,
            ),
        );
        assert.ok(!defaults.includes('og:description'));
        assert.ok(defaults.includes('<meta name="description" content="YFM Webinar" />'));

        const html = await (await fetch(`${ogServer.base}/?room=secret-room`)).text();
        assert.ok(html.includes(`<meta property="og:url" content="${ogServer.base}/" />`));
        assert.ok(
            html.includes(`<meta property="og:image" content="${ogServer.base}/images/brand/yfm-webinar-logo.png" />`),
        );
        assert.ok(html.includes('<meta property="og:title" content="Acme &quot;Meet&quot;" />'));
        assert.ok(html.includes('<meta name="twitter:description" content="Meetings &lt;for&gt; everyone" />'));
        assert.ok(html.includes('<meta name="twitter:card" content="summary_large_image" />'));
        assert.ok(html.includes('<meta name="twitter:site" content="@acme" />'));
        assert.ok(!html.includes('secret-room'));
        const image = await fetch(`${ogServer.base}/images/brand/yfm-webinar-logo.png`);
        assert.equal(image.status, 200);
        assert.equal(image.headers.get('content-type'), 'image/png');

        const branded = await (await fetch(`${brandedServer.base}/`)).text();
        assert.ok(branded.includes('<meta property="og:url" content="https://meet.acme.com/" />'));
        assert.ok(branded.includes('<meta property="og:image" content="https://cdn.acme.com/og.png" />'));
    } finally {
        await defaultServer.close();
        await ogServer.close();
        await brandedServer.close();
    }
    assert.ok(!(await (await fetch(`${base}/`)).text()).includes('og:title'));
});

test('BRAND_* puts your name, tagline and logo in the pages and the installable app, and nothing else changes', async () => {
    const branding = {
        name: 'Acme <Meet> $1',
        tagline: 'Team calls',
        logo: '/images/brand/logo.png',
        favicon: '/images/brand/favicon.png',
    };
    const brandedServer = await startServer({ ...config, branding }, { roomService: fakeRoomService() });
    const untagged = await startServer(
        { ...config, branding: { name: '', tagline: '', logo: '', favicon: '' } },
        { roomService: fakeRoomService() },
    );
    try {
        const html = await (await fetch(`${brandedServer.base}/?room=team`)).text();
        assert.ok(html.includes('<title data-brand="name">Acme &lt;Meet&gt; $1</title>'));
        assert.ok(html.includes('<meta name="application-name" content="Acme &lt;Meet&gt; $1" />'));
        assert.ok(html.includes('<meta name="apple-mobile-web-app-title" content="Acme &lt;Meet&gt; $1" />'));
        assert.ok(html.includes('<meta name="description" content="Acme &lt;Meet&gt; $1 - Team calls" />'));
        assert.ok(html.includes('<span class="sr-only" data-brand="name">Acme &lt;Meet&gt; $1</span>'));
        // Not translated, so i18n doesn't put the default tagline back.
        assert.ok(html.includes('<p class="muted" data-brand="tagline">Team calls</p>'));
        assert.ok(html.includes('<link rel="icon" href="/images/brand/favicon.png" />'));
        assert.ok(html.includes('<link rel="apple-touch-icon" href="/images/brand/favicon.png" />'));
        assert.match(html, /data-brand-logo\s+src="\/images\/brand\/logo\.png"/);
        assert.ok(!/MiroTalk|favicon\.svg|lobby:tagline|common:description/.test(html));

        const offline = await fetch(`${brandedServer.base}/offline.html`);
        assert.equal(offline.headers.get('content-type'), 'text/html; charset=utf-8');
        const offlineHtml = await offline.text();
        assert.ok(offlineHtml.includes('<title data-brand="name">Acme &lt;Meet&gt; $1</title>'));
        assert.match(offlineHtml, /data-brand-icon[\s\S]*?src="\/images\/brand\/favicon\.png"/);
        assert.ok(offlineHtml.includes('data-i18n="common:offline.title"'));

        const manifest = await fetch(`${brandedServer.base}/manifest.webmanifest`);
        assert.equal(manifest.headers.get('content-type'), 'application/manifest+json; charset=utf-8');
        const app = await manifest.json();
        assert.equal(app.name, 'Acme <Meet> $1');
        assert.equal(app.short_name, 'Acme <Meet> $1');
        assert.deepEqual(app.icons, [
            { src: '/images/brand/favicon.png', sizes: 'any', type: 'image/png', purpose: 'any' },
        ]);
        assert.equal(app.start_url, '/?room=');

        // An empty tagline is left out; the rest stays YFM Webinar's.
        const plain = await (await fetch(`${untagged.base}/`)).text();
        assert.ok(!plain.includes('data-brand="tagline"'));
        assert.ok(plain.includes('<title data-brand="name">YFM Webinar</title>'));
        assert.ok(plain.includes('href="/images/brand/yfm-webinar-icon.png"'));
    } finally {
        await brandedServer.close();
        await untagged.close();
    }
    const upstream = await (await fetch(`${base}/`)).text();
    assert.match(upstream, /data-brand-logo\s+src="\/images\/brand\/yfm-webinar-logo\.png"/);
    assert.ok(upstream.includes('data-i18n="lobby:tagline"'));
    assert.equal((await (await fetch(`${base}/manifest.webmanifest`)).json()).name, 'YFM Webinar');
});

test('BRAND_* on the home page names the site and applies the separate logo and favicon', async () => {
    const branding = {
        name: 'Acme Meet',
        tagline: 'Team calls',
        logo: '/brand/logo.svg',
        favicon: '/brand/favicon.png',
    };
    const landing = { enabled: true, snow: false };
    const homeServer = await startServer({ ...config, landing, branding }, { roomService: fakeRoomService() });
    try {
        const home = await (await fetch(`${homeServer.base}/`)).text();
        assert.ok(home.includes('/js/landing.ts'));
        assert.ok(home.includes('<title data-brand="title">Acme Meet - Team calls</title>'));
        assert.ok(home.includes('<meta name="apple-mobile-web-app-title" content="Acme Meet" />'));
        assert.equal(home.match(/<span class="sr-only" data-brand="name">Acme Meet<\/span>/g)?.length, 2);
        assert.equal(home.match(/data-brand-logo\s+src="\/brand\/logo\.svg"/g)?.length, 2);
        assert.ok(home.includes('<link rel="icon" href="/brand/favicon.png" />'));
        assert.ok(!/brand-accent|favicon\.svg|landing:title/.test(home));
        // Still valid markup around the names, and LANDING_SNOW still applies.
        assert.ok(home.includes('<span class="sr-only" data-brand="name">Acme Meet</span>\n                </a>'));
        assert.ok(home.includes('data-snow="off"'));
        assert.ok(home.includes('data-i18n="[content]landing:description"'));
        assert.ok(home.includes('Run YFM Webinar on your own servers'));
        assert.ok(home.includes('href="https://github.com/miroslavpejic85/mirotalk-lk"'));
        const footer = home.match(/<footer\b[\s\S]*?<\/footer>/)?.[0] ?? '';
        assert.ok(footer.includes('WEBMEDIA</a>. All'));
        assert.ok(!/Powered by|LiveKit|Source code|AGPL-3\.0|Miroslav Pejic/.test(footer));
    } finally {
        await homeServer.close();
    }
});
