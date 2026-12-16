// SPDX-License-Identifier: AGPL-3.0-only
// Small helpers shared by the server's routes and services.
import { createHash, timingSafeEqual } from 'node:crypto';
import type { FileHandle } from 'node:fs/promises';
import type { Request, RequestHandler } from 'express';

// Whether `value` is an object whose fields can be read (e.g. a parsed JSON body).
export const isRecord = (value: unknown): value is Record<string, unknown> =>
    typeof value === 'object' && value !== null;

// The fields of a request body (parsed JSON: untrusted), or none.
export const fieldsOf = (value: unknown): Record<string, unknown> => (isRecord(value) ? value : {});

// A property of something that may not be an object (e.g. a thrown value): `value?.[key]`.
export const fieldOf = (value: unknown, key: string): unknown =>
    (typeof value === 'object' || typeof value === 'function') && value !== null ? Reflect.get(value, key) : undefined;

// The message of something thrown, else the value as text (`err?.message || String(err)`).
export const errorMessage = (err: unknown): string => {
    const message = fieldOf(err, 'message');
    return message ? String(message) : String(err);
};

export const sha256 = (value: unknown): Buffer => createHash('sha256').update(String(value)).digest();

// Constant-time string comparison. Hashing first gives equal-length buffers, so the length isn't leaked either.
export const safeEqual = (a: unknown, b: unknown): boolean => timingSafeEqual(sha256(a), sha256(b));

// The token of an `Authorization: Bearer <token>` header, or ''.
export const bearerToken = (req: Request): string =>
    /^Bearer\s+(\S+)$/i.exec(req.get('authorization') || '')?.[1] ?? '';

// Middleware for answers that must never be cached (tokens, keys, per-user state).
export const noStore: RequestHandler = (req, res, next) => {
    res.setHeader('Cache-Control', 'no-store');
    next();
};

export const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

// Writes all of `data` to the open `file` at `position`: a single write may write less (e.g. on network storage).
export async function writeAll(file: FileHandle, data: Uint8Array, position: number): Promise<void> {
    for (let offset = 0; offset < data.length;) {
        const { bytesWritten } = await file.write(data, offset, data.length - offset, position + offset);
        if (!bytesWritten) throw new Error('Could not write to the file');
        offset += bytesWritten;
    }
}

const ATTR_ESCAPES: Record<string, string> = { '&': '&amp;', '"': '&quot;', '<': '&lt;', '>': '&gt;' };

export const escapeAttr = (value: unknown): string => String(value).replace(/[&"<>]/g, (c) => ATTR_ESCAPES[c] ?? c);

// The origin of an http:// or https:// URL, or null.
export function httpOrigin(value: string): string | null {
    const url = URL.parse(value);
    return url && /^https?:$/.test(url.protocol) ? url.origin : null;
}
