// SPDX-License-Identifier: AGPL-3.0-only
// The server's own i18next instance, separate from the browser's (public/js/common/i18n.ts). It translates API error
// messages into the language each request asks for (the client sends its UI language as Accept-Language).
// Only user-facing text is translated: error codes, signaling and LiveKit payloads stay language-independent.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import i18next from 'i18next';
import { LanguageDetector, handle } from 'i18next-http-middleware';
import type { Request, RequestHandler } from 'express';
import { DEFAULT_LANGUAGE, LANGUAGE_CODES } from '../shared/languages.ts';

const LOCALES_DIR = fileURLToPath(new URL('./locales', import.meta.url));
export const NAMESPACES: readonly string[] = ['errors'];

function loadResources(): Record<string, Record<string, object>> {
    const resources: Record<string, Record<string, object>> = {};
    for (const lng of LANGUAGE_CODES) {
        const namespaces: Record<string, object> = {};
        resources[lng] = namespaces;
        for (const ns of NAMESPACES) {
            const file = path.join(LOCALES_DIR, lng, `${ns}.json`);
            // Our own translation files: objects of messages.
            if (fs.existsSync(file)) namespaces[ns] = JSON.parse(fs.readFileSync(file, 'utf8')) as object;
        }
    }
    return resources;
}

const i18n = i18next.createInstance();
// With initAsync: false and the resources inline, init() is done when it returns.
void i18n.use(LanguageDetector).init({
    initAsync: false,
    resources: loadResources(),
    supportedLngs: LANGUAGE_CODES,
    fallbackLng: DEFAULT_LANGUAGE,
    load: 'currentOnly',
    ns: NAMESPACES,
    defaultNS: 'errors',
    // Messages go out as JSON and the client renders them as text, never as HTML.
    interpolation: { escapeValue: false },
    detection: { order: ['header'], caches: false },
});

export default i18n;

// `values` fill the message's placeholders; a `context` value picks a variant (i18next context).
export const translate = (key: string, values?: Record<string, unknown>, lng: string = DEFAULT_LANGUAGE): string =>
    i18n.t(key, { ...values, lng });

// Translates for the request's language (set by languageMiddleware), or the default language.
export const translateFor = (req: Request, key: string, values?: Record<string, unknown>): string =>
    req.t ? String(req.t(key, values ?? {})) : translate(key, values);

// Detects each API request's language from its Accept-Language header and adds `req.t`.
export const languageMiddleware = (): RequestHandler => handle(i18n);
