// SPDX-License-Identifier: AGPL-3.0-only
import { Router } from 'express';
import { HAND_ATTRIBUTE } from '../../shared/constants.ts';
import { HttpError } from '../errors.ts';
import type { RequestHandler } from 'express';
import type { RoomGateway } from '../services/livekit/gateway.ts';
import { fieldsOf } from '../util.ts';

// Participants can't update their own attributes (that would let them claim the host role),
// so raising or lowering a hand goes through the server.
export function createHandRouter({
    gateway,
    requireParticipant,
    limiter,
}: {
    gateway: Pick<RoomGateway, 'setParticipantAttributes'>;
    requireParticipant: RequestHandler;
    limiter: RequestHandler;
}) {
    const router = Router();

    router.post('/', limiter, requireParticipant, async (req, res) => {
        const raised = fieldsOf(req.body).raised;
        if (typeof raised !== 'boolean') throw new HttpError(400, 'mustBeBoolean', { values: { field: 'raised' } });
        const { room, identity } = res.locals.participant;
        await gateway.setParticipantAttributes(room, identity, { [HAND_ATTRIBUTE]: raised ? String(Date.now()) : '' });
        res.json({ ok: true, raised });
    });

    return router;
}
