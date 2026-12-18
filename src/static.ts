// SPDX-License-Identifier: AGPL-3.0-only
// Serves the web app: public/, shared/, the browser builds of npm packages the client uses (/vendor/...) and
// index.html for every other path.
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import express from 'express';
import { brandManifest, brandPage, isBranded } from './services/branding.ts';
import { injectOpenGraph, requestOrigin } from './services/open-graph.ts';
import { injectStats, statsOrigin } from './services/stats.ts';
import { createTypeScriptModules } from './ts-modules.ts';
import type { Express, Request, Response } from 'express';
import type { Config } from './config.ts';
import type { WhiteboardBundle } from './services/whiteboard-bundle.ts';

const require = createRequire(import.meta.url);

const LONGPIPE_VENDOR = '/vendor/longpipe';

// Self-contained ES module builds of i18next and its browser plugins (see public/js/common/i18n.ts).
const I18NEXT_VENDOR = {
    'i18next.js': 'i18next',
    'i18next-http-backend.js': 'i18next-http-backend',
    'i18next-browser-languagedetector.js': 'i18next-browser-languagedetector',
};

const packageDir = (name: string): string => path.dirname(require.resolve(`${name}/package.json`));
const modulePath = (name: string): string => fileURLToPath(import.meta.resolve(name));

export const emojiMartModule = (): string => path.join(packageDir('emoji-mart'), 'dist/module.js');

// emoji-mart (the chat's emoji picker) puts its stylesheet in an inline <style> in the picker's shadow root.
// The CSP allows exactly that stylesheet by its hash, so styles stay 'self' otherwise.
export function readEmojiMartStyleHash(moduleFile: string = emojiMartModule()): string {
    const source = fs.readFileSync(moduleFile, 'utf8');
    const literal = source.match(/^\$[\w$]+\$exports = (":host \{.*");$/m)?.[1];
    if (!literal) throw new Error(`emoji-mart's stylesheet wasn't found in ${moduleFile}`);
    return `'sha256-${createHash('sha256')
        .update(JSON.parse(literal) as string)
        .digest('base64')}'`;
}

// The analytics settings, if they're on and valid.
export const statsFor = (config: Pick<Config, 'stats'>): Config['stats'] | null =>
    config.stats?.enabled && statsOrigin(config.stats.src) ? config.stats : null;

