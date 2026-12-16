// SPDX-License-Identifier: AGPL-3.0-only
// The home page (landing.html, on when LANDING_ENABLED is): translations, the language and theme switches, its
// buttons, which open the lobby (index.html) for a new meeting or the one typed in, and snow and a hat on the logo in winter.
import { bindLanguageSelect, initI18n, setI18n } from './common/i18n.ts';
import { startSnow } from './common/ui/snow.ts';
import { isSnowSeason, lobbyUrlFor, randomRoom } from './common/utils.ts';
import * as storage from './infrastructure/storage.ts';

const systemLight = window.matchMedia?.('(prefers-color-scheme: light)');
const currentTheme = () => storage.getTheme() || (systemLight?.matches ? 'light' : 'dark');

// Like the app's theme (js/features/theme/theme.ts), which works on the lobby's and meeting's buttons.
function applyTheme(button: HTMLButtonElement) {
    document.documentElement.dataset.theme = currentTheme();
    document
        .querySelector('meta[name="theme-color"]')
        ?.setAttribute('content', getComputedStyle(document.documentElement).getPropertyValue('--bg').trim());
    // The button is named after the theme it switches to.
    const key = currentTheme() === 'light' ? 'common:theme.toDark' : 'common:theme.toLight';
    setI18n(button, `[title]${key};[aria-label]${key}`);
}

function initThemeButton(button: HTMLButtonElement) {
    button.addEventListener('click', () => {
        storage.setTheme(currentTheme() === 'light' ? 'dark' : 'light');
        applyTheme(button);
    });
    systemLight?.addEventListener('change', () => !storage.getTheme() && applyTheme(button));
    applyTheme(button);
}

// Each Start button opens the lobby with a new meeting name (without this script, the lobby picks one itself).
function initStartLinks() {
    const links = document.querySelectorAll<HTMLAnchorElement>('a[data-landing-start]');
    const refresh = () => {
        for (const link of links) link.href = `/?room=${randomRoom()}`;
    };
    refresh();
    // Coming back to the page (the browser's back button) gives a fresh name, not the meeting just left.
    window.addEventListener('pageshow', (e) => e.persisted && refresh());
}

function initJoinForm(form: HTMLFormElement, input: HTMLInputElement, error: HTMLElement) {
    const button = form.querySelector<HTMLButtonElement>('button[type="submit"]');
    const showError = (show: boolean) => {
        error.hidden = !show;
        input.setAttribute('aria-invalid', String(show));
    };
    // Join waits for something to join, rather than answering an empty field with an error.
    const updateButton = () => {
        if (button) button.disabled = !input.value.trim();
    };
    input.addEventListener('input', () => {
        showError(false);
        updateButton();
    });
    updateButton();
    form.addEventListener('submit', (e) => {
        e.preventDefault();
        if (!input.value.trim()) return;
        const url = lobbyUrlFor(input.value, location.origin);
        if (!url) {
            showError(true);
            input.focus();
            return;
        }
        location.assign(url);
    });
}

await initI18n(['common', 'landing']);

const language = document.querySelector<HTMLSelectElement>('#landing-language');
const theme = document.querySelector<HTMLButtonElement>('#landing-theme');
const form = document.querySelector<HTMLFormElement>('#landing-join');
const code = document.querySelector<HTMLInputElement>('#landing-code');
const codeError = document.querySelector<HTMLElement>('#landing-code-error');
const years = document.querySelector<HTMLElement>('#landing-years');

if (language) bindLanguageSelect(language);
if (theme) initThemeButton(theme);
if (form && code && codeError) initJoinForm(form, code, codeError);
initStartLinks();
// The server marks the page with data-snow="off" when LANDING_SNOW is. data-season shows the logo's hat (CSS).
if (document.body.dataset.snow !== 'off' && isSnowSeason(new Date())) {
    document.body.dataset.season = 'winter';
    startSnow();
}

// The markup has the first year; later years show as a range up to this year (e.g. 2026–2028).
const thisYear = new Date().getFullYear();
if (years && thisYear > Number(years.textContent)) years.textContent = `${years.textContent}–${thisYear}`;
