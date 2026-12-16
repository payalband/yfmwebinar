// SPDX-License-Identifier: AGPL-3.0-only
import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import { HASHED_PREFIX, isHashedPassword } from '../config/host-passwords.ts';
import { hashPassword, verifyHash } from './rooms.ts';
import { safeEqual } from '../util.ts';
import type { HostUser } from '../config.ts';
import type { Request } from 'express';
import type { Oidc } from './oidc.ts';

export interface CookieOptions {
    path: string;
    maxAge: number;
    secure: boolean;
}

// Seals values (signed JSON that expires) and opens them again.
export interface Signer<T extends object> {
    seal(value: T, maxAgeSec: number): string;
    // The value, or null if it was tampered with or has expired.
    open(sealed: string | null | undefined): (T & { exp: number }) | null;
}

// A host session's cookie value: the username, whether they signed in with single sign-on, and then their picture.
interface HostSession {
    u: string;
    sso?: 1;
    p?: string;
}

// Who is signed in: their username, and their picture (an https:// link) or ''.
export interface SignedInHost {
    user: string;
    picture: string;
}

export { HASHED_PASSWORD_RE, isHashedPassword } from '../config/host-passwords.ts';

export const SESSION_COOKIE = 'mtlk_host';

// HOST_USERS passwords may be given hashed (see host-passwords.ts).
export const hashHostPassword = async (password: string): Promise<string> =>
    `${HASHED_PREFIX}${await hashPassword(password)}`;

const passwordMatches = (stored: string, password: string): Promise<boolean> | boolean =>
    isHashedPassword(stored) ? verifyHash(password, stored.slice(HASHED_PREFIX.length)) : safeEqual(stored, password);

export function readCookie(header: string | undefined, name: string): string {
    for (const part of String(header || '').split(';')) {
        const i = part.indexOf('=');
        if (i > 0 && part.slice(0, i).trim() === name) return part.slice(i + 1).trim();
    }
    return '';
}

export function cookieHeader(name: string, value: string, { path, maxAge, secure }: CookieOptions): string {
    return [
        `${name}=${value}`,
        `Path=${path}`,
        'HttpOnly',
        'SameSite=Lax',
        `Max-Age=${maxAge}`,
        ...(secure ? ['Secure'] : []),
    ].join('; ');
}

// Signs JSON values that expire after `maxAgeSec` (`purpose` keeps values signed for one use from being
// accepted for another). `open` returns the value, or null if it was tampered with or has expired.
export function createSigner<T extends object>(secret: string, purpose: string): Signer<T> {
    const key = createHmac('sha256', String(secret)).update(purpose).digest();
    const sign = (data: string) => createHmac('sha256', key).update(data).digest('base64url');
    return {
        seal(value, maxAgeSec) {
            const data = Buffer.from(JSON.stringify({ ...value, exp: Date.now() + maxAgeSec * 1000 })).toString(
                'base64url',
            );
            return `${data}.${sign(data)}`;
        },
        open(sealed) {
            const [data, sig] = String(sealed || '').split('.');
            if (!data || !sig) return null;
            const expected = Buffer.from(sign(data));
            const actual = Buffer.from(sig);
            if (expected.length !== actual.length || !timingSafeEqual(expected, actual)) return null;
            try {
                // Signed by seal(), so it's a value it sealed.
                const value = JSON.parse(Buffer.from(data, 'base64url').toString()) as T & { exp: number };
                return value.exp > Date.now() ? value : null;
            } catch {
                return null;
            }
        },
    };
}

// Optional host sign-in, with HOST_USERS passwords and/or single sign-on (`sso`, see services/oidc.ts).
// Sessions are stateless signed cookies, so they survive restarts and are revoked by removing the user
// from HOST_USERS / OIDC_ALLOWED_USERS, or all at once by changing SESSION_SECRET (LIVEKIT_API_SECRET if unset).
export function createHostAuth({
    users = [],
    secret,
    sessionHours = 12,
    sso = null,
}: {
    users?: HostUser[];
    secret: string;
    sessionHours?: number;
    sso?: Pick<Oidc, 'name' | 'allows'> | null;
}) {
    const enabled = users.length > 0 || Boolean(sso);
    const maxAgeSec = Math.round(sessionHours * 3600);
    const signer = createSigner<HostSession>(secret, 'mirotalk-lk host session');
    const cookie = (value: string, maxAge: number, secure: boolean) =>
        cookieHeader(SESSION_COOKIE, value, { path: '/api', maxAge, secure });

    // Checks every username (no early exit) and then one password, a made-up one for an unknown username, the
    // same way (hashed or not) as the others, so timing doesn't reveal which usernames exist.
    let decoy: Promise<string> | null = null;
    const decoyPassword = () => {
        if (!users.some((user) => isHashedPassword(user.password))) return Promise.resolve('');
        decoy ??= hashHostPassword(randomBytes(16).toString('hex'));
        return decoy;
    };

    // Resolves to the username, or null.
    async function verifyCredentials(username: string, password: string): Promise<string | null> {
        let match: HostUser | null = null;
        for (const user of users) {
            if (safeEqual(user.username, username)) match = user;
        }
        const stored = match?.password ?? (await decoyPassword());
        const ok = await passwordMatches(stored, password);
        return match && ok ? match.username : null;
    }

    // `viaSso` marks users who signed in with single sign-on, who are checked against its allowlist instead;
    // `picture` is theirs, from the provider (see pictureFromClaims).
    const sessionCookie = (username: string, secure: boolean, { viaSso = false, picture = '' } = {}): string =>
        cookie(
            signer.seal({ u: username, ...(viaSso ? { sso: 1 } : {}), ...(picture ? { p: picture } : {}) }, maxAgeSec),
            maxAgeSec,
            secure,
        );

    const clearCookie = (secure: boolean): string => cookie('', 0, secure);

    // Returns who is signed in, or null.
    function signedIn(req: Request): SignedInHost | null {
        if (!enabled) return null;
        const session = signer.open(readCookie(req.headers.cookie, SESSION_COOKIE));
        if (typeof session?.u !== 'string') return null;
        const known = session.sso ? Boolean(sso?.allows(session.u)) : users.some((user) => user.username === session.u);
        return known ? { user: session.u, picture: typeof session.p === 'string' ? session.p : '' } : null;
    }

    // Returns the signed-in username, or null.
    const userFrom = (req: Request): string | null => signedIn(req)?.user ?? null;

    return {
        enabled,
        password: users.length > 0,
        sso: sso?.name ?? null,
        verifyCredentials,
        sessionCookie,
        clearCookie,
        signedIn,
        userFrom,
    };
}

export type HostAuth = ReturnType<typeof createHostAuth>;
