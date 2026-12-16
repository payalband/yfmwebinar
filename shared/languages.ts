// SPDX-License-Identifier: AGPL-3.0-only
// UI languages, shared by the server (src/i18n.ts) and the browser (public/js/common/i18n.ts).
// To add a language: add it here, then translate public/locales/en/*.json and src/locales/en/*.json into
// public/locales/<code>/ and src/locales/<code>/ (`npm test` checks that every key and placeholder is there).
// Codes are BCP 47 tags; text direction (e.g. right-to-left for Arabic) comes from i18next.dir().
export const DEFAULT_LANGUAGE = 'en';

export interface Language {
    code: string;
    name: string;
}

export const LANGUAGES: readonly Language[] = [
    { code: 'en', name: 'English' },
    { code: 'es', name: 'Español' },
    { code: 'pt-BR', name: 'Português (Brasil)' },
    { code: 'fr', name: 'Français' },
    { code: 'de', name: 'Deutsch' },
    { code: 'it', name: 'Italiano' },
    { code: 'nl', name: 'Nederlands' },
    { code: 'pl', name: 'Polski' },
    { code: 'ru', name: 'Русский' },
    { code: 'uk', name: 'Українська' },
    { code: 'tr', name: 'Türkçe' },
    { code: 'ar', name: 'العربية' },
    { code: 'hi', name: 'हिन्दी' },
    { code: 'bn', name: 'বাংলা' },
    { code: 'id', name: 'Bahasa Indonesia' },
    { code: 'vi', name: 'Tiếng Việt' },
    { code: 'zh-Hans', name: '简体中文' },
    { code: 'ja', name: '日本語' },
    { code: 'ko', name: '한국어' },
];

export const LANGUAGE_CODES: readonly string[] = LANGUAGES.map((l) => l.code);
