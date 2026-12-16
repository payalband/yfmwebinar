// SPDX-License-Identifier: AGPL-3.0-only
import { Router } from 'express';
import { HttpError } from '../errors.ts';
import { noStore } from '../util.ts';
import { isValidRoom } from '../validation.ts';
import type { RequestHandler } from 'express';
import type { RoomAccess } from '../services/room-access.ts';
import type { WidgetInfo } from '../../shared/api.ts';

// What the support widget (public/widget.ts) asks from the site it's on: whether that site may show the meeting in
// an iframe, and for the rooms in `onlineRooms`, whether someone is there to answer.
export function createWidgetRouter({
    roomAccess,
    embedOrigins,
    onlineRooms,
    limiter,
}: {
    roomAccess: Pick<RoomAccess, 'isHostPresent'>;
    embedOrigins: string[];
    onlineRooms: string[];
    limiter: RequestHandler;
}) {
    const router = Router();
    const embeds = new Set(embedOrigins);
    const online = new Set(onlineRooms);

    router.get('/', limiter, noStore, async (req, res) => {
        // Any site may ask: nothing here is secret, and no cookies are read.
        res.set('Access-Control-Allow-Origin', '*');
        const { room } = req.query;
        if (room !== undefined && !isValidRoom(room)) throw new HttpError(400, 'invalidRoomName');
        const info: WidgetInfo = { embed: embeds.has(req.get('origin') ?? '') };
        if (room !== undefined && online.has(room)) info.online = await roomAccess.isHostPresent(room);
        res.json(info);
    });

    return router;
}
