// SPDX-License-Identifier: AGPL-3.0-only
import { spawnSync } from 'node:child_process';
import { createHash, generateKeyPairSync, randomBytes, sign } from 'node:crypto';
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import { parseHostUsers } from '../src/config.ts';
import { hashHostKey } from '../src/services/rooms.ts';
import { HASHED_PASSWORD_RE } from '../src/services/host-auth.ts';
import { createAllowlist, pictureFromClaims, safeReturnTo, userFromClaims } from '../src/services/oidc.ts';
import { loadConfig } from '../src/config/load.ts';
import { authConfig, config, fakeRoomService, roomMeta, roomOf, startServer } from './helpers.ts';
import type { Config } from '../src/config/load.ts';
import type { FakeRoomService, TestServer } from './helpers.ts';

let svc: FakeRoomService;
let server: TestServer;
let base: string;

before(async () => {
    svc = fakeRoomService();
    server = await startServer(config, { roomService: svc });
    base = server.base;
});

after(() => server.close());

// Sends a request to the app with host sign-in on, with an optional session cookie.
type AuthRequest = (method: string, pathname: string, body?: unknown, cookie?: string) => Promise<Response>;

async function withAuthApp(fn: (request: AuthRequest, server: TestServer) => Promise<void>) {
    const server = await startServer(authConfig(), { roomService: svc });
    const request: AuthRequest = (method, pathname, body, cookie) =>
        server.request(method, pathname, body ?? undefined, { cookie });
    try {
        await fn(request, server);
    } finally {
        await server.close();
    }
}

const sessionFrom = (res: Response): string | undefined => res.headers.get('set-cookie')?.split(';')[0];

test('host sign-in is disabled unless HOST_USERS is set', async () => {
    const status = await (await fetch(`${base}/api/auth`)).json();
    assert.deepEqual(status, { enabled: false, user: null, password: false, sso: null });
    const login = await fetch(`${base}/api/auth/login`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ username: 'alice', password: 'wonderland' }),
    });
    assert.equal(login.status, 404);
});

test('default host sign-in allows only admin with YFM@2026 and rejects other users', async () => {
    const defaultAuthConfig = loadConfig(
        {
            LIVEKIT_URL: config.livekit.url,
            LIVEKIT_API_KEY: config.livekit.apiKey,
            LIVEKIT_API_SECRET: config.livekit.apiSecret,
        },
        { rootDir: config.rootDir, version: 'test' },
    );
    const defaultServer = await startServer(defaultAuthConfig, { roomService: svc });
    try {
        for (const creds of [
            { username: 'other', password: 'YFM@2026' },
            { username: 'admin', password: 'wrong' },
            { username: 'alice', password: 'wonderland' },
        ]) {
            const bad = await defaultServer.request('POST', '/api/auth/login', creds);
            assert.equal(bad.status, 401);
            assert.equal(bad.headers.get('set-cookie'), null);
        }
        const ok = await defaultServer.request('POST', '/api/auth/login', {
            username: 'admin',
            password: 'YFM@2026',
        });
        assert.equal(ok.status, 200);
        assert.deepEqual(await ok.json(), { user: 'admin' });
        assert.ok(sessionFrom(ok));
    } finally {
        await defaultServer.close();
    }
});

