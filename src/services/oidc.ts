// SPDX-License-Identifier: AGPL-3.0-only
import { createHash } from 'node:crypto';
import * as client from 'openid-client';
import { cookieHeader, createSigner, readCookie } from './host-auth.ts';
import type { Config } from '../config.ts';
import type { Request } from 'express';

// The OIDC_* settings.
export type OidcSettings = NonNullable<Config['hostAuth']['oidc']>;

export type SsoErrorCode = 'failed' | 'notAllowed';

// What the browser brings back from the provider (sealed in the state cookie): state, nonce, PKCE verifier,
// where to go afterwards and the redirect URI used.
interface PendingSignIn {
    s: string;
    n: string;
    v: string;
    r: string;
    ru: string;
}

// `picture`: the host's picture (see pictureFromClaims), '' without one or with OIDC_AVATARS off.
export type SignInResult =
    | { user: string; picture: string; returnTo: string; error?: undefined; reason?: undefined }
    | { user?: undefined; picture?: undefined; error: SsoErrorCode; returnTo: string; reason: Error };

export const OIDC_STATE_COOKIE = 'mtlk_oidc';
const STATE_PATH = '/api/auth/oidc';
// Time the host has to sign in at the provider.
const STATE_MAX_AGE_SEC = 600;
const MAX_USER_LENGTH = 254;
// Keeps the session cookie well within browsers' 4 KB limit.
const MAX_PICTURE_LENGTH = 1024;

// Where to go after signing in: a path on this site (never another origin), "/" otherwise.
export function safeReturnTo(value: unknown): string {
    const s = typeof value === 'string' ? value : '';
    if (!s.startsWith('/') || s.startsWith('//') || s.includes('\\') || s.length > 1024) return '/';
    const url = URL.parse(s, 'http://localhost');
    // Checked again after parsing, which resolves dot segments ("/.//evil.com" becomes "//evil.com").
    if (url?.origin !== 'http://localhost' || url.pathname.startsWith('//')) return '/';
    return `${url.pathname}${url.search}`;
}

// The lobby shows `sso_error` (failed / notAllowed) as a message and removes it from the address bar.
export function withSsoError(returnTo: string, code: string): string {
    const url = new URL(returnTo, 'http://localhost');
    url.searchParams.set('sso_error', code);
    return `${url.pathname}${url.search}`;
}

// The host's name: a verified email, else the provider's username, else its user id.
export function userFromClaims(claims: Record<string, unknown> = {}): string | null {
    const user = verifiedEmail(claims) || claims.preferred_username || claims.sub;
    return typeof user === 'string' && user ? user.toLowerCase().slice(0, MAX_USER_LENGTH) : null;
}

const verifiedEmail = (claims: Record<string, unknown>): string =>
    typeof claims.email === 'string' && claims.email_verified !== false ? claims.email.trim().toLowerCase() : '';

// The host's picture, like an account photo in Google Meet or Zoom: the provider's `picture` (an https:// link), else
// the Gravatar of their verified email (?d=404: no image when they have none, so the initials stay). '' if neither.
// Only signed-in people get one, so nobody can show someone else's face by typing their email as a name.
export function pictureFromClaims(claims: Record<string, unknown> = {}): string {
    const picture = typeof claims.picture === 'string' ? URL.parse(claims.picture) : null;
    if (picture?.protocol === 'https:' && picture.href.length <= MAX_PICTURE_LENGTH) return picture.href;
    const email = verifiedEmail(claims);
    if (!email) return '';
    return `https://gravatar.com/avatar/${createHash('sha256').update(email).digest('hex')}?s=160&d=404`;
}

// "alice@example.com" (or a username) allows exactly that user, "@example.com" a whole domain and "*" anyone.
export function createAllowlist(entries: readonly string[]): (user: unknown) => boolean {
    const list = entries.map((e) => e.toLowerCase());
    return (user) => {
        const u = String(user || '').toLowerCase();
        if (!u) return false;
        return list.some((e) => e === '*' || e === u || (e.startsWith('@') && u.endsWith(e)));
    };
}

class SsoError extends Error {
    code: SsoErrorCode;

    constructor(code: SsoErrorCode, message: string, cause?: unknown) {
        super(message, { cause });
        this.code = code;
    }
}

