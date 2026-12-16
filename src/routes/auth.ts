// SPDX-License-Identifier: AGPL-3.0-only
import { Router } from 'express';
import { HttpError } from '../errors.ts';
import { createLogger } from '../logger.ts';
import { safeReturnTo, withSsoError } from '../services/oidc.ts';
import { noStore } from '../util.ts';
import { parseLogin } from '../validation.ts';
import type { RequestHandler } from 'express';
import type { Logger } from '../logger.ts';
import type { HostAuth } from '../services/host-auth.ts';
import type { Oidc } from '../services/oidc.ts';
import type { AuthStatus, AuthUser } from '../../shared/api.ts';

// `sso` is the single sign-on provider (services/oidc.ts), or null.
export function createAuthRouter({
    hostAuth,
    sso,
    loginLimiter,
    ssoLimiter,
    logger: log = createLogger('auth'),
}: {
    hostAuth: HostAuth;
    sso: Oidc | null;
    loginLimiter: RequestHandler;
    ssoLimiter: RequestHandler;
    logger?: Logger;
}) {
    const router = Router();

    router.use(noStore);

    router.get('/', (req, res) => {
        const status: AuthStatus = {
            enabled: hostAuth.enabled,
            user: hostAuth.userFrom(req),
            password: hostAuth.password,
            sso: hostAuth.sso,
        };
        res.json(status);
    });

    router.post('/login', loginLimiter, async (req, res) => {
        if (!hostAuth.password) throw new HttpError(404, 'notFound');
        const { username, password } = parseLogin(req.body);
        const user = await hostAuth.verifyCredentials(username, password);
        if (!user) throw new HttpError(401, 'invalidCredentials');
        res.setHeader('Set-Cookie', hostAuth.sessionCookie(user, req.secure));
        const body: AuthUser = { user };
        res.json(body);
    });

    router.post('/logout', (req, res) => {
        res.setHeader('Set-Cookie', hostAuth.clearCookie(req.secure));
        res.json({ user: null });
    });

    // Single sign-on: the lobby navigates here (?returnTo=<its path>), we redirect to the provider, which
    // redirects back to /oidc/callback; the host then lands on `returnTo` again, signed in.
    router.get('/oidc/login', ssoLimiter, async (req, res) => {
        if (!sso) throw new HttpError(404, 'notFound');
        const returnTo = safeReturnTo(req.query.returnTo);
        try {
            const { url, cookie } = await sso.begin(req, returnTo);
            res.setHeader('Set-Cookie', cookie);
            res.redirect(url);
        } catch (err) {
            log.error('Single sign-on could not start', { error: err });
            res.redirect(withSsoError(returnTo, 'failed'));
        }
    });

    router.get('/oidc/callback', ssoLimiter, async (req, res) => {
        if (!sso) throw new HttpError(404, 'notFound');
        const { user, picture, error, reason, returnTo } = await sso.complete(req);
        const cookies = [sso.clearStateCookie(req.secure)];
        if (user) {
            cookies.push(hostAuth.sessionCookie(user, req.secure, { viaSso: true, picture }));
            log.info('Host signed in with single sign-on', { user });
        } else {
            log.warn('Single sign-on failed', { reason: reason?.message, error: reason?.cause });
        }
        res.setHeader('Set-Cookie', cookies);
        res.redirect(error ? withSsoError(returnTo, error) : returnTo);
    });

    return router;
}
