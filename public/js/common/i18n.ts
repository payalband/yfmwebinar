// SPDX-License-Identifier: AGPL-3.0-only
// UI translations with i18next, separate from the server's instance (src/i18n.ts). Translations are JSON files
// in public/locales/<language>/<namespace>.json, loaded with i18next-http-backend; the language comes from
// ?lang=, the language picked in the selector (remembered in localStorage) or the browser's languages.
//
// Static markup is translated with data-i18n attributes: "ns:key" sets the text, "[attr]ns:key" an attribute,
// several are separated by ";". data-i18n-options holds JSON interpolation values. Elements keep their keys,
// so everything is re-translated when the language changes, including elements created later (see setI18n).
import i18next from '/vendor/i18next.js';
import type { TOptions } from '/vendor/i18next.js';
import HttpBackend from '/vendor/i18next-http-backend.js';
import LanguageDetector from '/vendor/i18next-browser-languagedetector.js';
import { DEFAULT_LANGUAGE, LANGUAGES, LANGUAGE_CODES } from '../../../shared/languages.ts';
import { createEmitter } from './utils/events.ts';

// The app's translations; the home page (landing.html) loads only common and landing.
export const NAMESPACES: readonly string[] = ['common', 'lobby', 'room', 'chat', 'people', 'settings', 'errors'];
const STORAGE_KEY = 'mirotalk-lk:language';
const SPEC = /^(?:\[([\w-]+)\])?(.+)$/;

const languageChanged = createEmitter('language');
const selects = new Set<HTMLSelectElement>();

// Interpolation values and i18next's options (count, defaultValue...).
export type TranslateOptions = TOptions;

// Ours, so setLanguage() can remember an explicit choice with it.
const languageDetector = new LanguageDetector();

// The text of `key` (namespace:key) in the UI language.
export const t = (key: string, options?: TranslateOptions): string =>
    options ? i18next.t(key, options) : i18next.t(key);

// The current UI language, for Intl formatting.
export const locale = (): string => i18next.resolvedLanguage || DEFAULT_LANGUAGE;

function localizeElement(el: Element) {
    let options: TranslateOptions | undefined;
    try {
        // Written by setI18n() from TranslateOptions.
        options = (JSON.parse(el.getAttribute('data-i18n-options') || 'null') as TranslateOptions | null) ?? undefined;
    } catch {
        /* malformed options: translate without them */
    }
    for (const part of (el.getAttribute('data-i18n') ?? '').split(';')) {
        const [, attr = 'text', key] = part.trim().match(SPEC) || [];
        // A missing key keeps the element's current (English) text instead of showing the key.
        if (!key || !i18next.exists(key, options)) continue;
        const value = t(key, options);
        if (attr === 'text') el.textContent = value;
        else el.setAttribute(attr, value);
    }
}

// Translates `root` and every element in it that has a data-i18n attribute (e.g. a cloned <template>).
export function localize(root: Document | DocumentFragment | Element = document): void {
    if ('matches' in root && root.matches('[data-i18n]')) localizeElement(root);
    root.querySelectorAll('[data-i18n]').forEach(localizeElement);
}

// For text that changes with state: the element keeps its key (and values), so it follows language changes.
export function setI18n(el: Element, spec: string, options?: TranslateOptions): void {
    el.setAttribute('data-i18n', spec);
    if (options) el.setAttribute('data-i18n-options', JSON.stringify(options));
    else el.removeAttribute('data-i18n-options');
    localizeElement(el);
}

// For text built in code (e.g. lists of names): `fn` runs after every language change.
export const onLanguageChanged = languageChanged.on;

export async function setLanguage(lng: string): Promise<void> {
    await i18next.changeLanguage(lng);
    // Only an explicit choice is remembered, so the browser's language keeps applying until then.
    languageDetector.cacheUserLanguage(locale(), ['localStorage']);
}

// Fills a <select> with the supported languages and switches the UI language when it changes.
export function bindLanguageSelect(select: HTMLSelectElement): void {
    select.replaceChildren(...LANGUAGES.map(({ code, name }) => Object.assign(new Option(name, code), { lang: code })));
    select.value = locale();
    select.addEventListener('change', () => void setLanguage(select.value));
    selects.add(select);
}

// Sets lang / dir (right-to-left for Arabic) on a document, e.g. also the picture-in-picture window's.
export function applyDocumentLanguage(doc: Document = document): void {
    const lng = locale();
    doc.documentElement.lang = lng;
    doc.documentElement.dir = i18next.dir(lng);
}

function onChanged() {
    applyDocumentLanguage();
    localize();
    selects.forEach((select) => {
        select.value = locale();
    });
    languageChanged.emit();
}

export async function initI18n(namespaces: readonly string[] = NAMESPACES): Promise<void> {
    try {
        await i18next
            .use(HttpBackend)
            .use(languageDetector)
            .init({
                supportedLngs: LANGUAGE_CODES,
                fallbackLng: DEFAULT_LANGUAGE,
                // e.g. pt-BR only, not also "pt"
                load: 'currentOnly',
                ns: namespaces,
                defaultNS: 'common',
                backend: { loadPath: '/locales/{{lng}}/{{ns}}.json' },
                detection: {
                    order: ['querystring', 'localStorage', 'navigator'],
                    lookupQuerystring: 'lang',
                    lookupLocalStorage: STORAGE_KEY,
                    caches: [],
                },
                // Translations are only ever set as text or attribute values, never as HTML.
                interpolation: { escapeValue: false },
            });
    } catch (err) {
        // The page keeps its built-in English text.
        console.warn('Unable to load translations', err);
    }
    try {
        i18next.on('languageChanged', onChanged);
        onChanged();
    } finally {
        document.documentElement.classList.remove('i18n-loading');
    }
}
