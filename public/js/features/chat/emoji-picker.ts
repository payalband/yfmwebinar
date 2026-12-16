// SPDX-License-Identifier: AGPL-3.0-only
// Emoji picker for the chat box: emoji-mart (https://github.com/missive/emoji-mart), loaded the first time it's
// opened, with its emoji data and translations served by this app (see static.ts), so nothing comes from a CDN.
// Picking an emoji inserts it where the caret was; Esc, clicking outside or tabbing away closes it.
import { locale } from '../../common/i18n.ts';
import { currentTheme } from '../theme/index.ts';
import { focusFirst } from '../../common/ui/focus.ts';
import { closeOnClickOutside } from '../../common/ui/menu.ts';
import type { Picker as EmojiPicker } from '/vendor/emoji-mart.js';

// emoji-mart's emoji data and a translation (JSON it reads as is).
type MartJson = unknown;

interface Library {
    Picker: typeof EmojiPicker;
    data: MartJson;
}

// UI language -> emoji-mart translation, which has no regional variants. English is built in and used for
// languages emoji-mart has no translation for (e.g. Indonesian, Bengali).
const MART_LOCALES: Partial<Record<string, string>> = { 'pt-BR': 'pt', 'zh-Hans': 'zh' };
const MART_TRANSLATIONS = new Set('ar de es fr hi it ja ko nl pl pt ru tr uk vi zh'.split(' '));
const martLocale = (lng: string): string => {
    const mart = MART_LOCALES[lng] || lng.split('-')[0];
    return MART_TRANSLATIONS.has(mart) ? mart : 'en';
};

let container: HTMLElement | null = null;
let button: HTMLButtonElement;
let input: HTMLInputElement;
let open = false;

// Not `instanceof Node`, which is per window.
const isNode = (target: EventTarget): target is Node => 'nodeType' in target;
// Once loading has started.
let library: Promise<Library> | null = null;
const translations = new Map<string, Promise<MartJson>>();
// The <em-emoji-picker>, and the language / theme it was built for.
let picker: HTMLElement | null = null;
let builtFor = '';

async function fetchJson(url: string): Promise<MartJson> {
    const res = await fetch(url);
    if (!res.ok) throw new Error(`${url}: ${res.status}`);
    return res.json();
}

function loadLibrary(): Promise<Library> {
    library ??= Promise.all([import('/vendor/emoji-mart.js'), fetchJson('/vendor/emoji-mart/data.json')])
        .then(([{ Picker }, data]) => ({ Picker, data }))
        .catch((err: unknown) => {
            library = null;
            throw err;
        });
    return library;
}

function loadTranslation(lng: string): Promise<MartJson> {
    if (lng === 'en') return Promise.resolve(undefined);
    if (!translations.has(lng)) {
        const pending = fetchJson(`/vendor/emoji-mart/i18n/${lng}.json`).catch((err: unknown) => {
            translations.delete(lng);
            throw err;
        });
        translations.set(lng, pending);
    }
    return translations.get(lng) ?? Promise.resolve(undefined);
}

function insert(emoji: string | undefined): void {
    const max = input.maxLength > 0 ? input.maxLength : Infinity;
    if (emoji && input.value.length + emoji.length <= max) {
        const start = input.selectionStart ?? input.value.length;
        const end = input.selectionEnd ?? input.value.length;
        input.setRangeText(emoji, start, end, 'end');
        input.dispatchEvent(new Event('input', { bubbles: true }));
    }
    setEmojiPickerOpen(false);
}

// A picker in the current language and theme (rebuilt when either has changed since the last one).
async function ensurePicker(): Promise<HTMLElement> {
    const lng = martLocale(locale());
    const theme = currentTheme();
    const key = `${lng}|${theme}`;
    if (picker && builtFor === key) return picker;
    const [{ Picker, data }, i18n] = await Promise.all([loadLibrary(), loadTranslation(lng).catch(() => undefined)]);
    picker?.remove();
    const created = new Picker({
        data,
        i18n,
        locale: i18n ? lng : 'en',
        theme,
        set: 'native',
        dynamicWidth: true,
        previewPosition: 'none',
        skinTonePosition: 'search',
        maxFrequentRows: 2,
        autoFocus: true,
        onEmojiSelect: (emoji: { native?: string }) => insert(emoji.native),
    });
    // A custom element (<em-emoji-picker>), though emoji-mart's types don't say so.
    if (!(created instanceof HTMLElement)) throw new Error('emoji-mart: the picker is not an element');
    picker = created;
    builtFor = key;
    container?.replaceChildren(picker);
    return picker;
}

// The picker's search box, once it has rendered (its content lives in a shadow root).
function focusSearch(): void {
    const search = picker?.shadowRoot?.querySelector('input');
    if (search) search.focus();
    else if (open) requestAnimationFrame(focusSearch);
}

// Closing it with focus inside puts focus back in the message box (or on the emoji button if that's disabled).
export function setEmojiPickerOpen(value: boolean): void {
    const el = container;
    if (!el || value === open) return;
    open = value;
    button.setAttribute('aria-expanded', String(open));
    button.classList.toggle('active', open);
    if (!open) {
        const hadFocus = el.contains(document.activeElement);
        el.hidden = true;
        if (hadFocus) focusFirst(input, button);
        return;
    }
    ensurePicker().then(
        () => {
            if (!open) return;
            el.hidden = false;
            focusSearch();
        },
        (err: unknown) => {
            console.warn('Emoji picker failed to load', err);
            setEmojiPickerOpen(false);
        },
    );
}

export function initEmojiPicker({
    picker: pickerEl,
    button: buttonEl,
    input: inputEl,
}: {
    picker: HTMLElement;
    button: HTMLButtonElement;
    input: HTMLInputElement;
}): void {
    const el = pickerEl;
    container = el;
    button = buttonEl;
    input = inputEl;
    button.addEventListener('click', () => setEmojiPickerOpen(!open));
    // Loading starts when the pointer heads for the button, so the picker is usually ready by the click.
    button.addEventListener('pointerenter', () => void loadLibrary().catch(() => {}), { once: true });
    // In the capture phase: emoji-mart's search box stops every key from bubbling. Like other searches here,
    // Esc clears a typed search first (emoji-mart does that); otherwise it closes only the picker, not the panel.
    el.addEventListener(
        'keydown',
        (e) => {
            if (e.key !== 'Escape') return;
            const target = e.composedPath()[0];
            if (target && 'type' in target && target.type === 'search' && 'value' in target && target.value) return;
            e.preventDefault();
            e.stopPropagation();
            setEmojiPickerOpen(false);
        },
        true,
    );
    // Tabbing out of it closes it.
    el.addEventListener('focusout', (e) => {
        const to = e.relatedTarget;
        if (to && !(isNode(to) && el.contains(to)) && to !== button) setEmojiPickerOpen(false);
    });
    closeOnClickOutside(
        () => [el, button],
        () => open,
        () => setEmojiPickerOpen(false),
    );
}
