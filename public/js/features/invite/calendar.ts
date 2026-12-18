// SPDX-License-Identifier: AGPL-3.0-only
// Pure helpers (no DOM access) for "Add to calendar & send invitation" on the share card: time zone math,
// the .ics file, Google / Outlook links, the invitation text and email addresses. Times are epoch ms; a
// meeting is { title, start, end, timeZone, url, uid?, locked? }. Calendar times are sent in UTC, which every
// calendar converts correctly; the time zone is what calendars show the event in and what the invitation names.

import type { Translate } from '../../common/utils.ts';

// A meeting to invite people to.
export interface CalendarMeeting {
    title: string;
    start: number;
    end: number;
    timeZone: string;
    url: string;
    uid?: string;
    locked?: boolean;
}

const pad = (n: number, size = 2): string => String(n).padStart(size, '0');

// A query string with spaces as %20: some mail apps and Outlook show "+" literally.
const query = (params: Record<string, string>): string => new URLSearchParams(params).toString().replace(/\+/g, '%20');

export function isValidTimeZone(timeZone: unknown): timeZone is string {
    if (typeof timeZone !== 'string' || !timeZone) return false;
    try {
        new Intl.DateTimeFormat('en', { timeZone });
        return true;
    } catch {
        return false;
    }
}

// The browser's time zone (IANA name), UTC when unknown.
export function localTimeZone(): string {
    const zone = Intl.DateTimeFormat().resolvedOptions().timeZone;
    return isValidTimeZone(zone) ? zone : 'UTC';
}

// Every IANA time zone the browser knows, sorted, always including `extra` (the browser's own zone may be an
// alias missing from the list, e.g. Asia/Calcutta).
export function timeZones(extra: string[] = []): string[] {
    const known = typeof Intl.supportedValuesOf === 'function' ? Intl.supportedValuesOf('timeZone') : [];
    return [...new Set([...known, 'UTC', ...extra.filter(isValidTimeZone)])].sort();
}

const offsetFormats = new Map<string, Intl.DateTimeFormat>();

// The time zone's offset from UTC at `ts`, in ms (positive east of Greenwich).
export function timeZoneOffset(ts: number, timeZone: string): number {
    let format = offsetFormats.get(timeZone);
    if (!format) {
        format = new Intl.DateTimeFormat('en-US', {
            timeZone,
            hourCycle: 'h23',
            year: 'numeric',
            month: 'numeric',
            day: 'numeric',
            hour: 'numeric',
            minute: 'numeric',
            second: 'numeric',
        });
        offsetFormats.set(timeZone, format);
    }
    const parts: Record<string, number> = Object.fromEntries(
        format.formatToParts(ts).map(({ type, value }) => [type, Number(value)]),
    );
    const part = (type: string) => parts[type] ?? 0;
    const wall = Date.UTC(part('year'), part('month') - 1, part('day'), part('hour'), part('minute'), part('second'));
    return wall - (ts - (((ts % 1000) + 1000) % 1000));
}

// "GMT+05:30", "GMT-08:00" or "GMT".
export function gmtOffset(ts: number, timeZone: string): string {
    const minutes = Math.round(timeZoneOffset(ts, timeZone) / 60_000);
    if (!minutes) return 'GMT';
    const abs = Math.abs(minutes);
    return `GMT${minutes < 0 ? '-' : '+'}${pad(Math.floor(abs / 60))}:${pad(abs % 60)}`;
}

// The instant (epoch ms) of a wall-clock date ('YYYY-MM-DD') and time ('HH:MM') in a time zone, or NaN.
// A time skipped by a daylight saving change moves forward, like calendars do.
export function zonedTimeToUtc(date: string, time: string, timeZone: string): number {
    const d = /^(\d{4})-(\d{2})-(\d{2})$/.exec(date || '');
    const t = /^(\d{2}):(\d{2})(?::\d{2})?$/.exec(time || '');
    if (!d || !t || !isValidTimeZone(timeZone)) return NaN;
    const [year = 0, month = 0, day = 0, hour = 0, minute = 0] = [d[1], d[2], d[3], t[1], t[2]].map(Number);
    if (month < 1 || month > 12 || day < 1 || day > 31 || hour > 23 || minute > 59) return NaN;
    const wall = Date.UTC(year, month - 1, day, hour, minute);
    if (new Date(wall).getUTCDate() !== day) return NaN;
    // Guess with the offset at the wall time, then correct once; still different offsets mean a skipped time.
    const o1 = timeZoneOffset(wall, timeZone);
    const o2 = timeZoneOffset(wall - o1, timeZone);
    if (o1 === o2) return wall - o1;
    const o3 = timeZoneOffset(wall - o2, timeZone);
    return o2 === o3 ? wall - o2 : wall - Math.min(o2, o3);
}

