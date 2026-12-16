// SPDX-License-Identifier: AGPL-3.0-only
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { ERROR_CODES, ROOM_NAME_MAX } from '../shared/constants.ts';
import { DEFAULT_LANGUAGE, LANGUAGE_CODES } from '../shared/languages.ts';
import { translate } from '../src/i18n.ts';
import {
    clientI18n,
    clientLocalesDir,
    config,
    fakeRoomService,
    isSourceFile,
    readLocale,
    rootDir,
    serverLocalesDir,
    sourcePath,
    startServer,
} from './helpers.ts';
import type { LocaleTree, TestServer } from './helpers.ts';

const PLURAL_SUFFIX = /_(zero|one|two|few|many|other)$/;
const NAMESPACES = fs.readdirSync(path.join(clientLocalesDir, DEFAULT_LANGUAGE)).map((f) => path.basename(f, '.json'));
const en = clientI18n(DEFAULT_LANGUAGE);

// [['a.b.c', 'text']] for nested translations.
function flatten(obj: LocaleTree, prefix = ''): [string, string][] {
    return Object.entries(obj).flatMap(([key, value]) =>
        typeof value === 'object' ? flatten(value, `${prefix}${key}.`) : [[`${prefix}${key}`, value]],
    );
}

const placeholders = (text: string) => [...new Set([...text.matchAll(/{{\s*(\w+)/g)].map((m) => m[1]))].sort();

// Compares a language's translations with English: the same keys (plural keys in the language's own plural
// forms) and the same {{placeholders}} (a plural form may leave out the count, e.g. Arabic singular / dual).
function compareWithEnglish(dir: string, lng: string) {
    const problems: string[] = [];
    const source = readLocale(dir, DEFAULT_LANGUAGE);
    const target = readLocale(dir, lng);
    const categories = new Intl.PluralRules(lng).resolvedOptions().pluralCategories;
    for (const ns of Object.keys(source)) {
        if (!target[ns]) {
            problems.push(`${lng}/${ns}.json is missing`);
            continue;
        }
        const theirs = Object.fromEntries(flatten(target[ns]));
        const expected = new Map<string, { text: string; plural: boolean }>();
        for (const [key, text] of flatten(source[ns])) {
            if (!PLURAL_SUFFIX.test(key)) expected.set(key, { text, plural: false });
            else if (key.endsWith('_other')) {
                const base = key.replace(PLURAL_SUFFIX, '');
                for (const c of categories) expected.set(`${base}_${c}`, { text, plural: true });
            }
        }
        for (const [key, { text, plural }] of expected) {
            const value = theirs[key];
            if (typeof value !== 'string' || !value.trim()) {
                problems.push(`${lng}/${ns}: missing "${key}"`);
                continue;
            }
            const want = placeholders(text);
            const got = placeholders(value);
            const ok = plural
                ? got.every((p) => want.includes(p)) && want.every((p) => p === 'count' || got.includes(p))
                : want.join() === got.join();
            if (!ok) problems.push(`${lng}/${ns}: "${key}" has {{${got.join()}}}, expected {{${want.join()}}}`);
        }
        for (const key of Object.keys(theirs)) {
            if (!expected.has(key)) problems.push(`${lng}/${ns}: unexpected "${key}"`);
        }
    }
    return problems;
}

const exists = (key: string) => en.exists(key) || en.exists(key, { count: 2 });

// "[attr]ns:key;ns:key" -> [{ attr, key }]
const parseSpec = (spec: string) =>
    spec
        .split(';')
        .map((part) => part.trim().match(/^(?:\[([\w-]+)\])?(.+)$/))
        .filter((match) => match !== null)
        .map(([, attr = 'text', key]) => ({ attr, key }));

const readPage = (page: string) => fs.readFileSync(path.join(rootDir, 'public', page), 'utf8');
const html = readPage('index.html');
const landing = readPage('landing.html');

function clientSources(dir = path.join(rootDir, 'public', 'js')): string[] {
    return fs.readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
        const file = path.join(dir, entry.name);
        if (entry.isDirectory()) return clientSources(file);
        return isSourceFile(entry.name) ? [fs.readFileSync(file, 'utf8')] : [];
    });
}

test('every language has every translation, plural form and placeholder', () => {
    for (const lng of LANGUAGE_CODES.filter((l) => l !== DEFAULT_LANGUAGE)) {
        assert.deepEqual(
            [...compareWithEnglish(clientLocalesDir, lng), ...compareWithEnglish(serverLocalesDir, lng)],
            [],
            lng,
        );
    }
});

test('every translation key used by index.html, the home page and the offline page exists', () => {
    const offline = readPage('offline.html');
    const missing = [...`${html}${landing}${offline}`.matchAll(/data-i18n="([^"]+)"/g)]
        .flatMap(([, spec]) => parseSpec(spec))
        .filter(({ key }) => !exists(key))
        .map(({ key }) => key);
    assert.deepEqual(missing, []);
});

test('every literal translation key used by the client modules exists', () => {
    const keyPattern = new RegExp(`\\b(?:${NAMESPACES.join('|')}):[A-Za-z][\\w.-]*`, 'g');
    const used = new Set<string>();
    for (const source of clientSources()) {
        for (const m of source.matchAll(keyPattern)) {
            // Keys completed at runtime (`room:disconnect.${reason}`) are covered by the completeness test.
            if (!m[0].endsWith('.') && source[m.index + m[0].length] !== '$') used.add(m[0]);
        }
    }
    assert.ok(used.size > 100);
    assert.deepEqual(
        [...used].filter((key) => !exists(key)),
        [],
    );
    // Built-in virtual backgrounds are named by id.
    const effects = fs.readFileSync(path.join(rootDir, sourcePath('public/js/features/media/effects.js')), 'utf8');
    for (const [, id] of effects.matchAll(/\{ id: '([^']+)' \}/g)) {
        assert.ok(exists(`settings:background.images.${id}`), id);
    }
});

