// SPDX-License-Identifier: AGPL-3.0-only
// The key of an end-to-end encrypted meeting. It travels only in the link's fragment (`#key=...`): browsers never
// send the fragment to the server, so only people with the link can see and hear the meeting.

// 32 random bytes, base64url: what newE2eeKey makes. Longer or shorter keys from elsewhere work too, within reason.
const KEY_PATTERN = /^[A-Za-z0-9_-]{16,128}$/;

export function newE2eeKey(): string {
    const bytes = crypto.getRandomValues(new Uint8Array(32));
    return btoa(String.fromCharCode(...bytes))
        .replace(/\+/g, '-')
        .replace(/\//g, '_')
        .replace(/=+$/, '');
}

// The key in a URL fragment (`location.hash`, with or without its '#'), or null without a valid one.
export function e2eeKeyOf(hash: string): string | null {
    const key = new URLSearchParams(hash.replace(/^#/, '')).get('key');
    return key && KEY_PATTERN.test(key) ? key : null;
}

// The fragment for a link with `key` ('' without one).
export const e2eeFragment = (key: string | null | undefined): string => (key ? `#key=${key}` : '');