// { date: 'YYYY-MM-DD', time: 'HH:MM' } of an instant in a time zone, for date and time inputs.
export function utcToZonedParts(ts: number, timeZone: string): { date: string; time: string } {
    const wall = new Date(ts + timeZoneOffset(ts, timeZone));
    return {
        date: `${pad(wall.getUTCFullYear(), 4)}-${pad(wall.getUTCMonth() + 1)}-${pad(wall.getUTCDate())}`,
        time: `${pad(wall.getUTCHours())}:${pad(wall.getUTCMinutes())}`,
    };
}

// The next whole `minutes` step after `now` (the default start of a new event, like Google Calendar).
export const roundUpTo = (now: number, minutes: number): number =>
    Math.ceil(now / (minutes * 60_000)) * minutes * 60_000;

// "20261123T174500Z"
export const icsTime = (ts: number): string =>
    new Date(ts)
        .toISOString()
        .replace(/[-:]/g, '')
        .replace(/\.\d{3}/, '');

const escapeIcs = (text: unknown): string =>
    String(text ?? '')
        .replace(/\\/g, '\\\\')
        .replace(/;/g, '\\;')
        .replace(/,/g, '\\,')
        .replace(/\r?\n/g, '\\n');

// Content lines longer than 75 bytes continue on the next line after a space (RFC 5545 3.1), without splitting
// a UTF-8 character.
function foldIcsLine(line: string): string {
    const encoder = new TextEncoder();
    const out: string[] = [];
    let current = '';
    let bytes = 0;
    for (const char of line) {
        const size = encoder.encode(char).length;
        if (bytes + size > (out.length ? 74 : 75)) {
            out.push(current);
            current = '';
            bytes = 0;
        }
        current += char;
        bytes += size;
    }
    out.push(current);
    return out.join('\r\n ');
}

// A standard iCalendar (RFC 5545) file with one event and a reminder 10 minutes before it starts.
export function buildIcs(meeting: CalendarMeeting, { description = '', now = Date.now() } = {}): string {
    const lines = [
        'BEGIN:VCALENDAR',
        'VERSION:2.0',
        'PRODID:-//YFM Webinar//Meeting invitation//EN',
        'CALSCALE:GREGORIAN',
        'METHOD:PUBLISH',
        'BEGIN:VEVENT',
        `UID:${escapeIcs(meeting.uid || `${icsTime(meeting.start)}-${Math.random().toString(36).slice(2)}@yfmwebinar`)}`,
        `DTSTAMP:${icsTime(now)}`,
        `DTSTART:${icsTime(meeting.start)}`,
        `DTEND:${icsTime(meeting.end)}`,
        `SUMMARY:${escapeIcs(meeting.title)}`,
        `DESCRIPTION:${escapeIcs(description)}`,
        `LOCATION:${escapeIcs(meeting.url)}`,
        `URL:${escapeIcs(meeting.url)}`,
        'STATUS:CONFIRMED',
        'TRANSP:OPAQUE',
        'BEGIN:VALARM',
        'ACTION:DISPLAY',
        `DESCRIPTION:${escapeIcs(meeting.title)}`,
        'TRIGGER:-PT10M',
        'END:VALARM',
        'END:VEVENT',
        'END:VCALENDAR',
    ];
    return `${lines.map(foldIcsLine).join('\r\n')}\r\n`;
}

export function googleCalendarUrl(meeting: CalendarMeeting, { description = '' } = {}): string {
    const params = query({
        action: 'TEMPLATE',
        text: meeting.title,
        dates: `${icsTime(meeting.start)}/${icsTime(meeting.end)}`,
        ctz: meeting.timeZone,
        details: description,
        location: meeting.url,
    });
    return `https://calendar.google.com/calendar/render?${params}`;
}

