// SPDX-License-Identifier: AGPL-3.0-only
// The service worker that makes the app installable (see manifest.webmanifest and js/features/pwa/pwa.ts). Meetings need the
// network, so nothing is served from the cache while online: requests go to the network as before, and when a
// page can't be loaded the offline page (offline.html) is shown instead of the browser's error page.
// The cache only holds that page and what it needs, plus the UI translations used last (common.json), so it
// speaks the user's language.
// Bump VERSION whenever a file in OFFLINE_ASSETS changes or the list itself does. The server sends this file
// with no-cache, so browsers compare it byte for byte on every visit: changing VERSION is what makes them install
// the new worker, which fetches the offline files again (bypassing the HTTP cache) into a new cache and drops the
// old one. The app's own modules aren't listed: meetings need the network, so they're never served offline.
const VERSION = 3;
const CACHE = `mirotalk-lk-offline-v${VERSION}`;
const OFFLINE_PAGE = '/offline.html';
const OFFLINE_ASSETS = [
    OFFLINE_PAGE,
    '/css/base.css',
    '/css/offline.css',
    '/js/theme-init.ts',
    '/js/offline.ts',
    '/images/brand/yfm-webinar-icon.png',
    '/locales/en/common.json',
];
const TRANSLATIONS = /^\/locales\/[\w-]+\/common\.json$/;

// This classic script runs as the service worker (public/js/features/pwa/pwa.ts registers it as one), so its global
// scope is a ServiceWorkerGlobalScope; TypeScript's worker library only knows it's some worker's.
function serviceWorkerScope(scope: WorkerGlobalScope): ServiceWorkerGlobalScope {
    if ('registration' in scope && 'clients' in scope) return scope as ServiceWorkerGlobalScope;
    throw new Error('sw.js runs as a service worker');
}
const sw = serviceWorkerScope(self);

sw.addEventListener('install', (event) => {
    event.waitUntil(
        caches
            .open(CACHE)
            .then((cache) => cache.addAll(OFFLINE_ASSETS.map((url) => new Request(url, { cache: 'reload' }))))
            .then(() => sw.skipWaiting()),
    );
});

sw.addEventListener('activate', (event) => {
    event.waitUntil(
        (async () => {
            const names = await caches.keys();
            await Promise.all(names.filter((name) => name !== CACHE).map((name) => caches.delete(name)));
            // Pages start loading while the worker starts up, rather than after.
            await sw.registration.navigationPreload?.enable();
            await sw.clients.claim();
        })(),
    );
});

async function navigate(event: FetchEvent): Promise<Response> {
    try {
        // The navigation preload response (typed `any` by the DOM library), or undefined without one.
        const preloaded = (await event.preloadResponse) as Response | undefined;
        return preloaded || (await fetch(event.request));
    } catch {
        return (await caches.match(OFFLINE_PAGE)) || Response.error();
    }
}

// Network first; a fresh copy is kept for when the network is gone. The worker is kept alive until it's saved.
async function networkThenCache(event: FetchEvent): Promise<Response> {
    const { request } = event;
    try {
        const response = await fetch(request);
        if (response.ok) {
            const copy = response.clone();
            event.waitUntil(
                caches
                    .open(CACHE)
                    .then((cache) => cache.put(request, copy))
                    .catch(() => {}),
            );
        }
        return response;
    } catch (err) {
        const cached = await caches.match(request, { ignoreSearch: true });
        if (cached) return cached;
        throw err;
    }
}

sw.addEventListener('fetch', (event) => {
    const { request } = event;
    if (request.method !== 'GET') return;
    if (request.mode === 'navigate') {
        event.respondWith(navigate(event));
        return;
    }
    const url = new URL(request.url);
    if (url.origin !== sw.location.origin) return;
    if (OFFLINE_ASSETS.includes(url.pathname) || TRANSLATIONS.test(url.pathname)) {
        event.respondWith(networkThenCache(event));
    }
});
