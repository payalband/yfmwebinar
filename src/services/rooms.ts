// SPDX-License-Identifier: AGPL-3.0-only
import { createHash, randomBytes, scrypt, timingSafeEqual } from 'node:crypto';
import type { BinaryLike } from 'node:crypto';
import { promisify } from 'node:util';
import { PASSWORD_MAX } from '../../shared/constants.ts';

const scryptAsync = promisify<BinaryLike, BinaryLike, number, Buffer>(scrypt);

// A claimed room counts as active for this long even before the host's client connects.
export const CLAIM_GRACE_MS = 60_000;

// A room as LiveKit lists it, as far as isRoomActive is concerned.
export interface RoomLike {
    numParticipants: number;
}

// Runs `fn` once every earlier call for `key` has finished.
export type KeyedLock = <T>(key: string, fn: () => Promise<T>) => Promise<T>;

export async function hashPassword(password: string): Promise<string> {
    const salt = randomBytes(16);
    const hash = await scryptAsync(password, salt, 32);
    return `${salt.toString('base64')}:${hash.toString('base64')}`;
}

export async function verifyPassword(password: unknown, stored: string | undefined): Promise<boolean> {
    if (typeof password !== 'string' || !password || password.length > PASSWORD_MAX) return false;
    return verifyHash(password, stored);
}

// Whether `password` matches a `hashPassword` hash ("<salt>:<hash>", base64).
export async function verifyHash(password: unknown, stored: string | undefined): Promise<boolean> {
    const [salt, hash] = String(stored || '').split(':');
    if (!salt || !hash) return false;
    const expected = Buffer.from(hash, 'base64');
    const actual = await scryptAsync(String(password), Buffer.from(salt, 'base64'), expected.length);
    return expected.length > 0 && timingSafeEqual(actual, expected);
}

export const newHostKey = (): string => randomBytes(24).toString('base64url');
export const hashHostKey = (key: unknown): string => createHash('sha256').update(String(key)).digest('hex');

export function isHostKey(key: unknown, storedHash: unknown): boolean {
    if (typeof key !== 'string' || !key || key.length > 128 || typeof storedHash !== 'string') return false;
    const a = Buffer.from(hashHostKey(key), 'hex');
    const b = Buffer.from(storedHash, 'hex');
    return a.length === b.length && timingSafeEqual(a, b);
}

export function isRoomActive(
    room: RoomLike | null | undefined,
    meta: { claimedAt?: number },
    now: number = Date.now(),
): boolean {
    if (!room) return false;
    return room.numParticipants > 0 || now - (Number(meta.claimedAt) || 0) < CLAIM_GRACE_MS;
}

// Display names are compared case-, width- and spacing-insensitively ("Alex" = " alex ").
export const nameKey = (name: string): string => name.normalize('NFKC').trim().replace(/\s+/g, ' ').toLocaleLowerCase();

// Serializes async work per room so concurrent joins can't both claim the host role.
export function createKeyedLock(): KeyedLock {
    const tails = new Map<string, Promise<unknown>>();
    return async <T>(key: string, fn: () => Promise<T>): Promise<T> => {
        const prev = tails.get(key) || Promise.resolve();
        let release: (value?: unknown) => void = () => {};
        const current = new Promise((r) => (release = r));
        const tail = prev.then(() => current);
        tails.set(key, tail);
        await prev;
        try {
            return await fn();
        } finally {
            release();
            if (tails.get(key) === tail) tails.delete(key);
        }
    };
}