test('host sign-in issues a signed session cookie', async () => {
    await withAuthApp(async (request) => {
        assert.deepEqual(await (await request('GET', '/api/auth')).json(), {
            enabled: true,
            user: null,
            password: true,
            sso: null,
        });

        const wrong = await request('POST', '/api/auth/login', { username: 'alice', password: 'nope' });
        assert.equal(wrong.status, 401);
        assert.equal(wrong.headers.get('set-cookie'), null);
        assert.equal((await request('POST', '/api/auth/login', { username: 'alice' })).status, 400);

        const ok = await request('POST', '/api/auth/login', { username: 'bob', password: 'b:with:colons' });
        assert.equal(ok.status, 200);
        assert.deepEqual(await ok.json(), { user: 'bob' });
        const setCookie = ok.headers.get('set-cookie') ?? '';
        assert.match(setCookie, /HttpOnly/);
        assert.match(setCookie, /SameSite=Lax/);
        assert.match(setCookie, /Path=\/api/);
        const cookie = sessionFrom(ok);
        assert(cookie);
        assert.deepEqual(await (await request('GET', '/api/auth', null, cookie)).json(), {
            enabled: true,
            user: 'bob',
            password: true,
            sso: null,
        });

        const [name, value] = cookie.split('=');
        const [data, sig] = value.split('.');
        const forged = Buffer.from(JSON.stringify({ u: 'alice', exp: Date.now() + 1e9 })).toString('base64url');
        const tampered = `${sig.startsWith('x') ? 'y' : 'x'}${sig.slice(1)}`;
        for (const bad of [`${name}=${forged}.${sig}`, `${name}=${data}.${tampered}`, `${name}=garbage`]) {
            assert.equal((await (await request('GET', '/api/auth', null, bad)).json()).user, null, bad);
        }

        const out = await request('POST', '/api/auth/logout', {}, cookie);
        assert.match(out.headers.get('set-cookie') ?? '', /Max-Age=0/);
    });
});

test('with host sign-in, guests can only join while a host is in the meeting', async () => {
    const room = 'auth-room';
    const expire = () => {
        const meta = roomMeta(svc, room);
        roomOf(svc, room).metadata = JSON.stringify({ ...meta, claimedAt: Date.now() - 120_000 });
    };
    await withAuthApp(async (request) => {
        const guestJoin = () => request('POST', '/api/token', { name: 'Guest', room });
        const status = async () => (await (await request('GET', `/api/rooms/${room}`)).json()).started;

        const early = await guestJoin();
        assert.equal(early.status, 403);
        assert.equal((await early.json()).code, 'MEETING_NOT_STARTED');
        assert.equal(svc.rooms.has(room), false);
        assert.equal(await status(), false);
        assert.equal((await request('GET', '/api/rooms/bad%20room')).status, 400);

        const login = await request('POST', '/api/auth/login', { username: 'alice', password: 'wonderland' });
        const cookie = sessionFrom(login);
        const host = await (
            await request('POST', '/api/token', { name: 'Alice', room, password: 'secret-pw' }, cookie)
        ).json();
        assert.equal(host.isHost, true);

        // Claimed, but the host hasn't connected yet.
        assert.equal(await status(), false);
        assert.equal((await guestJoin()).status, 403);

        svc.join(room, host.identity, [], { role: 'host' });
        assert.equal(await status(), true);
        const guest = await request('POST', '/api/token', { name: 'Guest', room, password: 'secret-pw' });
        assert.equal(guest.status, 200);
        assert.equal((await guest.json()).isHost, false);
        svc.join(room, 'guest-1');

        // The host leaves: the guest already inside keeps the room alive, but nobody new gets in.
        roomOf(svc, room).participants.delete(host.identity);
        expire();
        assert.equal(await status(), false);
        const blocked = await request('POST', '/api/token', { name: 'Late', room, password: 'secret-pw' });
        assert.equal(blocked.status, 403);
        assert.equal((await blocked.json()).code, 'MEETING_NOT_STARTED');

        // A signed-out host key doesn't restore the host role.
        const signedOut = await request('POST', '/api/token', { name: 'Alice', room, hostKey: host.hostKey });
        assert.equal(signedOut.status, 403);

        // The original host can come back (signed in, from the same tab) with their host key.
        const back = await (
            await request(
                'POST',
                '/api/token',
                { name: 'Alice', room, hostKey: host.hostKey, identity: host.identity },
                cookie,
            )
        ).json();
        assert.equal(back.isHost, true);
        assert.equal(roomMeta(svc, room).host, hashHostKey(host.hostKey));

        // Or another signed-in host takes over; the room password is kept.
        const other = await (await request('POST', '/api/token', { name: 'Bob', room }, cookie)).json();
        assert.equal(other.isHost, true);
        assert.equal(other.locked, true);
        assert.notEqual(other.hostKey, host.hostKey);

        // Once everyone has left, an old host key no longer starts the meeting without signing in.
        roomOf(svc, room).participants.clear();
        expire();
        const late = await request('POST', '/api/token', { name: 'Alice', room, hostKey: other.hostKey });
        assert.equal(late.status, 403);
    });
});