// Host sign-in with an OpenID Connect provider: the authorization code flow with PKCE, state and nonce.
// What the browser has to bring back (state, nonce, PKCE verifier) is kept in a short-lived signed cookie,
// so there's no server-side state. The provider's settings are discovered on first use (and again after
// a failure), so a provider that's down doesn't stop the app from starting. `callbackPath` is where the provider
// sends the host back to on this site (unless `redirectUrl` is set).
export function createOidc(
    { issuer, clientId, clientSecret, allowedUsers, name, scopes, redirectUrl, avatars }: OidcSettings,
    { secret, callbackPath }: { secret: string; callbackPath: string },
) {
    const allows = createAllowlist(allowedUsers);
    const stateSigner = createSigner<PendingSignIn>(secret, 'mirotalk-lk oidc state');
    const issuerUrl = new URL(issuer);
    let discovered: Promise<client.Configuration> | null = null;

    function configuration(): Promise<client.Configuration> {
        discovered ??= client
            .discovery(
                issuerUrl,
                clientId,
                undefined,
                clientSecret ? client.ClientSecretPost(clientSecret) : client.None(),
                // Plain http is only accepted outside production (see validateConfig), e.g. a local Keycloak. The
                // library marks this deprecated only to make it stand out.
                // oxlint-disable-next-line typescript/no-deprecated
                issuerUrl.protocol === 'http:' ? { execute: [client.allowInsecureRequests] } : undefined,
            )
            .catch((err: unknown) => {
                discovered = null;
                throw new SsoError('failed', `OIDC discovery failed for ${issuer}`, err);
            });
        return discovered;
    }

    const callbackUrl = (req: Request): string => redirectUrl || `${req.protocol}://${req.host}${callbackPath}`;
    const stateCookie = (value: string, maxAge: number, secure: boolean): string =>
        cookieHeader(OIDC_STATE_COOKIE, value, { path: STATE_PATH, maxAge, secure });

    // Returns the provider's sign-in URL and the cookie to set before redirecting there.
    async function begin(req: Request, returnTo: string): Promise<{ url: string; cookie: string }> {
        const config = await configuration();
        const redirectUri = callbackUrl(req);
        const verifier = client.randomPKCECodeVerifier();
        const state = client.randomState();
        const nonce = client.randomNonce();
        const url = client.buildAuthorizationUrl(config, {
            redirect_uri: redirectUri,
            scope: scopes,
            response_type: 'code',
            code_challenge: await client.calculatePKCECodeChallenge(verifier),
            code_challenge_method: 'S256',
            state,
            nonce,
        });
        const sealed = stateSigner.seal(
            { s: state, n: nonce, v: verifier, r: returnTo, ru: redirectUri },
            STATE_MAX_AGE_SEC,
        );
        return { url: url.href, cookie: stateCookie(sealed, STATE_MAX_AGE_SEC, req.secure) };
    }

    // Handles the provider's redirect back: `{ user, picture, returnTo }` or `{ error, returnTo }` (error: failed /
    // notAllowed).
    async function complete(req: Request): Promise<SignInResult> {
        const pending = stateSigner.open(readCookie(req.headers.cookie, OIDC_STATE_COOKIE));
        const returnTo = safeReturnTo(pending?.r);
        try {
            if (!pending) throw new SsoError('failed', 'OIDC sign-in state is missing or expired');
            if (req.query.error) throw new SsoError('failed', `OIDC provider returned "${String(req.query.error)}"`);
            const config = await configuration();
            const currentUrl = new URL(pending.ru);
            for (const [key, value] of Object.entries(req.query)) {
                if (typeof value === 'string') currentUrl.searchParams.set(key, value);
            }
            let tokens;
            try {
                tokens = await client.authorizationCodeGrant(config, currentUrl, {
                    pkceCodeVerifier: pending.v,
                    expectedState: pending.s,
                    expectedNonce: pending.n,
                    idTokenExpected: true,
                });
            } catch (err) {
                throw new SsoError('failed', 'OIDC code exchange failed', err);
            }
            const claims = tokens.claims();
            const user = userFromClaims(claims);
            if (!user || !allows(user)) throw new SsoError('notAllowed', `OIDC user "${user}" is not allowed`);
            return { user, picture: avatars ? pictureFromClaims(claims) : '', returnTo };
        } catch (err) {
            if (!(err instanceof SsoError)) throw err;
            return { error: err.code, returnTo, reason: err };
        }
    }

    const clearStateCookie = (secure: boolean): string => stateCookie('', 0, secure);

    return { name, allows, begin, complete, clearStateCookie };
}

export type Oidc = ReturnType<typeof createOidc>;
