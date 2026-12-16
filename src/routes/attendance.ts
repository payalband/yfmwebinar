// SPDX-License-Identifier: AGPL-3.0-only
import { Router } from 'express';
import { noStore } from '../util.ts';
import type { RequestHandler } from 'express';
import type { Attendance } from '../services/attendance.ts';
import type { RoomAccess } from '../services/room-access.ts';

// GET /api/attendance: the attendance report of the meeting you're in or just left, with its token (still valid once
// you've left), for its hosts and co-hosts.
export function createAttendanceRouter({
    attendance,
    roomAccess,
    requireParticipant,
    limiter,
}: {
    attendance: Pick<Attendance, 'report'>;
    roomAccess: Pick<RoomAccess, 'currentRole'>;
    requireParticipant: RequestHandler;
    limiter: RequestHandler;
}) {
    const router = Router();

    router.get('/', limiter, noStore, requireParticipant, async (_req, res) => {
        const { room, identity } = res.locals.participant;
        res.json(await attendance.report(room, identity, () => roomAccess.currentRole(room, identity)));
    });

    return router;
}