test('with host sign-in, a co-host keeps the meeting open but a signed-in host can still take over', async () => {
    const room = 'auth-cohost';
    await withAuthApp(async (request) => {
        const cookie = sessionFrom(
            await request('POST', '/api/auth/login', { username: 'alice', password: 'wonderland' }),
        );
        const host = await (await request('POST', '/api/token', { name: 'Alice', room }, cookie)).json();
        svc.connect(host);
        const guest = await (await request('POST', '/api/token', { name: 'Guest', room })).json();
        svc.join(room, guest.identity, [], { role: 'cohost' }, 'Guest');

        // The host leaves; the co-host still lets guests in.
        roomOf(svc, room).participants.delete(host.identity);
        svc.expireClaim(room);
        const late = await request('POST', '/api/token', { name: 'Late', room });
        assert.equal(late.status, 200);
        assert.equal((await late.json()).isHost, false);

        // A signed-in host becomes the new host rather than a guest.
        const bob = await (await request('POST', '/api/token', { name: 'Bob', room }, cookie)).json();
        assert.equal(bob.isHost, true);
        assert.ok(bob.hostKey);
    });
});

test('after a handover, the old host reconnecting with their join token is not a host', async () => {
    const room = 'auth-handover';
    await withAuthApp(async (request, server) => {
        const cookie = sessionFrom(
            await request('POST', '/api/auth/login', { username: 'alice', password: 'wonderland' }),
        );
        const host = await (await request('POST', '/api/token', { name: 'Alice', room }, cookie)).json();
        svc.connect(host);
        const guest = await (await request('POST', '/api/token', { name: 'Guest', room })).json();
        svc.connect(guest);
        assert.equal((await server.post('/api/host/transfer', { identity: guest.identity }, host.token)).status, 200);

        // The old host comes back with the token that still carries the host role, and makes no host requests.
        svc.connect(host);
        const role = (identity: string) => roomOf(svc, room).participants.get(identity)?.attributes.role;
        assert.equal(role(host.identity), 'host');

        // The new host leaves: a signed-in host can take over, and the stale host attribute is removed.
        roomOf(svc, room).participants.delete(guest.identity);
        const bob = await (await request('POST', '/api/token', { name: 'Bob', room }, cookie)).json();
        assert.equal(bob.isHost, true);
        await new Promise((resolve) => setImmediate(resolve));
        assert.equal(role(host.identity), undefined);
    });
});

// A minimal OpenID Connect provider: discovery, and a token endpoint that checks the client, redirect URI
// and PKCE verifier and returns an RS256-signed ID token. `approve(authUrl, claims)` stands in for the
// user signing in there and returns the URL the provider redirects the browser back to.
type OidcSettings = NonNullable<Config['hostAuth']['oidc']>;
type Claims = Record<string, unknown>;

