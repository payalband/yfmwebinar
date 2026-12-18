// SPDX-License-Identifier: AGPL-3.0-only
// Dark / light theme: the theme buttons (lobby footer, meeting header) switch it and remember the choice.
// The colours are in css/base.css; js/theme-init.ts applies the saved theme or light default on load.
import { els } from '../../common/dom.ts';
import { setI18n } from '../../common/i18n.ts';
import * as storage from '../../infrastructure/storage.ts';
import { createEmitter } from '../../common/utils.ts';

const themeChanged = createEmitter('theme');

export const currentTheme = () => storage.getTheme() || 'light';

// For other documents that follow the theme, e.g. the picture-in-picture window.
export const onThemeChanged = themeChanged.on;

// Sets the theme on a document, e.g. also the picture-in-picture window's.
export function applyTheme(doc = document) {
    const root = doc.documentElement;
    root.dataset.theme = currentTheme();
    // The browser's toolbar colour (mobile) follows the page background.
    doc.querySelector('meta[name="theme-color"]')?.setAttribute(
        'content',
        getComputedStyle(root).getPropertyValue('--bg').trim(),
    );
}

function update() {
    applyTheme();
    // The button is named after the theme it switches to.
    const key = currentTheme() === 'light' ? 'common:theme.toDark' : 'common:theme.toLight';
    for (const btn of [els.authGateTheme, els.lobbyTheme, els.roomTheme]) {
        setI18n(btn, `[title]${key};[aria-label]${key}`);
    }
    themeChanged.emit();
}

function toggleTheme() {
    storage.setTheme(currentTheme() === 'light' ? 'dark' : 'light');
    update();
}

export function initTheme() {
    els.authGateTheme.addEventListener('click', toggleTheme);
    els.lobbyTheme.addEventListener('click', toggleTheme);
    els.roomTheme.addEventListener('click', toggleTheme);
    update();
}
