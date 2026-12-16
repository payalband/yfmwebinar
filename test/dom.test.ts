// SPDX-License-Identifier: AGPL-3.0-only
// public/js/common/dom.ts looks up every element the app uses by id when it loads: an id missing from index.html is
// a null that breaks the app as soon as it's used. Its types (dialog, input, button...) must match the markup too,
// or type checking would trust the wrong ones.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { rootDir, sourcePath } from './helpers.ts';

const html = fs.readFileSync(path.join(rootDir, 'public/index.html'), 'utf8');
const dom = fs.readFileSync(path.join(rootDir, sourcePath('public/js/common/dom.js')), 'utf8');

const TAG_TYPES: Record<string, string> = {
    a: 'HTMLAnchorElement',
    button: 'HTMLButtonElement',
    details: 'HTMLDetailsElement',
    dialog: 'HTMLDialogElement',
    fieldset: 'HTMLFieldSetElement',
    form: 'HTMLFormElement',
    img: 'HTMLImageElement',
    input: 'HTMLInputElement',
    label: 'HTMLLabelElement',
    progress: 'HTMLProgressElement',
    select: 'HTMLSelectElement',
    template: 'HTMLTemplateElement',
    textarea: 'HTMLTextAreaElement',
    video: 'HTMLVideoElement',
};

const ids = [...html.matchAll(/<([a-z][a-z0-9-]*)\b[^>]*?\sid="([^"]+)"/g)].map(([, tag, id]) => ({ tag, id }));
const tagOf = new Map(ids.map(({ tag, id }) => [id, tag]));
// `$('id')`, with the type it's given, if any: `$<HTMLInputElement>('id')`.
// `chained` is a lookup used for something else, e.g. `$('id').querySelector(...)`.
const lookups = [...dom.matchAll(/\$(?:<(\w+)>)?\('([^']+)'\)(\.)?/g)].map(([, type, id, chained]) => ({
    type,
    id,
    chained: Boolean(chained),
}));

test('every element dom.ts looks up is in index.html, once', () => {
    assert.ok(lookups.length > 200);
    assert.deepEqual(
        lookups.filter(({ id }) => !tagOf.has(id)).map(({ id }) => id),
        [],
    );
    const seen = new Set();
    const duplicates = ids.filter(({ id }) => seen.has(id) || !seen.add(id)).map(({ id }) => id);
    assert.deepEqual(duplicates, []);
});

test('dom.ts gives each element the type of its tag in index.html', () => {
    const wrong = lookups
        .filter(({ chained }) => !chained)
        .filter(({ type, id }) => {
            const tag = tagOf.get(id);
            return (type ?? 'HTMLElement') !== ((tag === undefined ? undefined : TAG_TYPES[tag]) ?? 'HTMLElement');
        })
        .map(({ type, id }) => `${id}: ${type ?? 'HTMLElement'}, but it's a <${tagOf.get(id)}>`);
    assert.deepEqual(wrong, []);
});
