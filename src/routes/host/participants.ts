// SPDX-License-Identifier: AGPL-3.0-only
import { Router } from 'express';
import { parseMediaPermissions, parseTargetIdentity } from '../../validation.ts';
import type { RequestHandler } from 'express';
import type { HostActions } from '../../../shared/api.ts';
import type { ParticipantControls } from '../../services/host/participants.ts';

// Microphones, cameras, hands and removing people (services/host/participants.ts), for hosts and co-hosts.
export function createParticipantsRouter({
    participants,
    limiter,
    requireModerator,
}: {
    participants: ParticipantControls;
    limiter: RequestHandler;
    requireModerator: RequestHandler;
}) {
    const router = Router();
    const moderatorOnly: RequestHandler[] = [limiter, requireModerator];

    router.post('/mute', ...moderatorOnly, async (req, res) => {
        const muted = await participants.mute(
            res.locals.host.room,
            parseTargetIdentity(req.body, res.locals.host.identity),
        );
        res.json({ ok: true, muted });
    });

    router.post('/unmute', ...moderatorOnly, async (req, res) => {
        await participants.requestUnmute(res.locals.host.room, parseTargetIdentity(req.body, res.locals.host.identity));
        res.json({ ok: true });
    });

    router.post('/camera-off', ...moderatorOnly, async (req, res) => {
        const stopped = await participants.turnOffCamera(
            res.locals.host.room,
            parseTargetIdentity(req.body, res.locals.host.identity),
        );
        res.json({ ok: true, stopped });
    });

    router.post('/camera-on', ...moderatorOnly, async (req, res) => {
        await participants.requestCameraOn(
            res.locals.host.room,
            parseTargetIdentity(req.body, res.locals.host.identity),
        );
        res.json({ ok: true });
    });

    router.post('/mute-all', ...moderatorOnly, async (req, res) => {
        const { room, identity } = res.locals.host;
        res.json({ ok: true, muted: await participants.muteAll(room, identity) });
    });

    router.post('/unmute-all', ...moderatorOnly, async (req, res) => {
        const { room, identity } = res.locals.host;
        res.json({ ok: true, asked: await participants.requestUnmuteAll(room, identity) });
    });

    router.post('/camera-off-all', ...moderatorOnly, async (req, res) => {
        const { room, identity } = res.locals.host;
        res.json({ ok: true, stopped: await participants.turnOffAllCameras(room, identity) });
    });

    router.post('/camera-on-all', ...moderatorOnly, async (req, res) => {
        const { room, identity } = res.locals.host;
        res.json({ ok: true, asked: await participants.requestCameraOnAll(room, identity) });
    });

    router.post('/kick', ...moderatorOnly, async (req, res) => {
        const { room, role } = res.locals.host;
        await participants.remove(room, parseTargetIdentity(req.body, res.locals.host.identity), role);
        res.json({ ok: true });
    });

    router.post('/kick-all', ...moderatorOnly, async (req, res) => {
        const { room, identity, role } = res.locals.host;
        res.json({ ok: true, removed: await participants.removeEveryone(room, { self: identity, byRole: role }) });
    });

    router.post('/permissions', ...moderatorOnly, async (req, res) => {
        const identity = parseTargetIdentity(req.body, res.locals.host.identity);
        const perms = await participants.setPermissions(
            res.locals.host.room,
            identity,
            parseMediaPermissions(req.body),
        );
        const response: HostActions['permissions']['response'] = { ok: true, ...perms };
        res.json(response);
    });

    router.post('/lower-hand', ...moderatorOnly, async (req, res) => {
        const lowered = await participants.lowerHand(
            res.locals.host.room,
            parseTargetIdentity(req.body, res.locals.host.identity),
        );
        res.json({ ok: true, lowered });
    });

    return router;
}