test('index.html and the home page have no untranslated text or labels', () => {
    // Names and the copyright notice in the footers. Commands (<pre>) aren't translated.
    const BRANDS = new Set([
        'MiroTalk',
        'LK',
        'MiroTalk LK',
        'YFM Webinar',
        'WEBMEDIA',
        'LiveKit',
        '. All rights reserved.',
    ]);
    const footers = [html, landing].map((page) => page.match(/<footer\b[\s\S]*?<\/footer>/)?.[0] ?? '');
    for (const footer of footers) {
        assert.match(footer, /WEBMEDIA/);
        assert.doesNotMatch(footer, /Powered by|LiveKit|Source code|Miroslav Pejic|AGPL-3\.0/);
    }
    const markup = `${html}${landing}`
        .replace(/<!--[\s\S]*?-->/g, '')
        .replace(/<(script|style|title|pre)\b[\s\S]*?<\/\1>/g, '');
    const untranslated: string[] = [];
    for (const [, closing, attrs, rawText] of markup.matchAll(/<(\/?)[\w-]+([^>]*)>([^<]+)/g)) {
        const text = rawText.trim().replace(/\s+/g, ' ');
        if (!/\p{L}/u.test(text) || BRANDS.has(text)) continue;
        // Text right after an opening tag needs a text key on that element; text after a closing tag has none.
        const spec = attrs.match(/data-i18n="([^"]*)"/)?.[1] || '';
        if (!closing && parseSpec(spec).some(({ attr }) => attr === 'text')) continue;
        untranslated.push(text);
    }
    for (const [, attrs] of markup.matchAll(/<[\w-]+([^>]*)>/g)) {
        const targets = parseSpec(attrs.match(/data-i18n="([^"]*)"/)?.[1] || '').map(({ attr }) => attr);
        for (const [, name, value] of attrs.matchAll(/\s(title|aria-label|placeholder|data-tooltip|alt)="([^"]*)"/g)) {
            if (/\p{L}/u.test(value) && !targets.includes(name)) untranslated.push(`${name}="${value}"`);
        }
    }
    assert.deepEqual(untranslated, []);
});

test('plural and list formatting follow each language', () => {
    const ar = clientI18n('ar');
    const forms = [0, 1, 2, 3, 11, 100].map((count) => ar.t('people:actions.mutedCount', { count }));
    assert.equal(new Set(forms).size, 6);
    assert.equal(clientI18n('es').t('common:names.list', { names: ['Ana', 'Bea'] }), 'Ana y Bea');
    assert.equal(clientI18n('ja').t('people:actions.mutedCount', { count: 1 }).includes('1'), true);
});

let server: TestServer;
let base: string;

before(async () => {
    server = await startServer(config, { roomService: fakeRoomService() });
    base = server.base;
});

after(() => server.close());

test('serves the i18next browser modules and every translation file', async () => {
    for (const file of ['i18next.js', 'i18next-http-backend.js', 'i18next-browser-languagedetector.js']) {
        const res = await fetch(`${base}/vendor/${file}`);
        assert.equal(res.status, 200, file);
        assert.match(res.headers.get('content-type') ?? '', /javascript/, file);
        assert.match(await res.text(), /export \{/, file);
    }
    for (const lng of LANGUAGE_CODES) {
        for (const ns of NAMESPACES) {
            const res = await fetch(`${base}/locales/${lng}/${ns}.json`);
            assert.equal(res.status, 200, `${lng}/${ns}`);
            assert.equal(typeof (await res.json()), 'object');
        }
    }
});

test('API errors are translated into the Accept-Language language; codes stay the same', async () => {
    const post = async (url: string, body: unknown, language?: string) => {
        const res = await fetch(`${base}${url}`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', ...(language ? { 'Accept-Language': language } : {}) },
            body: JSON.stringify(body),
        });
        return { status: res.status, body: await res.json() };
    };
    const invalidRoom = (language?: string) => post('/api/token', { name: 'Ann', room: 'bad room!' }, language);
    const english = translate('roomNameInvalid', { max: ROOM_NAME_MAX });

    assert.equal((await invalidRoom()).body.error, english);
    assert.equal((await invalidRoom('fi-FI')).body.error, english);
    for (const [header, lng] of [
        ['es-MX,es;q=0.9', 'es'],
        ['zh-CN,zh;q=0.9', 'zh-Hans'],
        ['pt', 'pt-BR'],
        ['ar', 'ar'],
        ['ko-KR,ko;q=0.9', 'ko'],
        ['ru', 'ru'],
    ]) {
        const { status, body } = await invalidRoom(header);
        assert.equal(status, 400);
        assert.equal(body.error, translate('roomNameInvalid', { max: ROOM_NAME_MAX }, lng), header);
        assert.notEqual(body.error, english, header);
    }

    const expired = await post('/api/knock', { knock: 'unknown-request' }, 'de');
    assert.equal(expired.status, 404);
    assert.equal(expired.body.code, ERROR_CODES.KNOCK_EXPIRED);
    assert.equal(expired.body.error, translate('knockExpired', {}, 'de'));
});
