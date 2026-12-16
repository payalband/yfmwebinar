// SPDX-License-Identifier: AGPL-3.0-only
import { Router } from 'express';
import { fieldsOf, noStore } from '../../util.ts';
import { HttpError } from '../../errors.ts';
import { parseBoolean, parseModerationChanges, parseSpotlight, parseTargetIdentity } from '../../validation.ts';
import { requireFeature } from '../../middleware/require-feature.ts';
import type { RequestHandler } from 'express';
import type { Captions } from '../../services/captions.ts';
import type { MeetingControls } from '../../services/host/meeting.ts';
import type { WebinarControls } from '../../services/host/webinar.ts';

// The meeting's settings (services/host/meeting.ts), captions (services/captions.ts, null when turned off) and
// webinar mode (services/host/webinar.ts). Only the host may end the meeting; co-hosts may do the rest.
export function createMeetingRouter({
    meeting,
    webinar,
    captions = null,
    whiteboard = false,
    limiter,
    requireHost,
    requireModerator,
    requireUnencrypted,
}: {
    meeting: MeetingControls;
    webinar: WebinarControls;
    captions?: Captions | null;
    whiteboard?: boolean;
    limiter: RequestHandler;
    requireHost: RequestHandler;
    requireModerator: RequestHandler;
    requireUnencrypted: RequestHandler;
}) {
    const router = Router();
    const hostOnly: RequestHandler[] = [limiter, requireHost];
    const moderatorOnly: RequestHandler[] = [limiter, requireModerator];
    const captionsEnabled = requireFeature(captions, 'captionsDisabled');
    const whiteboardEnabled = requireFeature(whiteboard, 'whiteboardDisabled');
    // Only reached with captions on (captionsEnabled answers 503 otherwise).
    const captionsOn = (): Captions => {
        if (!captions) throw new HttpError(503, 'captionsDisabled');
        return captions;
    };

    router.post('/end', ...hostOnly, async (req, res) => {
        await meeting.end(res.locals.host.room);
        res.json({ ok: true });
    });

    router.post('/lock', ...moderatorOnly, noStore, async (req, res) => {
        const locked = await meeting.lock(res.locals.host.room, fieldsOf(req.body).password ?? '');
        res.json({ ok: true, locked });
    });

    // Body: the settings to change (see MODERATION_KEYS).
    router.post('/moderation', ...moderatorOnly, async (req, res) => {
        const changes = parseModerationChanges(req.body);
        res.json({ ok: true, moderation: await meeting.moderate(res.locals.host.room, changes) });
    });

    // Body `{ identity, type: 'camera' | 'screen' }` puts that person's camera or screen share (you included) in
    // everyone's spotlight; `{ identity: null }` clears it. Kept in the room metadata, so people who join later
    // see it too.
    router.post('/spotlight', ...moderatorOnly, async (req, res) => {
        const target = parseSpotlight(req.body);
        res.json({ ok: true, spotlight: await meeting.spotlight(res.locals.host.room, target) });
    });

    // Body `{ enabled }` opens the whiteboard for everyone or closes it. Kept in the room metadata, so people who
    // join later see it too.
    router.post('/whiteboard', ...moderatorOnly, whiteboardEnabled, async (req, res) => {
        const open = await meeting.setWhiteboard(res.locals.host.room, parseBoolean(req.body, 'enabled'));
        res.json({ ok: true, open });
    });

    // Everyone sees captions turn on or off when the agent joins or leaves the room.
    router.post('/captions/start', ...moderatorOnly, captionsEnabled, requireUnencrypted, async (req, res) => {
        res.json({ ok: true, ...(await captionsOn().start(res.locals.host.room)) });
    });

    router.post('/captions/stop', ...moderatorOnly, captionsEnabled, async (req, res) => {
        res.json({ ok: true, ...(await captionsOn().stop(res.locals.host.room)) });
    });

    // Body `{ enabled }`. While on, people who join are view-only attendees; turning it off brings them all on stage.
    router.post('/webinar', ...moderatorOnly, async (req, res) => {
        const enabled = parseBoolean(req.body, 'enabled');
        res.json({ ok: true, enabled, onStage: await webinar.setWebinar(res.locals.host.room, enabled) });
    });

    // Body `{ identity, onStage }` brings an attendee on stage or moves someone back to the audience.
    router.post('/stage', ...moderatorOnly, async (req, res) => {
        const identity = parseTargetIdentity(req.body, res.locals.host.identity);
        const onStage = parseBoolean(req.body, 'onStage');
        const changed = await webinar.setStage(res.locals.host.room, identity, onStage);
        res.json({ ok: true, onStage, changed });
    });

    return router;
}
