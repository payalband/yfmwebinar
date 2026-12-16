// SPDX-License-Identifier: AGPL-3.0-only
// Turns environment variable strings into settings. Pure functions, without side effects.

// A setting as read from the environment: a string, or unset.
export type EnvValue = string | undefined;

export const toInt = (value: EnvValue, fallback: number): number => {
    const n = Number.parseInt(String(value), 10);
    return Number.isFinite(n) ? n : fallback;
};

export const toFloat = (value: EnvValue, fallback: number): number => {
    const n = Number.parseFloat(String(value));
    return Number.isFinite(n) ? n : fallback;
};

export const toBool = (value: EnvValue, fallback = false): boolean => {
    if (value === undefined || value === '') return fallback;
    return ['1', 'true', 'yes', 'on'].includes(String(value).toLowerCase());
};

export const csv = (value: EnvValue): string[] =>
    String(value || '')
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean);

export const toHttpUrl = (wsUrl: EnvValue): string => String(wsUrl || '').replace(/^ws(s?):\/\//, 'http$1://');

// "https://app.example.com" (a trailing "/" is fine) → its origin; null for paths, wildcards and other schemes.
export function toOrigin(value: string): string | null {
    const url = URL.parse(value);
    const exact = url && /^https?:$/.test(url.protocol) && url.pathname === '/' && !url.search && !url.hash;
    return exact && !url.username && !url.password && !url.hostname.includes('*') ? url.origin : null;
}

// The valid origins in `values` (`https://app.example.com/` -> `https://app.example.com`).
export const toOrigins = (values: readonly string[]): string[] => values.flatMap((value) => toOrigin(value) ?? []);

// TRUST_PROXY: "true" trusts one proxy in front of the app, whatever its address; a number trusts that many.
// Addresses ("loopback, uniquelocal", IPs or CIDRs, as Express's `trust proxy` takes them) trust only proxies
// there, so a client that reaches the app directly can't pass for another IP with X-Forwarded-For.
export function parseTrustProxy(value: EnvValue): false | number | string {
    const s = String(value ?? '').trim();
    if (!s || /^(0|false|no|off)$/i.test(s)) return false;
    if (/^(1|true|yes|on)$/i.test(s)) return 1;
    if (/^\d+$/.test(s)) return Number(s);
    return csv(s).join(', ');
}

// HOST_USERS="alice:pass1,bob:scrypt:<salt>:<hash>" – the password is everything after the first ":" (in plain
// text, or hashed with `npm run hash-password`).
export interface HostUser {
    username: string;
    // In plain text, or hashed ("scrypt:...", see config/host-passwords.ts).
    password: string;
}

export function parseHostUsers(value: EnvValue): HostUser[] {
    return String(value || '')
        .split(',')
        .map((entry) => entry.trim())
        .filter(Boolean)
        .map((entry) => {
            const i = entry.indexOf(':');
            return i < 0
                ? { username: entry, password: '' }
                : { username: entry.slice(0, i).trim(), password: entry.slice(i + 1) };
        });
}
