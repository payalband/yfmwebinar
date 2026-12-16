// SPDX-License-Identifier: AGPL-3.0-only
import { Router } from 'express';
import { HttpError } from '../errors.ts';
import { noStore } from '../util.ts';
import { isValidRoom, parseTokenRequest } from '../validation.ts';
import type { RequestHandler } from 'express';
import type { HostAuth } from '../services/host-auth.ts';
import type { IssueJoin } from '../services/livekit/tokens.ts';
import type { RoomAccess } from '../services/room-access.ts';
import type { WaitingRoom } from '../services/waiting-room.ts';
import type { RoomStatus, TokenResponse } from '../../shared/api.ts';

export function createTokenRouter({
    roomAccess,
    issueJoin,
    waitingRoom,
    hostAuth,
    limiter,
    statusLimiter,
}: {
    roomAccess: RoomAccess;
    issueJoin: IssueJoin;
    waitingRoom: WaitingRoom;
    hostAuth: HostAuth;
    limiter: RequestHandler;
    statusLimiter: RequestHandler;
}) {
    const router = Router();

    router.post('/token', limiter, noStore, async (req, res) => {
        const {
            room,
            name,
            password,
            hostKey,
            identity: previousIdentity,
            waitingRoom: startWithWaitingRoom,
            webinar,
            moderation,
            e2ee,
        } = parseTokenRequest(req.body);
        const host = hostAuth.signedIn(req);
        const canStart = !hostAuth.enabled || Boolean(host);
        const access = await roomAccess.admit(room, {
            name,
            password,
            hostKey,
            identity: previousIdentity,
            canStart,
            waitingRoom: startWithWaitingRoom,
            webinar,
            moderation,
            e2ee,
        });

        // The guest asks to join and polls POST /api/knock with this key until the host decides.
        if (access.waiting) {
            const knock = await waitingRoom.add(room, { name, locked: access.locked });
            const waiting: TokenResponse = { waiting: true, knock, name, room, e2ee: access.e2ee };
            res.status(202).json(waiting);
            return;
        }

        const joined = await issueJoin({
            name,
            room,
            isHost: access.isHost,
            identity: access.identity,
            locked: access.locked,
            hostKey: access.hostKey,
            shareScreen: access.shareScreen,
            attendee: Boolean(access.attendee),
            e2ee: access.e2ee,
            picture: host?.picture,
        });
        // Joined with the host key of a meeting whose host role was handed over (see roomAccess.handOver).
        if (access.isHost && !access.hostKey) await roomAccess.addHost(room, joined.identity);
        const response: TokenResponse = joined;
        res.json(response);
    });

    // Polled by guests waiting for the host to start the meeting.
    router.get('/rooms/:room', statusLimiter, noStore, async (req, res) => {
        if (!isValidRoom(req.params.room)) throw new HttpError(400, 'invalidRoomName');
        const status: RoomStatus = { started: await roomAccess.isStarted(req.params.room) };
        res.json(status);
    });

    return router;
}
