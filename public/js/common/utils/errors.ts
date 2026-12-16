// SPDX-License-Identifier: AGPL-3.0-only
// What to tell people when their camera, microphone or joining the meeting fails, in the UI language (`t`).
import type { Translate } from './format.ts';

// A property of something thrown (it may not be an object): `err?.[key]`.
export const fieldOf = (err: unknown, key: string): unknown =>
    (typeof err === 'object' || typeof err === 'function') && err !== null ? Reflect.get(err, key) : undefined;

// The message of something thrown (an Error's message, else the value as text), e.g. for a toast.
export const errorMessage = (err: unknown): string => (err instanceof Error ? err.message : String(err));

// `device`: 'camera', 'microphone', 'speaker' or 'device' (an i18next context, so each reads naturally).
export function mediaErrorMessage(err: unknown, device: string, t: Translate): string {
    const context = device;
    const name = fieldOf(err, 'name');
    if (name === 'NotAllowedError') return t('errors:media.notAllowed', { context });
    if (name === 'NotFoundError') return t('errors:media.notFound', { context });
    if (name === 'NotReadableError') return t('errors:media.notReadable', { context });
    return t('errors:media.failed', { context, message: fieldOf(err, 'message') || String(err) });
}

export function joinErrorMessage(err: unknown, t: Translate): string {
    // The server's error messages are already in the UI language (see api.ts).
    const message = fieldOf(err, 'message');
    if (fieldOf(err, 'name') === 'ApiError' && message) return String(message);
    const msg = String(message || '');
    if (/signal connection|websocket/i.test(msg)) return t('errors:join.mediaServer');
    if (/failed to fetch|networkerror/i.test(msg)) return t('errors:join.network');
    return t('errors:join.failed');
}
