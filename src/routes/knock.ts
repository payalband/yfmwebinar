// SPDX-License-Identifier: AGPL-3.0-only
import express, { Router } from 'express';
import { noStore } from '../util.ts';
import { parseRequestId } from '../validation.ts';
import type { Request, RequestHandler } from 'express';
import type { WaitingRoom } from '../services/waiting-room.ts';
import { fieldsOf } from '../util.ts';

// Guests in the waiting room, identified by the secret key from POST /api/token.
export function createKnockRouter({ waitingRoom, limiter }: { waitingRoom: WaitingRoom; limiter: RequestHandler }) {
    const router = Router();
    const keyOf = (req: Request) => parseRequestId(fieldsOf(req.body).knock, 'invalidKnock');

    router.use(noStore);

    // `{ status: 'waiting' }` until the host decides, then the join response (`status: 'admitted'`)
    // or 403 KNOCK_DENIED. 404 KNOCK_EXPIRED when the request is unknown or was dropped.
    router.post('/', limiter, async (req, res) => {
        res.json(await waitingRoom.poll(keyOf(req)));
    });

    // Also sent by navigator.sendBeacon() when the guest closes the page, as a text/plain JSON body.
    router.post('/cancel', limiter, express.text({ type: 'text/plain', limit: '1kb' }), async (req, res) => {
        if (typeof req.body === 'string') {
            try {
                req.body = JSON.parse(req.body) as unknown;
            } catch {
                req.body = {};
            }
        }
        await waitingRoom.cancel(keyOf(req));
        res.json({ ok: true });
    });

    return router;
}