// @longpipe/livekit imports `longpipe` by bare specifier; there's no bundler, so point it at the vendored files.
function readLongpipeLivekit(): string {
    return fs
        .readFileSync(modulePath('@longpipe/livekit'), 'utf8')
        .replace(
            /(from\s*["'])longpipe(\/audio)?(["'])/g,
            (_m: string, pre: string, sub: string | undefined, post: string) =>
                `${pre}${LONGPIPE_VENDOR}/${sub ? 'audio' : 'index'}.js${post}`,
        );
}

// For server-selected files, Express should apply its dotfile check within the asset directory.
function sendAsset(res: Response, file: string, maxAge: string | number): void {
    res.sendFile(path.basename(file), { root: path.dirname(file), maxAge });
}

// A page (index.html, landing.html), with the analytics and link preview tags when they're on and any `edit` of
// its own (the template is cached in production; the Open Graph URLs are filled in per request unless OG_URL is set).
function createPage(config: Config, file: string, edit?: (html: string) => string) {
    const stats = statsFor(config);
    const openGraph = config.openGraph?.enabled ? config.openGraph : null;
    let template: string | null = null;
    return (req: Request, res: Response, cacheSeconds = 0): void => {
        if (!stats && !openGraph && !edit) {
            sendAsset(res, file, cacheSeconds * 1000);
            return;
        }
        const read = () => {
            const source = fs.readFileSync(file, 'utf8');
            return injectStats(edit ? edit(source) : source, stats);
        };
        const html = template ?? read();
        if (config.isProd) template = html;
        const page = openGraph ? injectOpenGraph(html, openGraph, requestOrigin(req, openGraph)) : html;
        res.set('Cache-Control', `public, max-age=${cacheSeconds}`);
        res.type('html').send(page);
    };
}

// LANDING_ENABLED: the meeting page knows there's a home page to go back to once you leave a meeting.
const withHome = (html: string): string => html.replace('<body>', '<body data-home>');

// LANDING_SNOW=false: the home page's script (js/landing.ts) leaves out the winter snow.
const withoutSnow = (html: string): string =>
    html.replace('<body class="landing"', '<body class="landing" data-snow="off"');

type Edit = (text: string) => string;

// The edits that apply, one after the other, or undefined for none.
function edits(...list: (Edit | null)[]): Edit | undefined {
    const apply = list.filter((edit) => edit !== null);
    return apply.length ? (text) => apply.reduce((result, edit) => edit(result), text) : undefined;
}

// A file of public/ sent with `edit` applied (read once in production), cached like the other files of public/.
function createEditedFile(config: Config, file: string, type: string, edit: Edit) {
    let cached: string | null = null;
    return (req: Request, res: Response): void => {
        const text = cached ?? edit(fs.readFileSync(file, 'utf8'));
        if (config.isProd) cached = text;
        res.set('Cache-Control', `public, max-age=${config.isProd ? 3600 : 0}`);
        res.type(type).send(text);
    };
}

// The browser builds of npm packages, cached for a week in production (an hour for files without a version or
// content hash in their URL).
function mountVendor(
    app: Express,
    { config, whiteboard }: { config: Config; whiteboard: WhiteboardBundle | null },
): void {
    const maxAge = (prod: string) => (config.isProd ? prod : 0);
    const longpipeLivekit = readLongpipeLivekit();
    const emojiMartData = packageDir('@emoji-mart/data');

    // The client SDK, and its worker that encrypts and decrypts media and data in end-to-end encrypted meetings.
    for (const file of ['livekit-client.umd.js', 'livekit-client.e2ee.worker.js']) {
        app.get(`/vendor/${file}`, (req, res) =>
            sendAsset(res, path.join(path.dirname(require.resolve('livekit-client')), file), maxAge('7d')),
        );
    }
    // Video effects & noise suppression (https://github.com/sb2702/longpipe), loaded on demand by the client.
    app.get('/vendor/longpipe-livekit.js', (req, res) => {
        res.type('text/javascript');
        if (config.isProd) res.set('Cache-Control', 'public, max-age=604800');
        res.send(longpipeLivekit);
    });
    app.use(
        LONGPIPE_VENDOR,
        express.static(path.dirname(require.resolve('longpipe')), { maxAge: maxAge('7d'), index: false }),
    );
    for (const [file, pkg] of Object.entries(I18NEXT_VENDOR)) {
        const moduleFile = modulePath(pkg);
        app.get(`/vendor/${file}`, (req, res) => sendAsset(res, moduleFile, maxAge('7d')));
    }
    // Self-contained ES module QR encoder for the share card (see public/js/features/invite/share-card.ts).
    const uqrModule = modulePath('uqr');
    app.get('/vendor/uqr.js', (req, res) => sendAsset(res, uqrModule, maxAge('7d')));
    // The chat's emoji picker (https://github.com/missive/emoji-mart), loaded when it's first opened, with its
    // emoji data and translations served from here rather than its CDN.
    const emojiMart = emojiMartModule();
    app.get('/vendor/emoji-mart.js', (req, res) => sendAsset(res, emojiMart, maxAge('7d')));
    app.get('/vendor/emoji-mart/data.json', (req, res) =>
        sendAsset(res, path.join(emojiMartData, 'sets/15/native.json'), maxAge('7d')),
    );

    app.use(
        '/vendor/emoji-mart/i18n',
        express.static(path.join(emojiMartData, 'i18n'), { maxAge: maxAge('7d'), index: false }),
    );
    // The whiteboard (Excalidraw), bundled when it's first opened, with its stylesheet and fonts served from here
    // rather than its CDN (the page sets window.EXCALIDRAW_ASSET_PATH). Chunk names carry a content hash.
    if (whiteboard) {
        const excalidrawDist = path.dirname(modulePath('@excalidraw/excalidraw'));
        app.get('/vendor/whiteboard/*file', async (req, res) => {
            const name = req.params.file.join('/');
            const contents = await whiteboard.file(name);
            if (!contents) {
                res.sendStatus(404);
                return;
            }
            res.type('text/javascript');
            const seconds = name.startsWith('chunks/') ? 604800 : 3600;
            if (config.isProd) res.set('Cache-Control', `public, max-age=${seconds}`);
            res.send(contents);
        });
        app.get('/vendor/excalidraw/index.css', (req, res) =>
            sendAsset(res, path.join(excalidrawDist, 'index.css'), maxAge('1h')),
        );
        app.use(
            '/vendor/excalidraw/fonts',
            express.static(path.join(excalidrawDist, 'fonts'), { maxAge: maxAge('7d'), index: false }),
        );
    }
}

// `whiteboard` is the whiteboard bundle (services/whiteboard-bundle.ts), or null when it's turned off.
export function mountStatic(
    app: Express,
    { config, whiteboard }: { config: Config; whiteboard: WhiteboardBundle | null },
): void {
    const publicDir = path.join(config.rootDir, 'public');
    const maxAge = (prod: string) => (config.isProd ? prod : 0);
    const branding = isBranded(config.branding) ? config.branding : null;
    const brand = branding && ((html: string) => brandPage(html, branding));
    const sendIndex = createPage(
        config,
        path.join(publicDir, 'index.html'),
        edits(config.landing.enabled ? withHome : null, brand),
    );
    const landingFile = path.join(publicDir, 'landing.html');
    const sendLanding = config.landing.enabled
        ? createPage(config, landingFile, edits(config.landing.snow ? null : withoutSnow, brand))
        : null;
    // The app's modules (public/js and shared/) import each other by path, with no content hash in their URLs. Kept
    // in the browser's cache, a page could mix files from two releases: after an update, an old cached module may
    // import a file that was moved or renamed, and the app wouldn't start. So browsers check every module on each
    // load; unchanged ones only cost a "304 Not Modified" (ETag).
    const appModules = {
        cacheControl: false,
        setHeaders: (res: Response) => res.set('Cache-Control', 'no-cache'),
    };

    // TypeScript modules are served as JavaScript (see ts-modules.ts), the same way.
    const typescript = createTypeScriptModules({ sourceMaps: !config.isProd });

    mountVendor(app, { config, whiteboard });
    app.use('/shared', typescript.serve(path.join(config.rootDir, 'shared')));
    app.use('/shared', express.static(path.join(config.rootDir, 'shared'), appModules));
    app.use('/js', typescript.serve(path.join(publicDir, 'js')));
    app.use('/js', express.static(path.join(publicDir, 'js'), { ...appModules, index: false }));
    // With LANDING_ENABLED, / is the home page; a room in the URL (an invite link, or the home page's buttons)
    // opens the lobby. The page has a single address, /, and nothing at /landing.html.
    app.get('/', (req, res) => {
        const send = sendLanding && req.query.room === undefined ? sendLanding : sendIndex;
        send(req, res, config.isProd ? 3600 : 0);
    });
    app.get('/index.html', (req, res) => sendIndex(req, res, config.isProd ? 3600 : 0));
    app.get('/landing.html', (req, res) => sendIndex(req, res.status(404)));
    // The service worker (installable app) is never cached, so browsers pick up a new version on the next visit.
    // Its URL stays /sw.js: a browser keeps the worker it installed from there.
    app.get('/sw.js', (req, res, next) => typescript.send(res, path.join(publicDir, 'sw.ts')).catch(next));
    // The support widget, for other sites to add with <script src=".../widget.js">: a classic script that any site
    // may load (by default the browser's Cross-Origin-Resource-Policy keeps the app's files to this site).
    app.get('/widget.js', (req, res, next) => {
        res.set('Cross-Origin-Resource-Policy', 'cross-origin');
        typescript.send(res, path.join(publicDir, 'js', 'widget.ts'), { script: true }).catch(next);
    });
    // BRAND_*: the offline page and the installable app's name and icon, like the meeting page.
    if (branding && brand) {
        app.get('/offline.html', createEditedFile(config, path.join(publicDir, 'offline.html'), 'html', brand));
        app.get(
            '/manifest.webmanifest',
            createEditedFile(
                config,
                path.join(publicDir, 'manifest.webmanifest'),
                'application/manifest+json',
                (json) => brandManifest(json, branding),
            ),
        );
    }
    app.use(express.static(publicDir, { maxAge: maxAge('1h'), index: false }));
    app.use((req, res) => sendIndex(req, res.status(404)));
}