async function fakeOidcProvider({
    clientId = 'mirotalk',
    clientSecret = 'provider-secret',
}: { clientId?: string; clientSecret?: string } = {}) {
    const { privateKey, publicKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
    const codes = new Map<
        string,
        { claims: Claims; nonce: string | null; challenge: string | null; redirectUri: string | null }
    >();
    const app = express();
    app.use(express.urlencoded({ extended: false }));
    const server = app.listen(0);
    await new Promise<void>((resolve) => server.once('listening', () => resolve()));
    const address = server.address();
    assert(address && typeof address !== 'string');
    const issuer = `http://127.0.0.1:${address.port}`;
    const b64 = (value: unknown) => Buffer.from(JSON.stringify(value)).toString('base64url');
    const idToken = (claims: Claims) => {
        const now = Math.floor(Date.now() / 1000);
        const body = `${b64({ alg: 'RS256', typ: 'JWT', kid: 'k1' })}.${b64({ iss: issuer, aud: clientId, iat: now, exp: now + 300, ...claims })}`;
        return `${body}.${sign('sha256', Buffer.from(body), privateKey).toString('base64url')}`;
    };

    app.get('/.well-known/openid-configuration', (req, res) =>
        res.json({
            issuer,
            authorization_endpoint: `${issuer}/authorize`,
            token_endpoint: `${issuer}/token`,
            jwks_uri: `${issuer}/jwks`,
            response_types_supported: ['code'],
            subject_types_supported: ['public'],
            id_token_signing_alg_values_supported: ['RS256'],
        }),
    );
    app.get('/jwks', (req, res) =>
        res.json({ keys: [{ ...publicKey.export({ format: 'jwk' }), kid: 'k1', alg: 'RS256', use: 'sig' }] }),
    );
    app.post('/token', (req, res) => {
        const grant = codes.get(req.body.code);
        codes.delete(req.body.code);
        const challenge = createHash('sha256').update(String(req.body.code_verifier)).digest('base64url');
        const valid =
            grant &&
            req.body.client_id === clientId &&
            req.body.client_secret === clientSecret &&
            req.body.redirect_uri === grant.redirectUri &&
            challenge === grant.challenge;
        if (!valid) return res.status(400).json({ error: 'invalid_grant' });
        res.json({
            access_token: 'access',
            token_type: 'Bearer',
            expires_in: 300,
            id_token: idToken({ ...grant.claims, nonce: grant.nonce }),
        });
    });

    return {
        issuer,
        oidc: (overrides: Partial<OidcSettings> = {}): OidcSettings => ({
            issuer,
            clientId,
            clientSecret,
            allowedUsers: ['@example.com', 'carol'],
            name: 'Acme',
            scopes: 'openid email profile',
            redirectUrl: '',
            avatars: true,
            ...overrides,
        }),
        approve(authUrl: string, claims: Claims): string {
            const params = new URL(authUrl).searchParams;
            const code = randomBytes(8).toString('hex');
            codes.set(code, {
                claims,
                nonce: params.get('nonce'),
                challenge: params.get('code_challenge'),
                redirectUri: params.get('redirect_uri'),
            });
            const callback = new URL(params.get('redirect_uri') ?? '');
            callback.searchParams.set('code', code);
            callback.searchParams.set('state', params.get('state') ?? '');
            return callback.href;
        },
        close: () => new Promise<void>((resolve) => server.close(() => resolve())),
    };
}

type OidcProvider = Awaited<ReturnType<typeof fakeOidcProvider>>;

const ssoConfig = (oidc: OidcSettings, users = ''): Config => ({
    ...config,
    hostAuth: {
        ...config.hostAuth,
        users: authConfig().hostAuth.users.filter((u) => users.includes(u.username)),
        sessionHours: 1,
        oidc,
    },
});

const get = (url: string, cookie?: string) =>
    fetch(url, { redirect: 'manual', headers: cookie ? { Cookie: cookie } : {} });
const cookieNamed = (res: Response, name: string) =>
    res.headers
        .getSetCookie()
        .find((c) => c.startsWith(`${name}=`))
        ?.split(';')[0];

// Signs in through the provider from `returnTo`: returns the callback's response.
async function ssoSignIn(server: TestServer, provider: OidcProvider, claims: Claims, returnTo = '/') {
    const start = await get(`${server.base}/api/auth/oidc/login?returnTo=${encodeURIComponent(returnTo)}`);
    assert.equal(start.status, 302);
    return get(provider.approve(start.headers.get('location') ?? '', claims), cookieNamed(start, 'mtlk_oidc'));
}

test('single sign-on signs hosts in through the OIDC provider', async () => {
    const provider = await fakeOidcProvider();
    const server = await startServer(ssoConfig(provider.oidc()), { roomService: svc });
    try {
        assert.deepEqual(await (await fetch(`${server.base}/api/auth`)).json(), {
            enabled: true,
            user: null,
            password: false,
            sso: 'Acme',
        });
        // Without HOST_USERS there's no password sign-in.
        assert.equal((await server.request('POST', '/api/auth/login', { username: 'a', password: 'b' })).status, 404);

        const start = await get(`${server.base}/api/auth/oidc/login?returnTo=${encodeURIComponent('/?room=sso')}`);
        assert.equal(start.status, 302);
        const authUrl = new URL(start.headers.get('location') ?? '');
        assert.equal(`${authUrl.origin}${authUrl.pathname}`, `${provider.issuer}/authorize`);
        const params = authUrl.searchParams;
        assert.equal(params.get('client_id'), 'mirotalk');
        assert.equal(params.get('response_type'), 'code');
        assert.equal(params.get('scope'), 'openid email profile');
        assert.equal(params.get('code_challenge_method'), 'S256');
        assert.equal(params.get('redirect_uri'), `${server.base}/api/auth/oidc/callback`);
        assert.ok(params.get('state') && params.get('nonce') && params.get('code_challenge'));
        const stateCookie = start.headers.getSetCookie().find((c) => c.startsWith('mtlk_oidc='));
        assert.match(stateCookie ?? '', /Path=\/api\/auth\/oidc; HttpOnly; SameSite=Lax; Max-Age=600/);

        const claims = { sub: 'u1', email: 'Alice@Example.com', email_verified: true };
        const back = await get(provider.approve(authUrl.href, claims), cookieNamed(start, 'mtlk_oidc'));
        assert.equal(back.status, 302);
        assert.equal(back.headers.get('location'), '/?room=sso');
        assert.match(back.headers.getSetCookie().find((c) => c.startsWith('mtlk_oidc=')) ?? '', /Max-Age=0/);
        const session = cookieNamed(back, 'mtlk_host');
        assert.equal((await (await get(`${server.base}/api/auth`, session)).json()).user, 'alice@example.com');

        // The signed-in host can start a meeting.
        const host = await server.request(
            'POST',
            '/api/token',
            { name: 'Alice', room: 'sso-room' },
            { cookie: session },
        );
        assert.equal((await host.json()).isHost, true);

        // A used code, a state that isn't the browser's, or no sign-in state at all doesn't sign anyone in.
        const replay = await get(back.url, cookieNamed(start, 'mtlk_oidc'));
        assert.equal(replay.headers.get('location'), '/?room=sso&sso_error=failed');
        assert.equal(cookieNamed(replay, 'mtlk_host'), undefined);
        const forged = new URL(provider.approve(authUrl.href, claims));
        forged.searchParams.set('state', 'attacker-state');
        const wrongState = await get(forged.href, cookieNamed(start, 'mtlk_oidc'));
        assert.equal(wrongState.headers.get('location'), '/?room=sso&sso_error=failed');
        assert.equal(cookieNamed(wrongState, 'mtlk_host'), undefined);
        const noState = await get(provider.approve(authUrl.href, claims));
        assert.equal(noState.headers.get('location'), '/?sso_error=failed');
        assert.equal(cookieNamed(noState, 'mtlk_host'), undefined);
    } finally {
        await server.close();
        await provider.close();
    }
});

test('single sign-on only lets in allowed users, and sessions end when they are no longer allowed', async () => {
    const provider = await fakeOidcProvider();
    const server = await startServer(ssoConfig(provider.oidc(), 'alice'), { roomService: svc });
    try {
        assert.equal((await (await fetch(`${server.base}/api/auth`)).json()).password, true);
        const outsider = await ssoSignIn(server, provider, { sub: 'u2', email: 'eve@evil.com' }, '/?room=x');
        assert.equal(outsider.headers.get('location'), '/?room=x&sso_error=notAllowed');
        assert.equal(cookieNamed(outsider, 'mtlk_host'), undefined);
        // An unverified email doesn't count; the provider's username is used instead.
        const unverified = await ssoSignIn(server, provider, {
            sub: 'u3',
            email: 'mallory@example.com',
            email_verified: false,
            preferred_username: 'mallory',
        });
        assert.equal(unverified.headers.get('location'), '/?sso_error=notAllowed');
        const carol = await ssoSignIn(server, provider, { sub: 'u4', preferred_username: 'Carol' });
        const session = cookieNamed(carol, 'mtlk_host');
        assert.equal((await (await get(`${server.base}/api/auth`, session)).json()).user, 'carol');

        // Taken off OIDC_ALLOWED_USERS: the existing session no longer counts.
        const stricter = await startServer(ssoConfig(provider.oidc({ allowedUsers: ['@example.com'] })), {
            roomService: svc,
        });
        assert.equal((await (await get(`${stricter.base}/api/auth`, session)).json()).user, null);
        await stricter.close();
    } finally {
        await server.close();
        await provider.close();
    }
});

test('single sign-on gives signed-in hosts their picture in meetings, never guests', async () => {
    const provider = await fakeOidcProvider();
    const server = await startServer(ssoConfig(provider.oidc()), { roomService: svc });
    const noAvatars = await startServer(ssoConfig(provider.oidc({ avatars: false })), { roomService: svc });
    // Joins like LiveKit does, and returns the attributes the token gave the participant.
    const join = async (srv: TestServer, room: string, { cookie = '', name = 'Ann' } = {}) => {
        const res = await srv.request('POST', '/api/token', { name, room }, cookie ? { cookie } : {});
        assert.equal(res.status, 200);
        const joined = await res.json();
        svc.connect(joined);
        return roomOf(svc, room).participants.get(joined.identity)?.attributes ?? {};
    };
    try {
        const picture = 'https://lh3.example.com/a/photo=s96-c';
        const signIn = async (srv: TestServer) =>
            cookieNamed(await ssoSignIn(srv, provider, { sub: 'u1', email: 'ann@example.com', picture }), 'mtlk_host');
        assert.equal((await join(server, 'pic-room', { cookie: await signIn(server) })).avatar, picture);
        // A guest joining the same meeting gets none, whatever name they type.
        assert.equal((await join(server, 'pic-room', { name: 'ann@example.com' })).avatar, undefined);
        // OIDC_AVATARS=false: no picture, and the page may not load images from other sites.
        assert.equal((await join(noAvatars, 'other-room', { cookie: await signIn(noAvatars) })).avatar, undefined);
        const csp = async (srv: TestServer) => (await fetch(`${srv.base}/`)).headers.get('content-security-policy');
        assert.match((await csp(server)) ?? '', /img-src 'self' data: blob: https:/);
        assert.doesNotMatch((await csp(noAvatars)) ?? '', /img-src[^;]*https:/);
    } finally {
        await server.close();
        await noAvatars.close();
        await provider.close();
    }
});

test('single sign-on reports an unreachable provider back to the lobby', async () => {
    const provider = await fakeOidcProvider();
    const oidc = provider.oidc();
    await provider.close();
    const server = await startServer(ssoConfig(oidc), { roomService: svc });
    try {
        const start = await get(`${server.base}/api/auth/oidc/login?returnTo=${encodeURIComponent('/?room=r')}`);
        assert.equal(start.status, 302);
        assert.equal(start.headers.get('location'), '/?room=r&sso_error=failed');
        assert.equal((await get(`${base}/api/auth/oidc/login`)).status, 404);
    } finally {
        await server.close();
    }
});

test('single sign-on helpers: return paths, user names and the allowlist', () => {
    for (const bad of [
        'https://evil.com',
        '//evil.com/x',
        '/\\evil.com',
        '/\t/evil.com',
        '/.//evil.com',
        '/a/..//evil.com',
        'javascript:alert(1)',
        '',
        undefined,
        ['/a'],
    ]) {
        assert.equal(safeReturnTo(bad), '/', String(bad));
    }
    assert.equal(safeReturnTo('/?room=abc#frag'), '/?room=abc');

    assert.equal(userFromClaims({ sub: 'S1', email: 'A@B.com' }), 'a@b.com');
    assert.equal(
        userFromClaims({ sub: 'S1', email: 'a@b.com', email_verified: false, preferred_username: 'ann' }),
        'ann',
    );
    assert.equal(userFromClaims({ sub: 'S1' }), 's1');
    assert.equal(userFromClaims({}), null);

    assert.equal(pictureFromClaims({ picture: 'https://idp.example/me.png' }), 'https://idp.example/me.png');
    // Without an https:// picture, the verified email's Gravatar (none for an unverified email).
    const gravatar = createHash('sha256').update('ann@example.com').digest('hex');
    for (const picture of [
        undefined,
        'http://idp.example/me.png',
        'javascript:alert(1)',
        `https://x.y/${'a'.repeat(1100)}`,
    ]) {
        assert.equal(
            pictureFromClaims({ picture, email: ' Ann@Example.com ' }),
            `https://gravatar.com/avatar/${gravatar}?s=160&d=404`,
        );
    }
    assert.equal(pictureFromClaims({ email: 'ann@example.com', email_verified: false }), '');
    assert.equal(pictureFromClaims({ sub: 'S1' }), '');

    const allows = createAllowlist(['@example.com', 'Bob@Other.org']);
    assert.equal(allows('ann@example.com'), true);
    assert.equal(allows('bob@other.org'), true);
    assert.equal(allows('ann@sub.example.com'), false);
    assert.equal(allows('ann@example.com.evil.org'), false);
    assert.equal(allows('example.com'), false);
    assert.equal(createAllowlist(['*'])('anyone'), true);
});

test('host sessions are signed with SESSION_SECRET when set, independent of the LiveKit keys', async () => {
    const withSecrets = (apiSecret: string, sessionSecret: string): Config => {
        const cfg = authConfig();
        return { ...cfg, livekit: { ...cfg.livekit, apiSecret }, hostAuth: { ...cfg.hostAuth, sessionSecret } };
    };
    const signedIn = async (cfg: Config, cookie?: string) => {
        const server = await startServer(cfg, { roomService: svc });
        try {
            if (!cookie) {
                const res = await server.request('POST', '/api/auth/login', {
                    username: 'alice',
                    password: 'wonderland',
                });
                return sessionFrom(res);
            }
            return (await (await server.request('GET', '/api/auth', undefined, { cookie })).json()).user;
        } finally {
            await server.close();
        }
    };
    const session = 'session-secret-'.padEnd(40, 'x');
    const cookie = await signedIn(withSecrets('livekit-secret-1'.padEnd(40, '1'), session));
    // New LiveKit keys: still signed in. A new SESSION_SECRET: signed out.
    assert.equal(await signedIn(withSecrets('livekit-secret-2'.padEnd(40, '2'), session), cookie), 'alice');
    assert.equal(
        await signedIn(withSecrets('livekit-secret-1'.padEnd(40, '1'), 'other'.padEnd(40, 'y')), cookie),
        null,
    );
});

test('HOST_USERS passwords may be hashed with npm run hash-password', async () => {
    const run = spawnSync(process.execPath, ['src/cli/hash-password.ts'], { input: 'rabbit-hole\n', encoding: 'utf8' });
    assert.equal(run.status, 0, run.stderr);
    const hash = run.stdout.trim();
    assert.match(hash, HASHED_PASSWORD_RE);
    assert.equal(spawnSync(process.execPath, ['src/cli/hash-password.ts'], { input: 'short' }).status, 1);

    const users = parseHostUsers(`carol:${hash},dave:plain-text`);
    const server = await startServer(
        { ...config, hostAuth: { ...config.hostAuth, users, sessionHours: 1 } },
        { roomService: svc },
    );
    const login = (username: string, password: string) =>
        server.request('POST', '/api/auth/login', { username, password });
    try {
        assert.equal((await login('carol', 'rabbit-hole')).status, 200);
        assert.equal((await login('carol', hash)).status, 401);
        assert.equal((await login('carol', 'wrong')).status, 401);
        assert.equal((await login('dave', 'plain-text')).status, 200);
        assert.equal((await login('nobody', 'rabbit-hole')).status, 401);
    } finally {
        await server.close();
    }
});
