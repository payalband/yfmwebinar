// SPDX-License-Identifier: AGPL-3.0-only
// The attendance report as a CSV file (RFC 4180): one row per visit, so someone who left and came back has a row
// each time. Times are in this browser's time zone, durations "h:mm:ss".
import type { AttendanceEntry } from '../../../../shared/api.ts';
import { ROLES } from '../../../../shared/constants.ts';
import type { Translate } from '../../common/utils.ts';

// Spreadsheet apps run a cell starting with one of these as a formula, and anyone can pick their name.
const FORMULA_START = /^[=+\-@\t\r]/;

// Excel splits a CSV file at the list separator of the computer's region: "," where the decimal mark is a point,
// ";" where it's a comma (e.g. Italy, Germany, Brazil). Other spreadsheet apps find either on their own.
export function csvSeparator(locale: string): ',' | ';' {
    return new Intl.NumberFormat(locale).format(1.5).includes(',') ? ';' : ',';
}

export function csvCell(value: string, separator = ','): string {
    const text = FORMULA_START.test(value) ? `'${value}` : value;
    return /["\r\n]/.test(text) || text.includes(separator) ? `"${text.replaceAll('"', '""')}"` : text;
}

export const pad = (n: number): string => String(n).padStart(2, '0');

// "2026-01-31 14:05:09", which spreadsheet apps read as a date and time.
function localTime(iso: string): string {
    const d = new Date(iso);
    return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
}

const hms = (seconds: number): string =>
    `${Math.floor(seconds / 3600)}:${pad(Math.floor((seconds % 3600) / 60))}:${pad(seconds % 60)}`;

function roleLabel(role: string, t: Translate): string {
    if (role === ROLES.HOST) return t('common:host');
    if (role === ROLES.COHOST) return t('common:cohost');
    return '';
}

// Someone still in the meeting has no time they left, nor a duration.
export function attendanceCsv(attendees: readonly AttendanceEntry[], t: Translate, separator = ','): string {
    const header = ['name', 'role', 'joined', 'left', 'duration'].map((column) => t(`room:attendance.${column}`));
    const rows = attendees.map((a) => [
        a.name,
        roleLabel(a.role, t),
        localTime(a.joinedAt),
        a.leftAt ? localTime(a.leftAt) : '',
        a.duration === null ? '' : hms(a.duration),
    ]);
    return [header, ...rows]
        .map((row) => `${row.map((cell) => csvCell(cell, separator)).join(separator)}\r\n`)
        .join('');
}
