// SPDX-License-Identifier: AGPL-3.0-only
// The offline page (offline.html): translated from the UI translations the service worker keeps (sw.js), i.e.
// the language the app was last used in, picked like js/common/i18n.ts does (?lang=, the saved choice, the browser's).
// It reloads by itself once the connection is back.
const RTL = new Set(['ar', 'fa', 'he', 'ur']);
const TRANSLATIONS = /^\/locales\/([\w-]+)\/common\.json$/;
const base = (lng: string) => lng.toLowerCase().split('-')[0];

function preferredLanguages(): string[] {
    const list = [new URLSearchParams(location.search).get('lang')];
    try {
        list.push(localStorage.getItem('mirotalk-lk:language'));
    } catch {
        /* storage unavailable */
    }
    return [...list, ...(navigator.languages || [navigator.language])].filter((lng): lng is string => Boolean(lng));
}

async function cachedLanguages(): Promise<string[]> {
    const requests = await Promise.all((await caches.keys()).map(async (name) => (await caches.open(name)).keys()));
    return requests.flat().flatMap((req) => new URL(req.url).pathname.match(TRANSLATIONS)?.[1] || []);
}

function pickLanguage(preferred: string[], available: string[]): string | null {
    for (const lng of preferred) {
        const match =
            available.find((code) => code.toLowerCase() === lng.toLowerCase()) ||
            available.find((code) => base(code) === base(lng));
        if (match) return match;
    }
    return null;
}

async function translate() {
    if (!('caches' in window)) return;
    const lng = pickLanguage(preferredLanguages(), await cachedLanguages());
    const res = lng && (await caches.match(`/locales/${lng}/common.json`));
    if (!res) return;
    const strings: unknown = await res.json();
    for (const el of document.querySelectorAll<HTMLElement>('[data-i18n]')) {
        const key = (el.dataset.i18n ?? '').replace(/^common:/, '');
        const value = key
            .split('.')
            .reduce<unknown>(
                (obj, part) => (obj && typeof obj === 'object' ? Reflect.get(obj, part) : undefined),
                strings,
            );
        if (typeof value === 'string') el.textContent = value;
    }
    document.documentElement.lang = lng;
    document.documentElement.dir = RTL.has(base(lng)) ? 'rtl' : 'ltr';
}

try {
    await translate();
} catch (err) {
    console.warn('Unable to translate the offline page', err);
} finally {
    document.documentElement.classList.remove('i18n-loading');
}

// The browser's toolbar colour follows the theme, like in the app (see applyTheme in js/features/theme/theme.ts).
document
    .querySelector('meta[name="theme-color"]')
    ?.setAttribute('content', getComputedStyle(document.documentElement).getPropertyValue('--bg').trim());
document.getElementById('offline-retry')?.addEventListener('click', () => location.reload());
window.addEventListener('online', () => location.reload());

// A module (it awaits at the top level), with nothing to export.
export {};
