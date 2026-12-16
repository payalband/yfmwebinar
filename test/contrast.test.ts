// SPDX-License-Identifier: AGPL-3.0-only
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';

// High-contrast check: the theme's colour pairs meet WCAG 2.2 contrast minimums, in the dark (default) and light
// themes (public/css/base.css), and with "Increase contrast" on (prefers-contrast: more in
// public/css/accessibility.css).
const css = (file: string) => fs.readFileSync(new URL(`../public/css/${file}`, import.meta.url), 'utf8');

// A custom property's name and its hex colour, and a foreground / background pair of names.
type Colors = Record<string, string>;
type Pair = [fg: string, bg: string];

// The hex custom properties of the first `selector { ... }` block after `from`.
function rootColors(source: string, from = 0, selector = ':root'): Colors {
    const start = source.indexOf(`${selector} {`, from);
    assert.ok(start >= 0 && from >= 0, `no ${selector} block`);
    const block = source.slice(start, source.indexOf('}', start));
    return Object.fromEntries([...block.matchAll(/(--[\w-]+):\s*(#[0-9a-f]{3,6})\s*;/gi)].map(([, k, v]) => [k, v]));
}

function luminance(hex: string) {
    let h = hex.slice(1);
    if (h.length === 3)
        h = h
            .split('')
            .map((c) => c + c)
            .join('');
    const [r, g, b] = [0, 2, 4].map((i) => {
        const c = parseInt(h.slice(i, i + 2), 16) / 255;
        return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
    });
    return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

function contrast(a: string, b: string) {
    const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x);
    return (hi + 0.05) / (lo + 0.05);
}

const SURFACES = ['--bg', '--surface', '--surface-2'];
const on = (fg: string, bgs = SURFACES): Pair[] => bgs.map((bg): Pair => [fg, bg]);

// Text: 4.5:1 (WCAG 1.4.3).
const TEXT: Pair[] = [
    ...on('--text'),
    ...on('--muted'),
    ...on('--link', ['--bg', '--surface']),
    ...on('--brand-accent'),
    ...on('--danger'),
    ...on('--danger-text'),
    ...on('--host-text'),
    ...on('--cohost-text'),
    ...on('--warning-text'),
    ...on('--hand-text'),
    ...on('--private'),
    ['--on-primary', '--primary'],
    ['--on-primary', '--primary-hover'],
    ['--on-danger', '--danger-fill'],
    ['--on-danger', '--danger-fill-hover'],
];

// Control outlines, focus rings and state colours: 3:1 (WCAG 1.4.11).
const UI: Pair[] = [
    ...on('--border-strong'),
    ...on('--switch-off', ['--surface', '--surface-2']),
    ['--switch-thumb', '--switch-off'],
    ['--switch-thumb', '--primary'],
    ...on('--primary'),
    ...on('--speaking'),
    ...on('--success'),
];

function failures(colors: Colors, pairs: Pair[], min: number) {
    return pairs
        .map(([fg, bg]) => {
            assert.ok(colors[fg] && colors[bg], `${fg} / ${bg} must be hex colours`);
            return { pair: `${fg} on ${bg}`, ratio: Number(contrast(colors[fg], colors[bg]).toFixed(2)) };
        })
        .filter(({ ratio }) => ratio < min);
}

const LIGHT = ":root[data-theme='light']";
const baseCss = css('base.css');
const a11y = css('accessibility.css');
const moreAt = a11y.indexOf('@media (prefers-contrast: more)');
const base = rootColors(baseCss);
const light = { ...base, ...rootColors(baseCss, 0, LIGHT) };
const more = { ...base, ...rootColors(a11y, moreAt) };
const lightMore = { ...light, ...rootColors(a11y, moreAt, LIGHT) };

test('contrast is computed per WCAG', () => {
    assert.equal(contrast('#fff', '#000').toFixed(0), '21');
    assert.equal(contrast('#777', '#777'), 1);
});

test('default theme: text meets 4.5:1 and controls 3:1', () => {
    assert.deepEqual(failures(base, TEXT, 4.5), []);
    assert.deepEqual(failures(base, UI, 3), []);
});

test('light theme: text meets 4.5:1 and controls 3:1', () => {
    assert.notDeepEqual(light, base);
    assert.deepEqual(failures(light, TEXT, 4.5), []);
    assert.deepEqual(failures(light, UI, 3), []);
});

const increased: [name: string, colors: Colors, theme: Colors][] = [
    ['dark', more, base],
    ['light', lightMore, light],
];
for (const [name, colors, theme] of increased) {
    test(`increased contrast (${name}): body text meets 7:1, the rest stays at least at the default minimums`, () => {
        const bodyText = TEXT.filter(([fg]) => ['--text', '--muted', '--link'].includes(fg));
        assert.notDeepEqual(colors, theme);
        assert.deepEqual(failures(colors, bodyText, 7), []);
        assert.deepEqual(failures(colors, TEXT, 4.5), []);
        assert.deepEqual(failures(colors, UI, 3), []);
    });
}
