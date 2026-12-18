// SPDX-License-Identifier: AGPL-3.0-only
import { Router } from 'express';
import { HttpError } from '../errors.ts';
import { noStore } from '../util.ts';
import { parseScheduledMeeting, parseScheduledMeetingId } from '../validation.ts';
import type { Request, RequestHandler } from 'express';
import type { HostAuth } from '../services/host-auth.ts';
import type { ScheduledMeetings } from '../services/scheduled-meetings.ts';
import type { ScheduledMeetingList } from '../../shared/api.ts';

export function createScheduledMeetingsRouter({
    scheduledMeetings,
    hostAuth,
    limiter,
}: {
    scheduledMeetings: ScheduledMeetings;
    hostAuth: HostAuth;
    limiter: RequestHandler;
}) {
    const router = Router();

    router.use(noStore);

    const requireAdmin = (req: Request): void => {
        if (!hostAuth.enabled || !hostAuth.signedIn(req)) {
            throw new HttpError(403, 'notHost');
        }
    };

    router.get('/', limiter, async (req, res) => {
        requireAdmin(req);
        const body: ScheduledMeetingList = { meetings: await scheduledMeetings.list() };
        res.json(body);
    });

    router.post('/', limiter, async (req, res) => {
        requireAdmin(req);
        const meeting = await scheduledMeetings.create(parseScheduledMeeting(req.body));
        res.status(201).json(meeting);
    });

    router.delete('/:id', limiter, async (req, res) => {
        requireAdmin(req);
        const id = parseScheduledMeetingId(req.params.id);
        const removed = await scheduledMeetings.remove(id);
        if (!removed) throw new HttpError(404, 'notFound');
        res.json({ ok: true });
    });

    return router;
}
