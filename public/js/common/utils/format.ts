// SPDX-License-Identifier: AGPL-3.0-only
// Text for people: times, numbers, sizes, durations and short summaries in the UI language. Helpers that produce
// text take an i18next `t` function and / or a `locale` (BCP 47 tag) instead of importing i18n.ts, which only
// runs in the browser.

// i18next's `t`, as far as these helpers use it.
export type Translate = (key: string, options?: Record<string, unknown>) => string;

// A time: ms since epoch, or a Date.
type Timestamp = number | Date;

export function formatTime(ts: Timestamp, locale = 'en'): string {
    return new Intl.DateTimeFormat(locale, { hour: '2-digit', minute: '2-digit' }).format(ts);
}

export function formatDateTime(ts: Timestamp, locale = 'en'): string {
    return new Intl.DateTimeFormat(locale, { dateStyle: 'medium', timeStyle: 'short' }).format(ts);
}

export const formatNumber = (value: number, locale = 'en', options?: Intl.NumberFormatOptions): string =>
    new Intl.NumberFormat(locale, options).format(value);

// "1:02:05" / "01:05", in the locale's digits.
export function formatDuration(ms: number, locale = 'en'): string {
    const s = Math.floor(ms / 1000);
    const h = Math.floor(s / 3600);
    const m = Math.floor((s % 3600) / 60);
    const pad = (n: number) => formatNumber(n, locale, { minimumIntegerDigits: 2, useGrouping: false });
    return h ? `${formatNumber(h, locale)}:${pad(m)}:${pad(s % 60)}` : `${pad(m)}:${pad(s % 60)}`;
}

const BYTE_UNITS = ['byte', 'kilobyte', 'megabyte', 'gigabyte'];

export function formatBytes(bytes: number, locale = 'en'): string {
    let value = bytes;
    let unit = 0;
    while (value >= 1024 && unit < BYTE_UNITS.length - 1) {
        value /= 1024;
        unit++;
    }
    return formatNumber(value, locale, {
        style: 'unit',
        unit: BYTE_UNITS[unit],
        maximumFractionDigits: unit && value < 10 ? 1 : 0,
    });
}

export function truncate(text: string, max: number): string {
    return text.length > max ? `${text.slice(0, max)}…` : text;
}

// "Ann", "Ann and Bob", "Ann, Bob and 3 others".
export function summarizeNames(names: string[], t: Translate): string {
    if (names.length <= 2) return t('common:names.list', { names });
    return t('common:names.andOthers', { first: names[0], second: names[1], count: names.length - 2 });
}

// Case- and accent-insensitive, so "jose" finds "José".
export const fold = (text: string): string =>
    text
        .normalize('NFD')
        .replace(/\p{Diacritic}/gu, '')
        .toLowerCase();