// Outlook on the web (outlook.live.com sends work and school accounts on to Microsoft 365).
export function outlookCalendarUrl(meeting: CalendarMeeting, { description = '' } = {}): string {
    const iso = (ts: number) => new Date(ts).toISOString().replace(/\.\d{3}Z$/, 'Z');
    const params = query({
        path: '/calendar/action/compose',
        rru: 'addevent',
        subject: meeting.title,
        startdt: iso(meeting.start),
        enddt: iso(meeting.end),
        body: description,
        location: meeting.url,
    });
    return `https://outlook.live.com/calendar/0/deeplink/compose?${params}`;
}

// "Monday, November 23, 2026 at 6:45 PM" in the meeting's time zone.
export function formatStartTime(start: number, timeZone: string, locale = 'en'): string {
    return new Intl.DateTimeFormat(locale, {
        dateStyle: 'full',
        timeStyle: 'short',
        timeZone,
    }).format(start);
}

// "Monday, November 23, 2026, 6:45 – 7:45 PM" in the meeting's time zone.
export function formatMeetingTime(meeting: CalendarMeeting, locale = 'en'): string {
    const format = new Intl.DateTimeFormat(locale, {
        dateStyle: 'full',
        timeStyle: 'short',
        timeZone: meeting.timeZone,
    });
    return typeof format.formatRange === 'function'
        ? format.formatRange(meeting.start, meeting.end)
        : `${format.format(meeting.start)} – ${format.format(meeting.end)}`;
}

// "Europe/Rome (GMT+01:00)"
export const formatTimeZone = (timeZone: string, ts: number): string =>
    `${timeZone.replace(/_/g, ' ')} (${gmtOffset(ts, timeZone)})`;

// "45 minutes", "1 hour", "1.5 hours" in the UI language.
export function formatMinutes(minutes: number, locale = 'en'): string {
    const hours = minutes >= 60;
    return new Intl.NumberFormat(locale, {
        style: 'unit',
        unit: hours ? 'hour' : 'minute',
        unitDisplay: 'long',
        maximumFractionDigits: 2,
    }).format(hours ? minutes / 60 : minutes);
}

// The plain-text invitation (for the clipboard, email body and calendar event description). `t` is i18next's.
export function invitationText(meeting: CalendarMeeting, t: Translate, locale = 'en'): string {
    return [
        t('room:calendar.invitation.intro'),
        '',
        meeting.title,
        formatMeetingTime(meeting, locale),
        t('room:calendar.invitation.timeZone', { timeZone: formatTimeZone(meeting.timeZone, meeting.start) }),
        '',
        t('room:calendar.invitation.join'),
        meeting.url,
        ...(meeting.locked ? ['', t('room:calendar.invitation.locked')] : []),
    ].join('\n');
}

const EMAIL = /^[^\s@<>()[\]\\,;:"]+@[^\s@<>()[\]\\,;:"]+\.[^\s@<>()[\]\\,;:"]+$/;
export const EMAILS_MAX = 50;

// Addresses separated by commas, semicolons, spaces or new lines ("Ann Lee <ann@example.com>" works too, as
// pasted from an email app): { valid: [unique addresses], invalid: [what isn't an address] }.
export function parseEmails(text: unknown): { valid: string[]; invalid: string[] } {
    const valid = new Map<string, string>();
    const invalid: string[] = [];
    const tokens = String(text ?? '')
        .replace(/[^<>,;\n]*<([^<>]*)>/g, ' $1 ')
        .split(/[\s,;]+/)
        .filter(Boolean);
    for (const token of tokens) {
        const address = token.replace(/^mailto:/i, '');
        if (EMAIL.test(address) && address.length <= 254) {
            if (!valid.has(address.toLowerCase())) valid.set(address.toLowerCase(), address);
        } else invalid.push(token);
    }
    return { valid: [...valid.values()], invalid };
}

// A mailto: link that opens the user's email app with the invitation ready to send.
export function mailtoUrl({
    to = [],
    subject = '',
    body = '',
}: {
    to?: string[];
    subject?: string;
    body?: string;
}): string {
    const recipients = to.map((address) => encodeURIComponent(address).replace(/%40/g, '@')).join(',');
    return `mailto:${recipients}?${query({ subject, body })}`;
}

// A file name for the .ics file: "meeting-title.ics".
export function icsFileName(title: unknown): string {
    const base = String(title ?? '')
        .normalize('NFKD')
        .replace(/[\u0300-\u036f]/g, '')
        .replace(/[^\p{L}\p{N}]+/gu, '-')
        .replace(/^-+|-+$/g, '')
        .slice(0, 60)
        .toLowerCase();
    return `${base || 'meeting'}.ics`;
}
