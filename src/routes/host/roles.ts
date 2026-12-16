// SPDX-License-Identifier: AGPL-3.0-only
import { Router } from 'express';
import { noStore } from '../../util.ts';
import { parseBoolean, parseTargetIdentity } from '../../validation.ts';
import type { RequestHandler } from 'express';
import type { RoleControls } from '../../services/host/roles.ts';

// Co-hosts and handing the host role over (services/host/roles.ts): only the host may.
export function createRolesRouter({
    roles,
    limiter,
    requireHost,
}: {
    roles: RoleControls;
    limiter: RequestHandler;
    requireHost: RequestHandler;
}) {
    const router = Router();
    const hostOnly: RequestHandler[] = [limiter, requireHost];

    router.post('/cohost', ...hostOnly, async (req, res) => {
        const identity = parseTargetIdentity(req.body, res.locals.host.identity);
        const enabled = parseBoolean(req.body, 'enabled');
        await roles.setCohost(res.locals.host.room, identity, enabled);
        res.json({ ok: true, cohost: enabled });
    });

    router.post('/transfer', ...hostOnly, async (req, res) => {
        await roles.transferHost(res.locals.host.room, parseTargetIdentity(req.body, res.locals.host.identity));
        res.json({ ok: true });
    });

    // Lets someone who was made host stay host after a page refresh. Each call replaces the previous key.
    router.post('/host-key', ...hostOnly, noStore, async (req, res) => {
        res.json({ ok: true, hostKey: await roles.rotateHostKey(res.locals.host.room) });
    });

    return router;
}
