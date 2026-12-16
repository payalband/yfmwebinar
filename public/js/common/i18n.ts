// SPDX-License-Identifier: AGPL-3.0-only
// UI translations with i18next, separate from the server's instance (src/i18n.ts). Translations are JSON files
// in public/locales/<language>/<namespace>.json, loaded with i18next-http-backend. The UI language is English.
//
// Static markup is translated with data-i18n attributes: "ns:key" sets the text, "[attr]ns:key" an attribute,
// several are separated by ";". data-i18n-options holds JSON interpolation values. Elements keep their keys,
// so state-dependent text and elements created later use the same translations (see setI18n).
import i18next from '/vendor/i18next.js';
import type { TOptions } from '/vendor/i18next.js';
import HttpBackend from '/vendor/i18next-http-backend.js';
import { DEFAULT_LANGUAGE } from '../../../shared/languages.ts';
import { createEmitter } from './utils/events.ts';

// The app's translations; the home page (landing.html) loads only common and landing.
export const NAMESPACES: readonly string[] = ['common', 'lobby', 'room', 'chat', 'people', 'settings', 'errors'];
const SPEC = /^(?:\[([\w-]+)\])?(.+)$/;

const languageChanged = createEmitter('language');

// Interpolation values and i18next's options (count, defaultValue...).
export type TranslateOptions = TOptions;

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

// For text that changes with state: the element keeps its key (and values), so it uses the current translations.
export function setI18n(el: Element, spec: string, options?: TranslateOptions): void {
    el.setAttribute('data-i18n', spec);
    if (options) el.setAttribute('data-i18n-options', JSON.stringify(options));
    else el.removeAttribute('data-i18n-options');
    localizeElement(el);
}

// For text built in code (e.g. lists of names): `fn` runs when translations are refreshed.
export const onLanguageChanged = languageChanged.on;

// Sets lang / dir on a document, e.g. also the picture-in-picture window's.
export function applyDocumentLanguage(doc: Document = document): void {
    const lng = locale();
    doc.documentElement.lang = lng;
    doc.documentElement.dir = i18next.dir(lng);
}

function onChanged() {
    applyDocumentLanguage();
    localize();
    languageChanged.emit();
}

export async function initI18n(namespaces: readonly string[] = NAMESPACES): Promise<void> {
    try {
        await i18next.use(HttpBackend).init({
            lng: DEFAULT_LANGUAGE,
            supportedLngs: [DEFAULT_LANGUAGE],
            fallbackLng: DEFAULT_LANGUAGE,
            load: 'currentOnly',
            ns: namespaces,
            defaultNS: 'common',
            backend: { loadPath: '/locales/{{lng}}/{{ns}}.json' },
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
