// SPDX-License-Identifier: AGPL-3.0-only
import { Router } from 'express';
import { noStore } from '../../util.ts';
import { parseBoolean, parseRequestId } from '../../validation.ts';
import type { Request, RequestHandler } from 'express';
import type { WaitingRoomControls } from '../../services/host/waiting-room.ts';
import { fieldsOf } from '../../util.ts';

// The waiting room (services/host/waiting-room.ts), for hosts and co-hosts. Requests are admitted or denied by
// their public `id`.
export function createWaitingRoomRouter({
    waitingRoom,
    limiter,
    requireModerator,
}: {
    waitingRoom: WaitingRoomControls;
    limiter: RequestHandler;
    requireModerator: RequestHandler;
}) {
    const router = Router();
    const moderatorOnly: RequestHandler[] = [limiter, requireModerator];
    const requestId = (req: Request) => parseRequestId(fieldsOf(req.body).id);

    router.get('/waiting', ...moderatorOnly, noStore, async (req, res) => {
        res.json({ waiting: await waitingRoom.list(res.locals.host.room) });
    });

    // Turning the waiting room off lets everyone who is waiting in.
    router.post('/waiting-room', ...moderatorOnly, async (req, res) => {
        const enabled = parseBoolean(req.body, 'enabled');
        res.json({ ok: true, enabled, admitted: await waitingRoom.setEnabled(res.locals.host.room, enabled) });
    });

    router.post('/admit', ...moderatorOnly, async (req, res) => {
        await waitingRoom.admit(res.locals.host.room, requestId(req));
        res.json({ ok: true });
    });

    router.post('/admit-all', ...moderatorOnly, async (req, res) => {
        res.json({ ok: true, admitted: await waitingRoom.admitAll(res.locals.host.room) });
    });

    router.post('/deny', ...moderatorOnly, async (req, res) => {
        await waitingRoom.deny(res.locals.host.room, requestId(req));
        res.json({ ok: true });
    });

    return router;
}
